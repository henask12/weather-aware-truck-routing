"""The optional AI trip briefing: the plan's own facts, written up by a language model.

The model sees only what the planner computed (routes, risk stretches with their times,
the recommendation and its reason) and is told not to add or change anything; the ranking
itself stays deterministic. A plan's briefing is written once and stored with it.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

import httpx
from django.core.cache import cache

from trips.providers.base import ProviderAuthError, ProviderError, ProviderRateLimited
from trips.providers.gemini import GeminiBriefer

log = logging.getLogger(__name__)

# A model that answered 429 is skipped for this long, so later requests go straight to the
# next one instead of spending a round trip on a model that is known to be out of quota.
COOLDOWN_S = 60

LEVEL_ORDER = ("low", "moderate", "high", "severe", "no_travel")


def _local(unix: float, tz: str) -> str:
    return datetime.fromtimestamp(unix, ZoneInfo(tz)).strftime("%a %H:%M %Z")


def _stretches(route: dict[str, Any], tz: str) -> list[dict[str, Any]]:
    """Runs of consecutive checkpoints at Moderate or worse, merged, worst level first."""
    runs: list[list[dict[str, Any]]] = []
    for cp in route["checkpoints"]:
        if cp["level"] in (None, "low"):
            continue
        if runs and cp["index"] == runs[-1][-1]["index"] + 1:
            runs[-1].append(cp)
        else:
            runs.append([cp])
    stretches = []
    for run in runs:
        worst = max(run, key=lambda cp: LEVEL_ORDER.index(cp["level"]))
        stretches.append(
            {
                "miles": f"{round(run[0]['mile'])}-{round(run[-1]['mile'])}",
                "times": f"{_local(run[0]['eta'], tz)} to {_local(run[-1]['eta'], tz)}",
                "worst_level": worst["level"],
                "worst_conditions": worst["reason"],
                "load_rule": any(cp["load_rule_applied"] for cp in run),
            }
        )
    return sorted(stretches, key=lambda s: -LEVEL_ORDER.index(s["worst_level"]))[:6]


def plan_facts(result: dict[str, Any]) -> dict[str, Any]:
    """What the model may use: the computed plan, compact."""
    request = result["request"]
    tz = request["timezone"]
    return {
        "trip": {
            "from": request["origin"]["label"],
            "to": request["destination"]["label"],
            "departure": _local(result["departure"], tz),
            "load_lb": request["load_lb"],
        },
        "recommended_route": result["recommended_route_id"],
        "no_route_free_of_no_travel": result["no_safe_route"],
        "warnings": result["warnings"],
        "routes": [
            {
                "id": route["id"],
                "rank": route["rank"],
                "roads": route["road_names"],
                "distance_mi": round(route["distance_mi"]),
                "drive_time_h": round(route["duration_s"] / 3600, 1),
                "arrives": _local(route["arrival"], tz),
                "miles_by_level": {k: round(v) for k, v in route["miles_by_level"].items() if v},
                "why_ranked_here": route["reason"],
                "risky_stretches": _stretches(route, tz),
                # Driver hours of service: where the truck must stop (already in the times).
                "required_stops": [
                    {
                        "kind": "10-hour rest" if stop["kind"] == "rest" else "30-minute break",
                        "mile": round(stop["mile"]),
                        "from": _local(stop["arrive"], tz),
                        "to": _local(stop["leave"], tz),
                    }
                    for stop in route.get("stops", [])
                ],
            }
            for route in sorted(result["routes"], key=lambda r: r["rank"])
        ],
    }


def _cooldown_key(model: str) -> str:
    return f"briefing:cooldown:{model}"


async def _with_fallback(
    briefers: list[GeminiBriefer],
    call: Callable[[GeminiBriefer, httpx.AsyncClient], Awaitable[str]],
) -> tuple[str, str]:
    """Try each model in order until one answers: (text, model).

    Rate limits, outages, timeouts and retired models move on to the next model. A rejected
    key stops at once (every model shares it). When all fail, the last error is raised: a
    rate limit becomes 503 with Retry-After, so the page can say "try again in a minute".
    """
    ready = [b for b in briefers if not cache.get(_cooldown_key(b.model))]
    # If every model is cooling down, still try them all: a quota may have reset early.
    attempts = ready or briefers
    last_error: ProviderError | None = None
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=5.0)) as client:
        for briefer in attempts:
            try:
                return await call(briefer, client), briefer.model
            except ProviderAuthError:
                raise
            except ProviderRateLimited as exc:
                cache.set(_cooldown_key(briefer.model), True, COOLDOWN_S)
                log.warning("briefing: %s rate limited, trying the next model", briefer.model)
                last_error = exc
            except ProviderError as exc:
                log.warning(
                    "briefing: %s failed (%s), trying the next model", briefer.model, exc.detail
                )
                last_error = exc
    if isinstance(last_error, ProviderRateLimited):
        raise ProviderRateLimited(
            "The AI is busy right now. Try again in a minute; the plan is unaffected."
        )
    raise last_error or ProviderError("No briefing model is configured")


async def write_briefing(briefers: list[GeminiBriefer], result: dict[str, Any]) -> dict[str, Any]:
    facts = plan_facts(result)
    text, model = await _with_fallback(briefers, lambda b, client: b.brief(client, facts))
    created_at = datetime.now(timezone.utc).isoformat()
    return {"text": text, "model": model, "created_at": created_at}


def _departure_facts(departures: list[dict[str, Any]], tz: str) -> list[dict[str, Any]]:
    """Departure options, compact: when, which route, its risk."""
    return [
        {
            "leave": _local(o["departure"], tz),
            "hours_later": o["offset_h"],
            "best_route": o["route_id"],
            "arrives": _local(o["arrival"], tz),
            "worst_level": o["worst_level"],
            "miles_above_low": {k: v for k, v in o["miles"].items() if v},
        }
        for o in departures
    ]


async def answer_question(
    briefers: list[GeminiBriefer],
    result: dict[str, Any],
    departures: list[dict[str, Any]] | None,
    briefing: dict[str, Any] | None,
    history: list[dict[str, str]],
    question: str,
) -> dict[str, Any]:
    """A follow-up answer from the plan's facts (and its departure options, when known)."""
    facts = plan_facts(result)
    if departures:
        facts["departure_options"] = _departure_facts(departures, result["request"]["timezone"])
    if briefing:
        facts["briefing_already_given"] = briefing["text"]
    text, model = await _with_fallback(
        briefers, lambda b, client: b.ask(client, facts, history, question)
    )
    return {"answer": text, "model": model}
