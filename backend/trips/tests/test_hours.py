import pytest

from trips.domain.hours import BREAK_S, HOUR, REST_S, plan_stops, required_stops, with_stops
from trips.domain.sampling import RouteTimeline, place_checkpoints


def straight(hours: float, miles_per_hour: float = 60.0) -> RouteTimeline:
    """A straight route north along a meridian, driven at a constant speed, one vertex per hour."""
    n = int(hours) + 1
    times = [h * HOUR for h in range(n)] + ([hours * HOUR] if hours != int(hours) else [])
    meters = [t / HOUR * miles_per_hour * 1609.344 for t in times]
    points = [(30.0 + m / 111_000, -100.0) for m in meters]
    return RouteTimeline(tuple(points), tuple(meters), tuple(times))


def test_short_trips_need_no_stop():
    assert required_stops(7.9 * HOUR) == []
    assert required_stops(8 * HOUR) == []  # arriving exactly at 8 h needs no break


def test_a_break_after_8_hours_then_a_rest_at_11():
    stops = required_stops(20 * HOUR)
    assert [(s.kind, s.drive_s / HOUR) for s in stops] == [
        ("break", 8),
        ("rest", 11),
        ("break", 19),
    ]


def test_two_days_of_driving():
    stops = required_stops(30 * HOUR)
    assert [(s.kind, s.drive_s / HOUR) for s in stops] == [
        ("break", 8),
        ("rest", 11),
        ("break", 19),
        ("rest", 22),
    ]


def test_stops_push_later_checkpoints_back():
    timeline = straight(9.5)
    clock = with_stops(timeline, required_stops(timeline.duration_s))
    assert clock.duration_s == pytest.approx(9.5 * HOUR + BREAK_S)
    assert clock.distance_m == pytest.approx(timeline.distance_m)
    checkpoints = place_checkpoints(clock, 50, departure=0)
    by_mile = {round(cp.mile): cp.eta / HOUR for cp in checkpoints}
    assert by_mile[450] == pytest.approx(7.5)  # before the break: unchanged
    assert by_mile[500] == pytest.approx(500 / 60 + 0.5)  # after it: half an hour later
    # The truck waits at the break: same place for 30 minutes.
    assert clock.position_at(8.1 * HOUR) == pytest.approx(clock.position_at(8.4 * HOUR))


def test_plan_stops_describes_each_stop():
    clock, stops = plan_stops(straight(12))
    assert [s["kind"] for s in stops] == ["break", "rest"]
    rest = stops[1]
    assert rest["arrive_s"] == pytest.approx(11 * HOUR + BREAK_S)
    assert rest["leave_s"] == pytest.approx(rest["arrive_s"] + REST_S)
    assert rest["distance_m"] == pytest.approx(11 * 60 * 1609.344)
    assert clock.duration_s == pytest.approx(12 * HOUR + BREAK_S + REST_S)
