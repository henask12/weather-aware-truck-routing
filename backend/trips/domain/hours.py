"""Driver hours of service: where a truck has to stop, and what that does to its arrival times.

US federal rules for property-carrying drivers (FMCSA, 49 CFR 395.3), as a dispatcher plans:
- a 30-minute break before driving past 8 hours in total since the last break or rest;
- at most 11 hours of driving, then 10 hours off duty, which also resets the break clock.

The 14-hour on-duty window is not modelled: with only the 30-minute break as off-duty time
inside a shift, the 11-hour driving limit is reached first. The provider's drive time is
treated as pure driving; loading, fuel and traffic delays are not added.
"""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from dataclasses import dataclass

from .sampling import RouteTimeline

HOUR = 3600.0
BREAK_AFTER_S = 8 * HOUR
BREAK_S = 0.5 * HOUR
DRIVE_LIMIT_S = 11 * HOUR
REST_S = 10 * HOUR


@dataclass(frozen=True)
class Stop:
    """A required stop, `drive_s` seconds of driving into the trip."""

    kind: str  # "break" (30 min) or "rest" (10 h)
    drive_s: float
    duration_s: float


def required_stops(drive_s: float) -> list[Stop]:
    """The stops a trip of `drive_s` seconds of driving needs before it arrives, in order."""
    stops: list[Stop] = []
    at = 0.0  # driving done so far
    since_break = 0.0
    since_rest = 0.0
    while True:
        to_break = BREAK_AFTER_S - since_break
        to_rest = DRIVE_LIMIT_S - since_rest
        step = min(to_break, to_rest)
        if at + step >= drive_s:  # arrives before the next stop is due
            return stops
        at += step
        since_break += step
        since_rest += step
        if to_rest <= to_break:
            stops.append(Stop("rest", at, REST_S))
            since_break = since_rest = 0.0
        else:
            stops.append(Stop("break", at, BREAK_S))
            since_break = 0.0


def with_stops(timeline: RouteTimeline, stops: list[Stop]) -> RouteTimeline:
    """The timeline in clock time: at each stop the truck stays put for the stop's duration.

    A stop becomes two vertices at the same place and distance (arrive, leave), so positions
    and checkpoint times keep interpolating as before; a checkpoint exactly at a stop gets the
    time the truck arrives there.
    """
    if not stops:
        return timeline
    points = list(timeline.points)
    dist = list(timeline.cum_dist_m)
    times = list(timeline.cum_time_s)
    for stop in reversed(stops):  # later stops first, so earlier indices stay valid
        lat, lon, _ = _at_drive_time(timeline, stop.drive_s)
        distance = _distance_at(timeline, stop.drive_s)
        i = bisect_right(times, stop.drive_s)
        points[i:i] = [(lat, lon), (lat, lon)]
        dist[i:i] = [distance, distance]
        times[i:i] = [stop.drive_s, stop.drive_s]
        # Everything after the stop happens `duration_s` later, the leave vertex included.
        for j in range(i + 1, len(times)):
            times[j] += stop.duration_s
    return RouteTimeline(tuple(points), tuple(dist), tuple(times))


def plan_stops(timeline: RouteTimeline) -> tuple[RouteTimeline, list[dict[str, float | str]]]:
    """The clock-time timeline and the stops as plain data (mile, place, arrive/leave offsets)."""
    stops = required_stops(timeline.duration_s)
    clock = with_stops(timeline, stops)
    described = []
    waited = 0.0
    for stop in stops:
        lat, lon, _ = _at_drive_time(timeline, stop.drive_s)
        arrive = stop.drive_s + waited
        described.append(
            {
                "kind": stop.kind,
                "distance_m": _distance_at(timeline, stop.drive_s),
                "lat": lat,
                "lon": lon,
                "arrive_s": arrive,
                "leave_s": arrive + stop.duration_s,
            }
        )
        waited += stop.duration_s
    return clock, described


def _at_drive_time(timeline: RouteTimeline, drive_s: float) -> tuple[float, float, float]:
    lat, lon = timeline.position_at(drive_s)
    return lat, lon, drive_s


def _distance_at(timeline: RouteTimeline, drive_s: float) -> float:
    times, dist = timeline.cum_time_s, timeline.cum_dist_m
    i = bisect_left(times, drive_s)
    if i <= 0:
        return dist[0]
    if i >= len(times):
        return dist[-1]
    t0, t1 = times[i - 1], times[i]
    share = 0.0 if t1 == t0 else (drive_s - t0) / (t1 - t0)
    return dist[i - 1] + (dist[i] - dist[i - 1]) * share
