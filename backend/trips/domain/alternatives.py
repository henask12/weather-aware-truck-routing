"""Making sure the driver gets 3 genuinely different routes.

Providers often return fewer alternatives than asked, or alternatives that differ only by a
short detour. Two routes count as the same when 90% or more of one lies within 300 m of the
other. Detour corridors (two stop points pushed to one side) supply alternatives when the
provider's own are slow or too similar.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
import shapely

from .geo import WEB_MERCATOR_RADIUS_M, bearing_deg, destination_point, mercator_scale
from .sampling import RouteTimeline
from .units import miles_to_meters

SAME_ROUTE_OVERLAP = 0.9
NEAR_M = 300.0
SAMPLE_STEP_M = 1000.0
MAX_DURATION_RATIO = 1.5


@dataclass(frozen=True, eq=False)
class Footprint:
    """A route prepared for overlap tests, in Web Mercator: points every SAMPLE_STEP_M along it
    and its line, simplified and indexed. Build it once per route and reuse it."""

    samples: np.ndarray  # shapely Points
    line: shapely.LineString
    near: float  # NEAR_M in Mercator metres at the route's mean latitude


def _mercator(lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    x = WEB_MERCATOR_RADIUS_M * np.radians(lon)
    y = WEB_MERCATOR_RADIUS_M * np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))
    return np.column_stack([x, y])


def footprint(route: RouteTimeline) -> Footprint:
    points = np.asarray(route.points, dtype=float)
    cum = np.asarray(route.cum_dist_m, dtype=float)
    count = max(2, int(route.distance_m // SAMPLE_STEP_M) + 1)
    along = np.linspace(0.0, route.distance_m, count)
    lat = np.interp(along, cum, points[:, 0])
    lon = np.interp(along, cum, points[:, 1])
    near = NEAR_M * mercator_scale(float(lat.mean()))
    # Simplifying at a sixth of the 300 m threshold cannot change the answer, and provider
    # shapes have 10,000+ points.
    line = shapely.simplify(shapely.linestrings(_mercator(points[:, 0], points[:, 1])), near / 6)
    shapely.prepare(line)
    return Footprint(shapely.points(_mercator(lat, lon)), line, near)


Shape = RouteTimeline | Footprint


def _footprint(shape: Shape) -> Footprint:
    return shape if isinstance(shape, Footprint) else footprint(shape)


def overlap_fraction(route: Shape, other: Shape) -> float:
    """Share of `route` lying within NEAR_M of `other`."""
    a, b = _footprint(route), _footprint(other)
    return float(np.mean(shapely.dwithin(b.line, a.samples, a.near)))


def similarity(a: Shape, b: Shape) -> float:
    """Symmetric: the larger of the two overlap fractions."""
    a, b = _footprint(a), _footprint(b)
    return max(overlap_fraction(a, b), overlap_fraction(b, a))


def is_distinct(candidate: Shape, kept: Sequence[Shape]) -> bool:
    candidate = _footprint(candidate)
    return all(similarity(candidate, route) < SAME_ROUTE_OVERLAP for route in kept)


def pick_distinct(routes: Sequence[Shape]) -> list[int]:
    """Indices of routes to keep, in order; a route too similar to an earlier one is dropped."""
    prepared = [_footprint(route) for route in routes]
    kept: list[int] = []
    for index, route in enumerate(prepared):
        if is_distinct(route, [prepared[i] for i in kept]):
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


def most_distinct_first(candidates: Sequence[Shape], kept: Sequence[Shape]) -> list[int]:
    """Order candidate indices by how little they overlap the routes already kept."""
    kept = [_footprint(k) for k in kept]
    scores = [max((similarity(c, k) for k in kept), default=0.0) for c in candidates]
    return sorted(range(len(candidates)), key=lambda i: (scores[i], i))
