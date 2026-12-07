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
trips.domain.alternatives) and within 1.5x the fastest travel time.

A corridor that misses is retried once on the same side: twice as far out if its route
merged back onto one already kept (Dallas -> Atlanta: 12% south still lands on I-20), half as
far if the route was too slow or there was no road. If the road network truly offers fewer
than 3 within 1.5x, the quickest distinct route up to 2x the fastest time fills in (the plan
warns about it); beyond that the plan says how many it found instead of inventing one.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from datetime import datetime
from functools import cached_property
from time import perf_counter

import httpx
from django.conf import settings

from trips.domain.alternatives import (
    Footprint,
    detour_corridors,
    footprint,
    is_distinct,
    most_distinct_first,
    within_time_budget,
)
from trips.domain.geo import LatLon
from trips.domain.sampling import RouteTimeline, Span, build_timeline
from trips.providers.base import ProviderRoute, RoutingProvider

logger = logging.getLogger(__name__)

TARGET_ROUTES = 3
CORRIDOR_FRACTION = 0.12  # sideways offset of a corridor, as a share of the trip
CORRIDOR_MAX_MI = 120.0


@dataclass(frozen=True)
class CandidateRoute:
    timeline: RouteTimeline
    road_names: tuple[str, ...]

    @cached_property
    def footprint(self) -> Footprint:
        """Prepared once, then reused for every overlap test against this route."""
        return footprint(self.timeline)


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
    slower_fill_ins: int = 0  # of the kept routes, those over 1.5x the fastest time

    def describe(self) -> str:
        count = len(self.routes)
        parts = [f"{count} route{'s' if count != 1 else ''}"]
        if self.from_corridors:
            parts.append(f"{self.from_corridors} from corridors")
        if self.from_provider_alternatives:
            parts.append(f"{self.from_provider_alternatives} provider alternatives")
        if self.slower_fill_ins:
            parts.append(f"{self.slower_fill_ins} slower than 1.5x")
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


# A missed corridor is retried once: further out if it merged into a kept route, closer in if
# it was too slow or found no road.
WIDER, NARROWER = 2.0, 0.5
# Routes over 1.5x the fastest time are held back, and the quickest distinct one up to 2x
# fills in only when no closer route makes three.
FILL_IN_DURATION_RATIO = 2.0
RETRY_SCALE = {"too similar": WIDER, "over 1.5x time": NARROWER, "no route": NARROWER}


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
    straight = build_timeline([origin, destination], [Span(0, 1.0)])

    logs: dict[str, RequestLog] = {}
    tasks: dict[asyncio.Task, str] = {}  # in the order started

    async def timed(name: str, call) -> list[ProviderRoute]:
        started = perf_counter()
        try:
            return await call
        finally:
            logs[name].seconds = perf_counter() - started

    def start(name: str, **kwargs) -> asyncio.Task:
        logs[name] = RequestLog(name)
        call = provider.routes(client, origin, destination, **common, **kwargs)
        task = asyncio.create_task(timed(name, call))
        tasks[task] = name
        return task

    def corridor(side: str, scale: float = 1.0) -> list[LatLon]:
        left, right = detour_corridors(
            straight, fraction=CORRIDOR_FRACTION * scale, max_mi=CORRIDOR_MAX_MI * scale
        )
        return left if side == "left" else right

    fastest_task = start("fastest", alternatives=0)
    for side in ("left", "right"):
        start(side, alternatives=0, via=corridor(side))
    start("alternatives", alternatives=2)
    pending = {task for task in tasks if task is not fastest_task}

    try:
        fastest = _candidates(await fastest_task)[0]
        logs["fastest"].outcomes.append("kept")
        keep = [fastest]
        counts = {"corridors": 0, "alternatives": 0, "slower": 0}
        # Distinct routes over the time budget, with where their outcome was logged.
        reserve: list[tuple[CandidateRoute, RequestLog, int]] = []

        def consider(candidates: list[CandidateRoute], log: RequestLog) -> None:
            kept = [route.footprint for route in keep]
            for index in most_distinct_first([c.footprint for c in candidates], kept):
                candidate = candidates[index]
                if len(keep) >= TARGET_ROUTES:
                    log.outcomes.append("not needed")
                elif not within_time_budget(candidate.timeline, fastest.timeline.duration_s):
                    log.outcomes.append("over 1.5x time")
                    limit = fastest.timeline.duration_s * FILL_IN_DURATION_RATIO
                    if candidate.timeline.duration_s <= limit:
                        reserve.append((candidate, log, len(log.outcomes) - 1))
                elif not is_distinct(candidate.footprint, [route.footprint for route in keep]):
                    log.outcomes.append("too similar")
                else:
                    keep.append(candidate)
                    log.outcomes.append("kept")
                    counts["alternatives" if log.name == "alternatives" else "corridors"] += 1

        # Use each answer as soon as it lands; stop at 3 routes or the deadline.
        while pending and len(keep) < TARGET_ROUTES:
            remaining = deadline - perf_counter()
            if remaining <= 0:
                break
            done, pending = await asyncio.wait(
                pending, timeout=remaining, return_when=asyncio.FIRST_COMPLETED
            )
            finished = [task for task in tasks if task in done]  # stable order
            for task in finished:
                log = logs[tasks[task]]
                routes = _result(task, log)
                consider(routes if log.name == "alternatives" else routes[:1], log)
            # Retry missed corridors only after everything that landed has been considered.
            for task in finished:
                side = tasks[task]
                scale = RETRY_SCALE.get(logs[side].outcomes[-1] if logs[side].outcomes else "")
                if side in ("left", "right") and scale and len(keep) < TARGET_ROUTES:
                    name = f"{side} {'wider' if scale > 1 else 'narrower'}"
                    pending.add(start(name, alternatives=0, via=corridor(side, scale)))
        hit_deadline = bool(pending) and len(keep) < TARGET_ROUTES

        # Still short of 3: fill in with the quickest distinct slower routes.
        for candidate, log, at in sorted(reserve, key=lambda r: r[0].timeline.duration_s):
            if len(keep) >= TARGET_ROUTES:
                break
            if is_distinct(candidate.footprint, [route.footprint for route in keep]):
                keep.append(candidate)
                log.outcomes[at] = "kept, over 1.5x time"
                counts["slower"] += 1
                counts["alternatives" if log.name == "alternatives" else "corridors"] += 1
    finally:
        # Don't leave requests running after the plan is decided (or has failed).
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    for log in logs.values():
        if not log.outcomes:
            log.outcomes.append("late" if hit_deadline else "not needed")

    search = RouteSearch(
        routes=keep,
        from_corridors=counts["corridors"],
        from_provider_alternatives=counts["alternatives"],
        hit_deadline=hit_deadline,
        requests=tuple(logs.values()),
        slower_fill_ins=counts["slower"],
    )
    logger.info("route search: %s (%s)", search.describe(), search.details())
    return search
