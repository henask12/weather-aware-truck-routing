"""Cached weather lookups shared by plans and heatmaps.

Points are snapped to a 0.05 degree grid (about 5 km, near the forecast models' resolution) so
overlapping routes, re-runs and nearby plans reuse the same forecasts instead of spending
Open-Meteo calls.
"""

from __future__ import annotations

import math
from collections.abc import Sequence

import httpx
from django.core.cache import cache

from trips.domain.geo import LatLon
from trips.domain.weather_time import HOUR, HourlySeries, floor_hour
from trips.providers.openmeteo import OpenMeteoProvider

SNAP_DEG = 0.05
CACHE_TTL_S = 60 * 60  # forecasts update about hourly; a longer cache also spares the rate limit
MAX_WINDOW_HOURS = 16 * 24  # Open-Meteo's forecast horizon


def snap(point: LatLon) -> LatLon:
    return (
        round(round(point[0] / SNAP_DEG) * SNAP_DEG, 2),
        round(round(point[1] / SNAP_DEG) * SNAP_DEG, 2),
    )


def weather_window(first: float, last: float) -> tuple[int, int]:
    """(start, hours) covering every hour sample_at may read between `first` and `last`.

    Hours are rounded up to a multiple of 12 so nearby requests share cache entries.
    """
    start = floor_hour(first)
    needed = math.ceil((last - start) / HOUR) + 2
    return start, min(math.ceil(needed / 12) * 12, MAX_WINDOW_HOURS)


async def hourly_for_points(
    provider: OpenMeteoProvider,
    client: httpx.AsyncClient,
    points: Sequence[LatLon],
    start: int,
    hours: int,
) -> dict[LatLon, HourlySeries | None]:
    """Forecasts keyed by snapped point. Look results up with `snap(point)`."""
    unique = sorted({snap(point) for point in points})
    keys = {point: f"wx:{point[0]:.2f}:{point[1]:.2f}:{start}:{hours}" for point in unique}
    cached = await cache.aget_many(list(keys.values()))
    missing = [point for point in unique if keys[point] not in cached]

    fetched = await provider.hourly(client, missing, start, hours) if missing else []
    fresh = {keys[p]: s for p, s in zip(missing, fetched, strict=True) if s is not None}
    if fresh:
        await cache.aset_many(fresh, CACHE_TTL_S)

    result: dict[LatLon, HourlySeries | None] = {p: cached.get(keys[p]) for p in unique}
    result.update(zip(missing, fetched, strict=True))
    return result
