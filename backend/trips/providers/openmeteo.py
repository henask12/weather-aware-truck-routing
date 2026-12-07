"""Open-Meteo hourly forecasts for many locations at once.

Docs: https://open-meteo.com/en/docs. One request can carry many coordinates; each location
counts toward the free tier's limits (600/min, 5,000/hour, 10,000/day), so callers dedupe and
cache points before asking.

Units are read back from `hourly_units` and converted, so the app never depends on a unit
parameter being honoured (e.g. snowfall in cm vs inches).
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Sequence
from datetime import datetime, timezone
from typing import Any

import httpx
from tenacity import (
    AsyncRetrying,
    retry_if_exception_type,
    stop_after_attempt,
    wait_exponential,
)

from trips.domain.geo import LatLon
from trips.domain.weather_time import HourlySeries

from .base import (
    ProviderRateLimited,
    ProviderUnavailable,
    provider_get,
    raise_for_provider_status,
)

logger = logging.getLogger(__name__)

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
HOURLY_VARIABLES = "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall"

TO_MPH = {"mp/h": 1.0, "mph": 1.0, "km/h": 0.621371, "m/s": 2.236936, "kn": 1.150779}
TO_INCHES = {"inch": 1.0, "in": 1.0, "mm": 1 / 25.4, "cm": 1 / 2.54}


class _Retryable(Exception):
    pass


class OpenMeteoProvider:
    def __init__(
        self,
        base_url: str = FORECAST_URL,
        api_key: str = "",
        batch_size: int = 100,
        concurrency: int = 4,
        retry_wait: Any = None,
    ):
        self.base_url = base_url
        self.api_key = api_key
        self.batch_size = batch_size
        self.semaphore = asyncio.Semaphore(concurrency)
        self.retry_wait = retry_wait or wait_exponential(multiplier=0.5, max=4)

    async def hourly(
        self,
        client: httpx.AsyncClient,
        points: Sequence[LatLon],
        start: int,
        hours: int,
    ) -> list[HourlySeries | None]:
        """Hourly series for each point from `start` (unix, on the hour) for `hours` hours.

        A batch that fails after retries yields None for its points (shown as Unknown) instead
        of failing the whole plan. A rate limit is raised so the API can return 503.
        """
        batches = [points[i : i + self.batch_size] for i in range(0, len(points), self.batch_size)]
        results = await asyncio.gather(
            *(self._batch(client, batch, start, hours) for batch in batches),
            return_exceptions=True,
        )
        series: list[HourlySeries | None] = []
        for batch, result in zip(batches, results, strict=True):
            if isinstance(result, ProviderRateLimited):
                raise result
            if isinstance(result, BaseException):
                logger.warning("Open-Meteo batch of %d points failed: %s", len(batch), result)
                series.extend([None] * len(batch))
            else:
                series.extend(result)
        return series

    async def timezone_at(self, client: httpx.AsyncClient, point: LatLon) -> dict[str, Any]:
        params = {
            "latitude": f"{point[0]:.4f}",
            "longitude": f"{point[1]:.4f}",
            "hourly": "wind_speed_10m",
            "forecast_hours": "1",
            "timezone": "auto",
        }
        if self.api_key:
            params["apikey"] = self.api_key
        response = await provider_get(client, self.base_url, params, "Open-Meteo")
        raise_for_provider_status(response, "Open-Meteo")
        data = response.json()
        return {
            "timezone": data.get("timezone", "UTC"),
            "abbreviation": data.get("timezone_abbreviation", ""),
            "utc_offset_seconds": data.get("utc_offset_seconds", 0),
        }

    async def _batch(
        self, client: httpx.AsyncClient, batch: Sequence[LatLon], start: int, hours: int
    ) -> list[HourlySeries | None]:
        params = {
            "latitude": ",".join(f"{lat:.4f}" for lat, _ in batch),
            "longitude": ",".join(f"{lon:.4f}" for _, lon in batch),
            "hourly": HOURLY_VARIABLES,
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "timeformat": "unixtime",
            "timezone": "GMT",
            "start_hour": _iso_hour(start),
            "end_hour": _iso_hour(start + (hours - 1) * 3600),
        }
        if self.api_key:
            params["apikey"] = self.api_key

        async with self.semaphore:
            async for attempt in AsyncRetrying(
                stop=stop_after_attempt(3),
                wait=self.retry_wait,
                retry=retry_if_exception_type((_Retryable, httpx.TransportError)),
                reraise=True,
            ):
                with attempt:
                    response = await client.get(self.base_url, params=params)
                    retryable = response.status_code == 429 or response.status_code >= 500
                    if retryable and attempt.retry_state.attempt_number < 3:
                        raise _Retryable(f"HTTP {response.status_code}")
                    raise_for_provider_status(response, "Open-Meteo")
        payload = response.json()
        items = payload if isinstance(payload, list) else [payload]
        if len(items) != len(batch):
            raise ProviderUnavailable("Open-Meteo returned a different number of locations")
        return [parse_series(item) for item in items]


def _iso_hour(unix: int) -> str:
    return datetime.fromtimestamp(unix, tz=timezone.utc).strftime("%Y-%m-%dT%H:00")


def _convert(values: list[Any] | None, factor: float, n: int) -> tuple[float | None, ...]:
    if values is None:
        return (None,) * n
    return tuple(None if v is None else float(v) * factor for v in values)


def parse_series(item: dict[str, Any]) -> HourlySeries | None:
    hourly = item.get("hourly")
    if not hourly or not hourly.get("time"):
        return None
    units = item.get("hourly_units", {})
    times = tuple(int(t) for t in hourly["time"])
    n = len(times)
    speed = TO_MPH.get(units.get("wind_speed_10m", "mp/h"), 1.0)
    gust = TO_MPH.get(units.get("wind_gusts_10m", "mp/h"), 1.0)
    return HourlySeries(
        times=times,
        wind_mph=_convert(hourly.get("wind_speed_10m"), speed, n),
        gust_mph=_convert(hourly.get("wind_gusts_10m"), gust, n),
        rain_in=_convert(hourly.get("rain"), TO_INCHES.get(units.get("rain", "inch"), 1.0), n),
        showers_in=_convert(
            hourly.get("showers"), TO_INCHES.get(units.get("showers", "inch"), 1.0), n
        ),
        snowfall_in=_convert(
            hourly.get("snowfall"), TO_INCHES.get(units.get("snowfall", "inch"), 1.0), n
        ),
    )
