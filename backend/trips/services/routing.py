"""Getting 3 distinct truck routes from a provider, fast.

Measured on TomTom (Denver -> Chicago, truck, requests sent together): the fastest route alone
~1.3 s, a detour route ~1.6-2.0 s, but the same request with alternatives 3.3-8.8 s. So all
of these go out in parallel:

1. the fastest route on its own (required);
2. a route through a corridor left of the straight origin-destination line;
3. the same on the right;
4. the provider's own alternatives.

Each answer is used as soon as it lands, and the search stops the moment it has 3 distinct
routes or ROUTE_ALTERNATIVES_WAIT_S runs out. Routes are kept only if distinct (see
trips.domain.alternatives) and within 1.5x the fastest travel time; e.g. Phoenix -> Los
Angeles: both corridors were over 1.5x, but the provider's alternatives arrived in 2.4 s and
filled in. If the road network truly offers fewer than 3, the plan says so instead of
inventing one.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from datetime import datetime
from time import perf_counter

import httpx
from django.conf import settings

from trips.domain.alternatives import (
    detour_corridors,
    is_distinct,
    most_distinct_first,
    within_time_budget,
)
from trips.domain.geo import LatLon
from trips.domain.sampling import RouteTimeline, Span, build_timeline
from trips.providers.base import ProviderRoute, RoutingProvider

logger = logging.getLogger(__name__)

TARGET_ROUTES = 3


@dataclass(frozen=True)
class CandidateRoute:
    timeline: RouteTimeline
    road_names: tuple[str, ...]


@dataclass
class RequestLog:
    """What happened to one provider request, for the Server-Timing header and logs."""

    name: str
    seconds: float | None = None
    outcomes: list[str] = field(default_factory=list)

    def describe(self) -> str:
        took = "" if self.seconds is None else f" {self.seconds:.1f}s"
        return f"{self.name}{took} {'/'.join(self.outcomes) or 'pending'}"


@dataclass(frozen=True)
class RouteSearch:
    routes: list[CandidateRoute]
    from_corridors: int  # kept routes from the left/right corridor requests
    from_provider_alternatives: int  # kept routes from the provider's alternatives
    hit_deadline: bool  # stopped waiting with requests still running
    requests: tuple[RequestLog, ...] = ()

    def describe(self) -> str:
        count = len(self.routes)
        parts = [f"{count} route{'s' if count != 1 else ''}"]
        if self.from_corridors:
            parts.append(f"{self.from_corridors} from corridors")
        if self.from_provider_alternatives:
            parts.append(f"{self.from_provider_alternatives} provider alternatives")
        if self.hit_deadline:
            parts.append("stopped waiting at the deadline")
        return ", ".join(parts)

    def details(self) -> str:
        return "; ".join(log.describe() for log in self.requests)


def _candidates(routes: list[ProviderRoute]) -> list[CandidateRoute]:
    return [CandidateRoute(build_timeline(r.points, r.spans), r.road_names) for r in routes]


def _result(task: asyncio.Task, log: RequestLog) -> list[CandidateRoute]:
    """A finished request's routes, or [] (with the reason logged) if it failed."""
    if task.cancelled():
        log.outcomes.append("late")
        return []
    error = task.exception()
    if error is not None:
        logger.info("optional route request %s failed: %s", log.name, error)
        log.outcomes.append(f"failed ({type(error).__name__})")
        return []
    routes = _candidates(task.result())
    if not routes:
        log.outcomes.append("no route")
    return routes


async def fetch_routes(
    provider: RoutingProvider,
    client: httpx.AsyncClient,
    origin: LatLon,
    destination: LatLon,
    *,
    departure: datetime,
    gross_weight_kg: float,
    alternatives_wait_s: float | None = None,
) -> RouteSearch:
    """Up to 3 distinct routes, the provider's fastest first."""
    wait_s = (
        settings.ROUTE_ALTERNATIVES_WAIT_S if alternatives_wait_s is None else alternatives_wait_s
    )
    common = {"departure": departure, "gross_weight_kg": gross_weight_kg}
    deadline = perf_counter() + wait_s

    logs = {name: RequestLog(name) for name in ("fastest", "left", "right", "alternatives")}

    async def timed(name: str, call) -> list[ProviderRoute]:
        started = perf_counter()
        try:
            return await call
        finally:
            logs[name].seconds = perf_counter() - started

    def request(name: str, **kwargs) -> asyncio.Task:
        call = provider.routes(client, origin, destination, **common, **kwargs)
        return asyncio.create_task(timed(name, call))

    straight = build_timeline([origin, destination], [Span(0, 1.0)])
    left_vias, right_vias = detour_corridors(straight)
    fastest_task = request("fastest", alternatives=0)
    sources = {
        request("left", alternatives=0, via=left_vias): "left",
        request("right", alternatives=0, via=right_vias): "right",
        request("alternatives", alternatives=2): "alternatives",
    }
    optional = list(sources)
    every_task = [fastest_task, *optional]

    try:
        fastest = _candidates(await fastest_task)[0]
        logs["fastest"].outcomes.append("kept")
        keep = [fastest]
        counts = {"corridors": 0, "alternatives": 0}

        def consider(candidates: list[CandidateRoute], log: RequestLog) -> None:
            kept = [route.timeline for route in keep]
            for index in most_distinct_first([c.timeline for c in candidates], kept):
                candidate = candidates[index]
                if len(keep) >= TARGET_ROUTES:
                    log.outcomes.append("not needed")
                elif not within_time_budget(candidate.timeline, fastest.timeline.duration_s):
                    log.outcomes.append("over 1.5x time")
                elif not is_distinct(candidate.timeline, [route.timeline for route in keep]):
                    log.outcomes.append("too similar")
                else:
                    keep.append(candidate)
                    log.outcomes.append("kept")
                    counts["alternatives" if log.name == "alternatives" else "corridors"] += 1

        # Use each optional answer as soon as it lands; stop at 3 routes or the deadline.
        pending = set(optional)
        while pending and len(keep) < TARGET_ROUTES:
            remaining = deadline - perf_counter()
            if remaining <= 0:
                break
            done, pending = await asyncio.wait(
                pending, timeout=remaining, return_when=asyncio.FIRST_COMPLETED
            )
            for task in (t for t in optional if t in done):  # stable order
                log = logs[sources[task]]
                routes = _result(task, log)
                consider(routes if log.name == "alternatives" else routes[:1], log)
        hit_deadline = bool(pending) and len(keep) < TARGET_ROUTES
    finally:
        # Don't leave requests running after the plan is decided (or has failed).
        for task in every_task:
            if not task.done():
                task.cancel()
        await asyncio.gather(*every_task, return_exceptions=True)

    for task in optional:
        log = logs[sources[task]]
        if not log.outcomes:
            log.outcomes.append("late" if task.cancelled() else "not needed")

    search = RouteSearch(
        routes=keep,
        from_corridors=counts["corridors"],
        from_provider_alternatives=counts["alternatives"],
        hit_deadline=hit_deadline,
        requests=tuple(logs.values()),
    )
    logger.info("route search: %s (%s)", search.describe(), search.details())
    return search
