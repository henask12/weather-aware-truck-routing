import pytest

from trips.domain.weather_time import HOUR, HourlySeries, floor_hour, sample_at

T0 = 1_765_000_800  # on the hour


def series(**overrides):
    """Three hourly values: T0, T0+1h, T0+2h."""
    columns = {
        "wind_mph": (10.0, 20.0, 30.0),
        "gust_mph": (15.0, 25.0, 35.0),
        "rain_in": (0.0, 0.05, 0.30),
        "showers_in": (0.0, 0.05, 0.0),
        "snowfall_in": (0.0, 0.0, 1.2),
    }
    columns.update(overrides)
    return HourlySeries(times=(T0, T0 + HOUR, T0 + 2 * HOUR), **columns)


def test_floor_hour():
    assert floor_hour(T0 + 40 * 60) == T0
    assert floor_hour(T0) == T0


def test_precipitation_comes_from_the_hour_the_truck_drives_through():
    # ETA 40 minutes past T0: the hour T0..T0+1h, whose totals are stamped T0+1h.
    sample = sample_at(series(), T0 + 40 * 60)
    assert sample.rain_in_hr == pytest.approx(0.10)  # rain 0.05 + showers 0.05
    assert sample.snow_in_hr == 0.0
    assert sample.gust_mph == 25.0


def test_eta_exactly_on_the_hour_uses_the_hour_ahead():
    sample = sample_at(series(), T0 + HOUR)
    assert sample.rain_in_hr == pytest.approx(0.30)  # stamped T0+2h, covers T0+1h..T0+2h
    assert sample.snow_in_hr == pytest.approx(1.2)
    assert sample.wind_mph == 20.0  # wind at exactly T0+1h


def test_wind_is_interpolated_between_hours():
    assert sample_at(series(), T0 + 15 * 60).wind_mph == 12.5
    assert sample_at(series(), T0 + 30 * 60).wind_mph == 15.0


def test_rain_and_showers_are_summed_without_float_noise():
    sample = sample_at(series(rain_in=(0.0, 0.07, 0.0), showers_in=(0.0, 0.03, 0.0)), T0 + 60)
    assert sample.rain_in_hr == 0.1


def test_outside_the_forecast_returns_none():
    assert sample_at(series(), T0 - 60) is None  # before the first hour
    assert sample_at(series(), T0 + 2 * HOUR + 60) is None  # no hour after the last


def test_missing_values_return_none():
    assert sample_at(series(wind_mph=(10.0, None, 30.0)), T0 + 60) is None
    assert sample_at(series(rain_in=(0.0, None, 0.0)), T0 + 60) is None


def test_missing_gust_is_allowed():
    sample = sample_at(series(gust_mph=(None, None, None)), T0 + 60)
    assert sample is not None
    assert sample.gust_mph is None


def test_columns_must_match_times():
    with pytest.raises(ValueError):
        HourlySeries(
            times=(T0,),
            wind_mph=(1.0, 2.0),
            gust_mph=(1.0,),
            rain_in=(0.0,),
            showers_in=(0.0,),
            snowfall_in=(0.0,),
        )
