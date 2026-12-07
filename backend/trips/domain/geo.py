"""Small geometry helpers on (lat, lon) points in degrees."""

from __future__ import annotations

import itertools
import math
from collections.abc import Sequence

EARTH_RADIUS_M = 6_371_008.8

LatLon = tuple[float, float]


def haversine_m(a: LatLon, b: LatLon) -> float:
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def cumulative_distances_m(points: Sequence[LatLon]) -> list[float]:
    distances = [0.0]
    for previous, current in itertools.pairwise(points):
        distances.append(distances[-1] + haversine_m(previous, current))
    return distances


def simplify_indices(points: Sequence[LatLon], tolerance_m: float) -> list[int]:
    """Ramer-Douglas-Peucker on a local flat projection. Returns the kept indices, in order.

    Keeping indices (not new points) lets callers keep the per-vertex times that belong to them.
    """
    n = len(points)
    if n <= 2:
        return list(range(n))

    lat0 = math.radians(sum(p[0] for p in points) / n)
    xs = [EARTH_RADIUS_M * math.radians(p[1]) * math.cos(lat0) for p in points]
    ys = [EARTH_RADIUS_M * math.radians(p[0]) for p in points]

    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        first, last = stack.pop()
        ax, ay, bx, by = xs[first], ys[first], xs[last], ys[last]
        dx, dy = bx - ax, by - ay
        length = math.hypot(dx, dy)
        farthest, max_distance = -1, -1.0
        for i in range(first + 1, last):
            if length == 0:
                distance = math.hypot(xs[i] - ax, ys[i] - ay)
            else:
                distance = abs(dy * xs[i] - dx * ys[i] + bx * ay - by * ax) / length
            if distance > max_distance:
                farthest, max_distance = i, distance
        if farthest != -1 and max_distance > tolerance_m:
            keep[farthest] = True
            stack.append((first, farthest))
            stack.append((farthest, last))
    return [i for i, kept in enumerate(keep) if kept]
