import base64
import math

import numpy as np
import pytest

from trips.domain.alternatives import (
    detour_corridors,
    is_distinct,
    overlap_fraction,
    pick_distinct,
    within_time_budget,
)
from trips.domain.corridor import corridor_grid
from trips.domain.geo import (
    bearing_deg,
    destination_point,
    from_mercator,
    haversine_m,
    to_mercator,
)
from trips.domain.heatmap import UNKNOWN_U8, UNKNOWN_U16, build_frames
from trips.domain.sampling import Span, build_timeline
from trips.domain.units import miles_to_meters
from trips.domain.weather_time import HOUR, HourlySeries


def line(start, end, steps=60, duration=3600):
    points = [
        (start[0] + (end[0] - start[0]) * i / steps, start[1] + (end[1] - start[1]) * i / steps)
        for i in range(steps + 1)
    ]
    return build_timeline(points, [Span(0, duration)])


# --- geo helpers ----------------------------------------------------------------------------


def test_mercator_round_trip():
    lat, lon = from_mercator(*to_mercator(41.5, -102.25))
    assert (lat, lon) == pytest.approx((41.5, -102.25))


def test_bearing_and_destination():
    assert bearing_deg((40, -100), (41, -100)) == pytest.approx(0)
    assert bearing_deg((40, -100), (40, -99)) == pytest.approx(89.68, abs=0.01)
    end = destination_point((40, -100), 90, 50_000)
    assert haversine_m((40, -100), end) == pytest.approx(50_000, rel=1e-6)


# --- corridor grid --------------------------------------------------------------------------


def test_corridor_grid_covers_the_route_with_about_the_target_cells():
    route = [(40.0, -105.0 + i * 0.1) for i in range(51)]  # ~265 mi due east
    grid = corridor_grid([route], buffer_mi=25, target_cells=200)

    assert 120 <= len(grid.cells) <= 300
    assert len(grid.indices) == len(grid.cells)
    assert list(grid.indices) == sorted(grid.indices)
    assert max(grid.indices) < grid.width * grid.height
    assert grid.west < -105 and grid.east > -100 and grid.south < 40 < grid.north

    # Every cell centre lies within the buffer (plus half a cell diagonal) of the route.
    reach = miles_to_meters(25) + grid.cell_km * 1000 * math.sqrt(2) / 2
    for cell in grid.cells:
        assert min(haversine_m(cell, p) for p in route) <= reach * 1.05


def test_corridor_cell_size_is_clamped():
    short = [(40.0, -105.0), (40.0, -104.9)]
    assert corridor_grid([short], target_cells=10_000).cell_km == pytest.approx(10, rel=0.01)


def test_corridor_needs_a_route():
    with pytest.raises(ValueError):
        corridor_grid([[(40.0, -105.0)]])


# --- distinct routes ------------------------------------------------------------------------


def test_identical_routes_fully_overlap():
    a = line((40, -105), (40, -100))
    assert overlap_fraction(a, a) == pytest.approx(1.0)


def test_parallel_routes_far_apart_do_not_overlap():
    a = line((40, -105), (40, -100))
    b = line((40.5, -105), (40.5, -100))  # ~35 mi north
    assert overlap_fraction(a, b) == 0.0
    assert is_distinct(b, [a])


def test_route_sharing_half_its_length():
    a = line((40, -105), (40, -100))
    b = build_timeline(
        [
            *[(40.0, -105 + i * 0.05) for i in range(51)],
            *[(40.0 + i * 0.05, -102.5) for i in range(1, 21)],
        ],
        [Span(0, 3600)],
    )
    assert overlap_fraction(b, a) == pytest.approx(2.5 / 3.5, abs=0.06)


def test_pick_distinct_drops_a_near_duplicate():
    a = line((40, -105), (40, -100))
    nudged = line((40.001, -105), (40.001, -100))  # ~110 m away
    other = line((41, -105), (41, -100))
    assert pick_distinct([a, nudged, other]) == [0, 2]


def test_detour_corridors_sit_either_side_of_the_route():
    route = line((40, -105), (40, -100))  # due east, ~265 mi
    left, right = detour_corridors(route)
    assert len(left) == len(right) == 2
    offset = route.distance_m * 0.12
    for share, l_point, r_point in zip((1 / 3, 2 / 3), left, right, strict=True):
        on_route = route.locate(route.distance_m * share)[:2]
        assert haversine_m(on_route, l_point) == pytest.approx(offset, rel=0.01)
        assert haversine_m(on_route, r_point) == pytest.approx(offset, rel=0.01)
        assert l_point[0] > 40 > r_point[0]  # north and south of an eastbound route
    assert left[0][1] < left[1][1]  # in driving order


def test_detour_offset_is_capped_on_long_trips():
    route = line((40, -120), (40, -75))  # ~2,370 mi
    (first, _), _ = detour_corridors(route)
    on_route = route.locate(route.distance_m / 3)[:2]
    assert haversine_m(on_route, first) == pytest.approx(miles_to_meters(120), rel=0.01)


def test_time_budget():
    assert within_time_budget(line((40, -105), (40, -100), duration=5400), fastest_s=3600)
    assert not within_time_budget(line((40, -105), (40, -100), duration=5401), fastest_s=3600)


# --- heatmap frames -------------------------------------------------------------------------

T0 = 1_765_000_800


def series(wind, rain=0.0, snow=0.0, hours=4):
    times = tuple(T0 + h * HOUR for h in range(hours))
    return HourlySeries(
        times=times,
        wind_mph=(wind,) * hours,
        gust_mph=(wind,) * hours,
        rain_in=(rain,) * hours,
        showers_in=(0.0,) * hours,
        snowfall_in=(snow,) * hours,
    )


def decode(data, dtype):
    return np.frombuffer(base64.b64decode(data), dtype=dtype)


def test_frames_are_frame_major_and_quantized():
    frames = build_frames([series(38, rain=0.3), None, series(10)], T0, 42_000, frame_count=3)
    assert (frames["cells"], frames["frames"], frames["start"]) == (3, 3, T0)
    risk = decode(frames["risk"], np.uint8).reshape(3, 3)
    wind = decode(frames["wind_mph"], np.uint8).reshape(3, 3)
    rain = decode(frames["rain_milli_in"], "<u2").reshape(3, 3)

    assert list(risk[0]) == [3, UNKNOWN_U8, 0]  # 38 mph + 42,000 lb -> Severe
    assert list(wind[1]) == [38, UNKNOWN_U8, 10]
    assert list(rain[2]) == [300, UNKNOWN_U16, 0]


def test_frames_past_the_forecast_are_unknown():
    frames = build_frames([series(10, hours=2)], T0, 10_000, frame_count=3)
    assert list(decode(frames["risk"], np.uint8)) == [0, UNKNOWN_U8, UNKNOWN_U8]
