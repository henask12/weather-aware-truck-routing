"""Making sure the driver gets 3 genuinely different routes.

Providers often return fewer alternatives than asked, or alternatives that differ only by a
short detour. Two routes count as the same when 90% or more of one lies within 300 m of the
other. Detour corridors (two stop points pushed to one side) supply alternatives when the
provider's own are slow or too similar.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import shapely
from shapely.geometry import LineString

from .geo import bearing_deg, destination_point, mercator_scale, to_mercator
from .sampling import RouteTimeline
from .units import miles_to_meters

SAME_ROUTE_OVERLAP = 0.9
NEAR_M = 300.0
SAMPLE_STEP_M = 1000.0
MAX_DURATION_RATIO = 1.5


def _samples(route: RouteTimeline, step_m: float) -> list[tuple[float, float]]:
    count = max(2, int(route.distance_m // step_m) + 1)
    positions = np.linspace(0, route.distance_m, count)
    return [route.locate(float(d))[:2] for d in positions]


def overlap_fraction(route: RouteTimeline, other: RouteTimeline) -> float:
    """Share of `route` lying within NEAR_M of `other`."""
    samples = _samples(route, SAMPLE_STEP_M)
    lat0 = sum(lat for lat, _ in samples) / len(samples)
    near = NEAR_M * mercator_scale(lat0)
    # Simplifying at a sixth of the 300 m threshold cannot change the answer but makes the
    # buffer far cheaper on 10,000+ point provider shapes.
    shape = LineString([to_mercator(lat, lon) for lat, lon in other.points])
    zone = shape.simplify(near / 6).buffer(near)
    shapely.prepare(zone)
    xy = np.array([to_mercator(lat, lon) for lat, lon in samples])
    return float(np.mean(shapely.contains_xy(zone, xy[:, 0], xy[:, 1])))


def similarity(a: RouteTimeline, b: RouteTimeline) -> float:
    """Symmetric: the larger of the two overlap fractions."""
    return max(overlap_fraction(a, b), overlap_fraction(b, a))


def is_distinct(candidate: RouteTimeline, kept: Sequence[RouteTimeline]) -> bool:
    return all(similarity(candidate, route) < SAME_ROUTE_OVERLAP for route in kept)


def pick_distinct(routes: Sequence[RouteTimeline]) -> list[int]:
    """Indices of routes to keep, in order; a route too similar to an earlier one is dropped."""
    kept: list[int] = []
    for index, route in enumerate(routes):
        if is_distinct(route, [routes[i] for i in kept]):
            kept.append(index)
    return kept


def within_time_budget(candidate: RouteTimeline, fastest_s: float) -> bool:
    return candidate.duration_s <= fastest_s * MAX_DURATION_RATIO


def detour_corridors(
    route: RouteTimeline,
    fraction: float = 0.12,
    min_mi: float = 10.0,
    max_mi: float = 120.0,
) -> list[list[tuple[float, float]]]:
    """Stop points that pull a route into a parallel corridor: one corridor on each side.

    Each corridor has two points, a third and two thirds of the way along, pushed sideways by
    12% of the route length (10-120 miles). Two points shift the whole middle of the trip, so
    the result is a genuinely different corridor (e.g. I-70 instead of I-80), not a short kink.
    """
    offset_m = min(
        max(route.distance_m * fraction, miles_to_meters(min_mi)), miles_to_meters(max_mi)
    )
    window = min(route.distance_m / 10, miles_to_meters(10))
    corridors: list[list[tuple[float, float]]] = [[], []]
    for share in (1 / 3, 2 / 3):
        along = route.distance_m * share
        before = route.locate(along - window)[:2]
        after = route.locate(along + window)[:2]
        centre = route.locate(along)[:2]
        heading = bearing_deg(before, after)
        corridors[0].append(destination_point(centre, (heading - 90) % 360, offset_m))  # left
        corridors[1].append(destination_point(centre, (heading + 90) % 360, offset_m))  # right
    return corridors


def most_distinct_first(
    candidates: Sequence[RouteTimeline], kept: Sequence[RouteTimeline]
) -> list[int]:
    """Order candidate indices by how little they overlap the routes already kept."""
    scores = [max((similarity(c, k) for k in kept), default=0.0) for c in candidates]
    return sorted(range(len(candidates)), key=lambda i: (scores[i], i))
