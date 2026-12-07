from trips.domain.departures import HOUR, RouteSchedule, departure_options
from trips.domain.weather_time import HourlySeries

T0 = 1_800_000_000 - 1_800_000_000 % HOUR  # on the hour
HOURS = 40


def series(wind_at):
    """Hourly series whose wind at each hour is wind_at(hours after T0)."""
    times = tuple(T0 + h * HOUR for h in range(HOURS))
    winds = tuple(float(wind_at(h)) for h in range(HOURS))
    zeros = (0.0,) * HOURS
    return HourlySeries(
        times=times,
        wind_mph=winds,
        gust_mph=winds,
        rain_in=zeros,
        showers_in=zeros,
        snowfall_in=zeros,
    )


def route(route_id, duration_h, wind_at, checkpoints=4):
    """A route whose checkpoints all see `wind_at`, reached evenly over the drive."""
    etas = [T0 + duration_h * HOUR * (i + 1) / checkpoints for i in range(checkpoints)]
    return RouteSchedule(
        route_id=route_id,
        distance_mi=100.0 * checkpoints,
        duration_s=duration_h * HOUR,
        miles=[100.0 * (i + 1) for i in range(checkpoints)],
        etas=etas,
        series=[series(wind_at)] * checkpoints,
    )


def storm_until(hour, mph=50):
    return lambda h: mph if h < hour else 10


def test_leaving_after_a_storm_lets_the_fast_route_win():
    fast = route("A", 4, storm_until(5))  # 50 mph (Severe) until hour 5
    slow = route("B", 5, lambda h: 10)  # calm all day
    options = departure_options([fast, slow], T0, load_lb=20_000, hours=8)

    assert [o["offset_h"] for o in options] == list(range(9))
    assert options[0]["route_id"] == "B" and options[0]["worst_level"] == "low"
    assert options[0]["arrival"] == T0 + 5 * HOUR
    # From hour 5 the storm is gone before the fast route's first checkpoint.
    later = options[5]
    assert later["route_id"] == "A" and later["worst_level"] == "low"
    assert later["arrival"] == T0 + 9 * HOUR


def test_options_report_the_best_routes_risk_and_stop_at_the_latest_departure():
    stormy = route("A", 4, storm_until(30, mph=60))  # No Travel all day
    options = departure_options([stormy], T0, load_lb=20_000, hours=24, latest=T0 + 3 * HOUR)
    assert len(options) == 4
    assert options[0]["worst_level"] == "no_travel"
    assert options[0]["miles"]["no_travel"] == 400.0


def test_hours_past_the_forecast_are_unknown_not_low():
    late = route("A", 4, lambda h: 10)
    options = departure_options([late], T0, load_lb=20_000, hours=HOURS)
    last = options[-1]
    assert last["unknown_mi"] > 0
