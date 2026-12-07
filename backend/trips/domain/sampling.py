"""Route timelines and checkpoints.

A provider returns a polyline plus "spans": stretches of the route with their own drive time.
`build_timeline` spreads each span's time over its vertices in proportion to distance, so the
truck's ETA anywhere on the route reflects the provider's speeds (slow city stretches, fast
interstate), not one average speed.

`place_checkpoints` then drops a checkpoint at mile 0, every N miles and at the destination.
"""

from __future__ import annotations

import itertools
from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass

from .geo import LatLon, cumulative_distances_m, simplify_indices
from .units import meters_to_miles, miles_to_meters

ALLOWED_INTERVALS_MI = (10, 25, 50)

# If the destination is closer than this to the last regular checkpoint, the regular one is
# dropped so two checkpoints never sit on top of each other.
MIN_GAP_MI = 0.1


@dataclass(frozen=True)
class Span:
    """A stretch of the route starting at polyline index `start_index`, taking `duration_s`.

    It runs until the next span's start index (or the last point).
    """

    start_index: int
    duration_s: float


@dataclass(frozen=True)
class RouteTimeline:
    """A route's vertices with the cumulative distance and drive time at each one."""

    points: tuple[LatLon, ...]
    cum_dist_m: tuple[float, ...]
    cum_time_s: tuple[float, ...]

    @property
    def distance_m(self) -> float:
        return self.cum_dist_m[-1]

    @property
    def duration_s(self) -> float:
        return self.cum_time_s[-1]

    def locate(self, distance_m: float) -> tuple[float, float, float]:
        """(lat, lon, seconds from departure) at a distance along the route."""
        return _interpolate(self.cum_dist_m, distance_m, self.points, self.cum_time_s)

    def position_at(self, seconds: float) -> tuple[float, float]:
        """Where the truck is `seconds` after departure (clamped to the route's ends)."""
        lat, lon, _ = _interpolate(self.cum_time_s, seconds, self.points, self.cum_dist_m)
        return lat, lon

    def simplified(self, tolerance_m: float) -> RouteTimeline:
        """Fewer vertices for the map, each keeping its original distance and time."""
        keep = set(simplify_indices(self.points, tolerance_m))
        # Never drop a stop (two vertices at one distance, time passing between them): the
        # map's trucks would glide through a driver's break instead of waiting.
        for i in range(1, len(self.cum_dist_m)):
            if (
                self.cum_dist_m[i] == self.cum_dist_m[i - 1]
                and self.cum_time_s[i] > self.cum_time_s[i - 1]
            ):
                keep.update((i - 1, i))
        keep = sorted(keep)
        return RouteTimeline(
            points=tuple(self.points[i] for i in keep),
            cum_dist_m=tuple(self.cum_dist_m[i] for i in keep),
            cum_time_s=tuple(self.cum_time_s[i] for i in keep),
        )


@dataclass(frozen=True)
class Checkpoint:
    index: int
    mile: float
    lat: float
    lon: float
    eta: float  # unix seconds, UTC


def build_timeline(points: Sequence[LatLon], spans: Sequence[Span]) -> RouteTimeline:
    if len(points) < 2:
        raise ValueError("a route needs at least two points")
    if not spans or spans[0].start_index != 0:
        raise ValueError("spans must start at index 0")
    starts = [span.start_index for span in spans]
    if any(b <= a for a, b in itertools.pairwise(starts)):
        raise ValueError("span start indices must increase")
    if starts[-1] >= len(points) - 1:
        raise ValueError("the last span must start before the last point")

    cum_dist = cumulative_distances_m(points)
    cum_time = [0.0] * len(points)
    ends = [*starts[1:], len(points) - 1]
    for span, start, end in zip(spans, starts, ends, strict=True):
        span_length = cum_dist[end] - cum_dist[start]
        segments = end - start
        for i in range(start + 1, end + 1):
            if span_length > 0:
                share = (cum_dist[i] - cum_dist[i - 1]) / span_length
            else:  # zero-length span (e.g. a stop): spread its time evenly
                share = 1 / segments
            cum_time[i] = cum_time[i - 1] + span.duration_s * share
    return RouteTimeline(tuple(points), tuple(cum_dist), tuple(cum_time))


def checkpoint_miles(total_mi: float, interval_mi: int) -> list[float]:
    """Mile marks: 0, N, 2N, ... and the destination."""
    if interval_mi not in ALLOWED_INTERVALS_MI:
        raise ValueError(f"interval must be one of {ALLOWED_INTERVALS_MI} miles")
    marks: list[float] = []
    k = 0
    while k * interval_mi < total_mi - MIN_GAP_MI:
        marks.append(float(k * interval_mi))
        k += 1
    marks.append(total_mi)
    return marks


def place_checkpoints(
    timeline: RouteTimeline, interval_mi: int, departure: float
) -> list[Checkpoint]:
    total_mi = meters_to_miles(timeline.distance_m)
    checkpoints = []
    for index, mile in enumerate(checkpoint_miles(total_mi, interval_mi)):
        lat, lon, seconds = timeline.locate(miles_to_meters(mile))
        checkpoints.append(
            Checkpoint(index=index, mile=mile, lat=lat, lon=lon, eta=departure + seconds)
        )
    return checkpoints


def _interpolate(
    keys: Sequence[float], value: float, points: Sequence[LatLon], other: Sequence[float]
) -> tuple[float, float, float]:
    """Interpolate a point (and a second per-vertex quantity) at `value` along `keys`."""
    if value <= keys[0]:
        return points[0][0], points[0][1], other[0]
    if value >= keys[-1]:
        return points[-1][0], points[-1][1], other[-1]
    i = bisect_right(keys, value) - 1
    k0, k1 = keys[i], keys[i + 1]
    t = 0.0 if k1 == k0 else (value - k0) / (k1 - k0)
    (lat0, lon0), (lat1, lon1) = points[i], points[i + 1]
    return (
        lat0 + (lat1 - lat0) * t,
        lon0 + (lon1 - lon0) * t,
        other[i] + (other[i + 1] - other[i]) * t,
    )
