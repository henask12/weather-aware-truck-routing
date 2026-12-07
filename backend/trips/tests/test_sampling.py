import itertools
import math

import pytest

from trips.domain.geo import EARTH_RADIUS_M, haversine_m, simplify_indices
from trips.domain.sampling import (
    RouteTimeline,
    Span,
    build_timeline,
    checkpoint_miles,
    place_checkpoints,
)
from trips.domain.units import METERS_PER_MILE

DEPARTURE = 1_765_000_800

# A straight route due north along 100 W, from 40.00 N to 41.50 N, one vertex per 0.01 deg.
POINTS = [(40.0 + i * 0.01, -100.0) for i in range(151)]
TOTAL_MI = EARTH_RADIUS_M * math.radians(1.5) / METERS_PER_MILE  # ~103.6 mi
HALF_MI = TOTAL_MI / 2

# First half takes 1 h, second half 30 min: the truck speeds up halfway.
SPANS = [Span(start_index=0, duration_s=3600), Span(start_index=75, duration_s=1800)]


@pytest.fixture
def timeline() -> RouteTimeline:
    return build_timeline(POINTS, SPANS)


def test_haversine_along_a_meridian():
    expected = EARTH_RADIUS_M * math.radians(1.0)
    assert haversine_m((40.0, -100.0), (41.0, -100.0)) == pytest.approx(expected)


def test_timeline_totals(timeline):
    assert timeline.distance_m / METERS_PER_MILE == pytest.approx(TOTAL_MI)
    assert timeline.duration_s == pytest.approx(5400)


def test_span_time_is_spread_by_distance(timeline):
    assert timeline.cum_time_s[75] == pytest.approx(3600)  # end of the first span
    assert timeline.cum_time_s[150] == pytest.approx(5400)
    assert timeline.cum_time_s[30] == pytest.approx(3600 * 30 / 75)


def test_cumulative_time_never_decreases(timeline):
    times = timeline.cum_time_s
    assert all(b >= a for a, b in itertools.pairwise(times))


@pytest.mark.parametrize(
    ("interval", "expected"),
    [
        (25, [0, 25, 50, 75, 100, TOTAL_MI]),
        (50, [0, 50, 100, TOTAL_MI]),
        (10, [*range(0, 101, 10), TOTAL_MI]),
    ],
)
def test_checkpoint_miles(interval, expected):
    assert checkpoint_miles(TOTAL_MI, interval) == pytest.approx(expected)


def test_destination_replaces_a_mark_that_is_too_close():
    assert checkpoint_miles(100.05, 25) == pytest.approx([0, 25, 50, 75, 100.05])


def test_only_10_25_or_50_miles_allowed():
    with pytest.raises(ValueError):
        checkpoint_miles(100, 30)


def test_checkpoint_etas_follow_the_provider_speeds(timeline):
    checkpoints = place_checkpoints(timeline, 25, DEPARTURE)
    by_mile = {round(c.mile): c for c in checkpoints}
    # Mile 25 is in the slow first half (1 h for HALF_MI miles).
    assert by_mile[25].eta - DEPARTURE == pytest.approx(25 / HALF_MI * 3600, rel=1e-6)
    # Mile 75 is in the fast second half (30 min for HALF_MI miles).
    expected_75 = 3600 + (75 - HALF_MI) / HALF_MI * 1800
    assert by_mile[75].eta - DEPARTURE == pytest.approx(expected_75, rel=1e-6)


def test_checkpoints_include_both_ends_and_increase(timeline):
    checkpoints = place_checkpoints(timeline, 10, DEPARTURE)
    first, last = checkpoints[0], checkpoints[-1]
    assert (first.lat, first.lon, first.eta) == (40.0, -100.0, DEPARTURE)
    assert (last.lat, last.lon) == pytest.approx((41.5, -100.0))
    assert last.eta == pytest.approx(DEPARTURE + timeline.duration_s)
    etas = [c.eta for c in checkpoints]
    assert all(b > a for a, b in itertools.pairwise(etas))
    assert [c.index for c in checkpoints] == list(range(len(checkpoints)))


def test_checkpoint_positions_are_on_the_route(timeline):
    for checkpoint in place_checkpoints(timeline, 25, DEPARTURE):
        expected_lat = 40.0 + math.degrees(checkpoint.mile * METERS_PER_MILE / EARTH_RADIUS_M)
        assert checkpoint.lat == pytest.approx(expected_lat, abs=1e-9)
        assert checkpoint.lon == pytest.approx(-100.0)


def test_position_at_time_is_clamped_and_interpolated(timeline):
    assert timeline.position_at(-10) == (40.0, -100.0)
    assert timeline.position_at(10**9) == pytest.approx((41.5, -100.0))
    assert timeline.position_at(3600) == pytest.approx((40.75, -100.0))


def test_simplify_keeps_ends_and_drops_collinear_points(timeline):
    simple = timeline.simplified(tolerance_m=5)
    assert len(simple.points) == 2  # a straight line needs only its two ends
    assert simple.duration_s == pytest.approx(timeline.duration_s)


def test_simplify_keeps_a_real_corner():
    corner = [(40.0, -100.0), (40.0, -99.5), (40.0, -99.0), (40.5, -99.0), (41.0, -99.0)]
    assert simplify_indices(corner, tolerance_m=50) == [0, 2, 4]


@pytest.mark.parametrize(
    "spans",
    [
        [],
        [Span(1, 100)],
        [Span(0, 100), Span(0, 100)],
        [Span(0, 100), Span(150, 100)],
    ],
)
def test_invalid_spans_are_rejected(spans):
    with pytest.raises(ValueError):
        build_timeline(POINTS, spans)
