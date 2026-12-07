"""Small geometry helpers on (lat, lon) points in degrees."""

from __future__ import annotations

import itertools
import math
from collections.abc import Sequence

EARTH_RADIUS_M = 6_371_008.8
WEB_MERCATOR_RADIUS_M = 6_378_137.0

LatLon = tuple[float, float]


def bearing_deg(a: LatLon, b: LatLon) -> float:
    """Initial compass bearing from a to b, 0-360 degrees."""
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    dlon = lon2 - lon1
    x = math.sin(dlon) * math.cos(lat2)
    y = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def destination_point(origin: LatLon, bearing: float, distance_m: float) -> LatLon:
    """The point `distance_m` away from `origin` along a compass bearing."""
    lat1, lon1 = map(math.radians, origin)
    theta = math.radians(bearing)
    delta = distance_m / EARTH_RADIUS_M
    lat2 = math.asin(
        math.sin(lat1) * math.cos(delta) + math.cos(lat1) * math.sin(delta) * math.cos(theta)
    )
    lon2 = lon1 + math.atan2(
        math.sin(theta) * math.sin(delta) * math.cos(lat1),
        math.cos(delta) - math.sin(lat1) * math.sin(lat2),
    )
    return math.degrees(lat2), (math.degrees(lon2) + 540) % 360 - 180


def to_mercator(lat: float, lon: float) -> tuple[float, float]:
    """Web Mercator metres (EPSG:3857), the projection the map draws in."""
    x = WEB_MERCATOR_RADIUS_M * math.radians(lon)
    y = WEB_MERCATOR_RADIUS_M * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    return x, y


def from_mercator(x: float, y: float) -> LatLon:
    lon = math.degrees(x / WEB_MERCATOR_RADIUS_M)
    lat = math.degrees(2 * math.atan(math.exp(y / WEB_MERCATOR_RADIUS_M)) - math.pi / 2)
    return lat, lon


def mercator_scale(lat: float) -> float:
    """How many Mercator metres one ground metre covers at this latitude."""
    return 1 / math.cos(math.radians(lat))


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
