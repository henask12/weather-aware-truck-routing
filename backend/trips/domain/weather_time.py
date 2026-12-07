"""Reading an hourly forecast at an exact ETA.

Open-Meteo semantics (https://open-meteo.com/en/docs):
- rain, showers, snowfall: totals over the hour BEFORE each timestamp;
- wind_gusts_10m: maximum over the hour BEFORE each timestamp;
- wind_speed_10m: the value AT the timestamp.

So for an ETA of 14:40 the truck drives through the hour 14:00-15:00, whose precipitation and
gusts are stamped 15:00. Wind is interpolated linearly between 14:00 and 15:00.

Values are rounded to the precision the API reports (0.1 mph, 0.001 in) before
classification, so the number shown to the user is exactly the number that was classified.
"""

from __future__ import annotations

from bisect import bisect_left
from dataclasses import dataclass

from .risk import WeatherSample
from .units import SECONDS_PER_HOUR

HOUR = SECONDS_PER_HOUR


@dataclass(frozen=True)
class HourlySeries:
    """One location's hourly forecast. Times are unix seconds (UTC), on the hour, ascending."""

    times: tuple[int, ...]
    wind_mph: tuple[float | None, ...]
    gust_mph: tuple[float | None, ...]
    rain_in: tuple[float | None, ...]
    showers_in: tuple[float | None, ...]
    snowfall_in: tuple[float | None, ...]

    def __post_init__(self) -> None:
        n = len(self.times)
        columns = (self.wind_mph, self.gust_mph, self.rain_in, self.showers_in, self.snowfall_in)
        if any(len(column) != n for column in columns):
            raise ValueError("every hourly column must have one value per timestamp")

    def index_of(self, t: int) -> int | None:
        i = bisect_left(self.times, t)
        if i < len(self.times) and self.times[i] == t:
            return i
        return None


def floor_hour(t: float) -> int:
    return int(t // HOUR) * HOUR


def sample_at(series: HourlySeries, eta: float) -> WeatherSample | None:
    """Weather the truck meets at `eta` (unix seconds), or None if the forecast can't say."""
    start = floor_hour(eta)
    end = start + HOUR
    i_start = series.index_of(start)
    i_end = series.index_of(end)
    if i_start is None or i_end is None:
        return None

    wind_start = series.wind_mph[i_start]
    wind_end = series.wind_mph[i_end]
    rain = series.rain_in[i_end]
    showers = series.showers_in[i_end]
    snow = series.snowfall_in[i_end]
    if None in (wind_start, wind_end, rain, showers, snow):
        return None
    assert wind_start is not None and wind_end is not None  # for the type checker
    assert rain is not None and showers is not None and snow is not None

    fraction = (eta - start) / HOUR
    wind = wind_start + (wind_end - wind_start) * fraction
    gust = series.gust_mph[i_end]

    return WeatherSample(
        wind_mph=round(max(wind, 0.0), 1),
        rain_in_hr=round(max(rain + showers, 0.0), 3),
        snow_in_hr=round(max(snow, 0.0), 3),
        gust_mph=None if gust is None else round(max(gust, 0.0), 1),
    )
