"""In-memory providers for service and API tests: no network, fully deterministic."""

from __future__ import annotations

import asyncio
import itertools
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from trips.domain.geo import LatLon
from trips.domain.sampling import Span
from trips.domain.weather_time import HOUR, HourlySeries
from trips.providers.base import Place, ProviderRoute


def path_route(
    waypoints: Sequence[LatLon], duration_s: float, steps: int = 40, names=("I-80",)
) -> ProviderRoute:
    """A route through `waypoints`, densified to `steps` points per leg, at uniform speed."""
    points: list[LatLon] = []
    for (lat0, lon0), (lat1, lon1) in itertools.pairwise(waypoints):
        for i in range(steps):
            t = i / steps
            points.append((lat0 + (lat1 - lat0) * t, lon0 + (lon1 - lon0) * t))
    points.append(tuple(waypoints[-1]))
    return ProviderRoute(points=tuple(points), spans=(Span(0, duration_s),), road_names=names)


# Denver area -> eastern Colorado / Kansas border, three clearly different shapes.
ORIGIN = (40.0, -105.0)
DESTINATION = (40.0, -100.0)
DIRECT = path_route([ORIGIN, DESTINATION], 4 * HOUR, names=("I-76",))
NORTH = path_route([ORIGIN, (41.0, -102.5), DESTINATION], 5 * HOUR, names=("I-80",))
SOUTH = path_route([ORIGIN, (39.0, -102.5), DESTINATION], 5.2 * HOUR, names=("I-70",))


@dataclass
class FakeRouting:
    """Answers like a provider: `alternatives` for a request with alternatives, the fastest of
    them alone for a single-route request, and for a stop-point request either
    `detour_for(via)` or, without it, `detours[i]` for the i-th such request.
    `alternatives_delay_s` simulates a slow alternatives computation."""

    alternatives: list[ProviderRoute]
    detours: list[list[ProviderRoute]] = field(default_factory=list)
    detour_for: Callable[[Sequence[LatLon]], list[ProviderRoute]] | None = None
    places: list[Place] = field(default_factory=list)
    alternatives_delay_s: float = 0.0
    fail_with: Exception | None = None
    calls: list[dict[str, Any]] = field(default_factory=list)
    name: str = "fake"

    async def routes(self, client, origin, destination, **kwargs) -> list[ProviderRoute]:
        self.calls.append(kwargs)
        if self.fail_with is not None:
            raise self.fail_with
        if kwargs.get("via") is not None:
            if self.detour_for is not None:
                return self.detour_for(kwargs["via"])
            index = sum(1 for call in self.calls if call.get("via") is not None) - 1
            return self.detours[index] if index < len(self.detours) else []
        if kwargs.get("alternatives", 0) > 0:
            if self.alternatives_delay_s:
                await asyncio.sleep(self.alternatives_delay_s)
            return self.alternatives
        return self.alternatives[:1]

    async def geocode(self, client, query: str, limit: int = 5) -> list[Place]:
        return self.places[:limit]


Conditions = Callable[[float, float, int], tuple[float, float, float]]


def calm(lat: float, lon: float, t: int) -> tuple[float, float, float]:
    return 5.0, 0.0, 0.0


@dataclass
class FakeWeather:
    """Hourly series from `conditions(lat, lon, unix_hour) -> (wind_mph, rain_in, snow_in)`.

    Rain/snow at a timestamp are the totals for the hour before it, like Open-Meteo.
    """

    conditions: Conditions = calm
    requested_points: list[LatLon] = field(default_factory=list)

    async def hourly(self, client, points, start: int, hours: int) -> list[HourlySeries | None]:
        self.requested_points.extend(points)
        result = []
        for lat, lon in points:
            times = tuple(start + h * HOUR for h in range(hours))
            values = [self.conditions(lat, lon, t) for t in times]
            result.append(
                HourlySeries(
                    times=times,
                    wind_mph=tuple(v[0] for v in values),
                    gust_mph=tuple(v[0] + 10 for v in values),
                    rain_in=tuple(v[1] for v in values),
                    showers_in=(0.0,) * hours,
                    snowfall_in=tuple(v[2] for v in values),
                )
            )
        return result

    async def timezone_at(self, client, point: LatLon) -> dict[str, Any]:
        return {"timezone": "America/Denver", "abbreviation": "MST", "utc_offset_seconds": -25200}
