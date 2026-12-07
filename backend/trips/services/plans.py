"""Building a plan: routes, checkpoints, weather at each ETA, risk, ranking. Plus its heatmap."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime
from time import perf_counter
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from trips.domain.alternatives import MAX_DURATION_RATIO
from trips.domain.corridor import corridor_grid
from trips.domain.heatmap import FRAME_COUNT, build_frames
from trips.domain.ranking import RankedRoute, covered_miles, rank_routes, summarize_route
from trips.domain.risk import RiskLevel, assess
from trips.domain.sampling import RouteTimeline, place_checkpoints
from trips.domain.units import lb_to_kg, meters_to_miles
from trips.domain.weather_time import floor_hour, sample_at
from trips.providers.base import Place, RoutingProvider
from trips.providers.openmeteo import OpenMeteoProvider

from .routing import RouteSearch, fetch_routes
from .weather import hourly_for_points, snap, weather_window

ROUTE_IDS = "ABC"
# Typical tractor-trailer empty weight. Routing restrictions apply to gross weight
# (truck + load); the brief's load rules use the load alone.
TARE_WEIGHT_LB = 35_000
MAX_PATH_POINTS = 2000
HTTP_TIMEOUT = httpx.Timeout(25.0, connect=5.0)


@dataclass(frozen=True)
class PlanRequest:
    origin: Place
    destination: Place
    departure: datetime  # timezone-aware
    timezone: str  # IANA name the user entered the departure in
    load_lb: float
    interval_mi: int


class Timer:
    """Stage durations for the Server-Timing header: name -> (milliseconds, description)."""

    def __init__(self) -> None:
        self.timings: dict[str, tuple[float, str]] = {}

    def lap(self, name: str, started: float, description: str = "") -> float:
        now = perf_counter()
        self.timings[name] = ((now - started) * 1000, description)
        return now


def server_timing(timings: dict[str, tuple[float, str]]) -> str:
    parts = []
    for name, (ms, description) in timings.items():
        part = f"{name};dur={ms:.0f}"
        if description:
            part += f';desc="{description}"'
        parts.append(part)
    return ", ".join(parts)


def _path(timeline: RouteTimeline) -> dict[str, list[Any]]:
    tolerance = 25.0
    simple = timeline.simplified(tolerance)
    while len(simple.points) > MAX_PATH_POINTS:
        tolerance *= 2
        simple = timeline.simplified(tolerance)
    return {
        "coordinates": [[round(lon, 5), round(lat, 5)] for lat, lon in simple.points],
        "cum_time_s": [round(t, 1) for t in simple.cum_time_s],
        "cum_mi": [round(meters_to_miles(d), 3) for d in simple.cum_dist_m],
    }


def _level_key(level: RiskLevel | None) -> str | None:
    return None if level is None else level.key


async def create_plan(
    request: PlanRequest, routing: RoutingProvider, weather: OpenMeteoProvider
) -> tuple[dict[str, Any], dict[str, tuple[float, str]]]:
    """The plan as JSON-ready data, and how long each stage took (ms, description)."""
    timer = Timer()
    departure = request.departure.timestamp()
    origin = (request.origin.lat, request.origin.lon)
    destination = (request.destination.lat, request.destination.lon)

    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
        started = perf_counter()
        search: RouteSearch = await fetch_routes(
            routing,
            client,
            origin,
            destination,
            departure=request.departure,
            gross_weight_kg=lb_to_kg(request.load_lb + TARE_WEIGHT_LB),
        )
        candidates = search.routes
        started = timer.lap("routing", started, f"{search.describe()} | {search.details()}")

        planned = [
            (
                route_id,
                candidate,
                place_checkpoints(candidate.timeline, request.interval_mi, departure),
            )
            for route_id, candidate in zip(ROUTE_IDS, candidates, strict=False)
        ]
        all_checkpoints = [cp for _, _, checkpoints in planned for cp in checkpoints]
        start, hours = weather_window(departure, max(cp.eta for cp in all_checkpoints))
        forecasts = await hourly_for_points(
            weather, client, [(cp.lat, cp.lon) for cp in all_checkpoints], start, hours
        )
        started = timer.lap("weather", started)

    routes_payload: dict[str, dict[str, Any]] = {}
    risks = []
    unknown_checkpoints = 0
    for route_id, candidate, checkpoints in planned:
        timeline = candidate.timeline
        total_mi = meters_to_miles(timeline.distance_m)
        miles = [cp.mile for cp in checkpoints]
        levels: list[RiskLevel | None] = []
        checkpoint_payload = []
        for cp, covered in zip(checkpoints, covered_miles(miles, total_mi), strict=True):
            series = forecasts.get(snap((cp.lat, cp.lon)))
            sample = sample_at(series, cp.eta) if series is not None else None
            entry: dict[str, Any] = {
                "index": cp.index,
                "mile": round(cp.mile, 2),
                "lat": round(cp.lat, 5),
                "lon": round(cp.lon, 5),
                "eta": round(cp.eta),
                "covered_mi": round(covered, 2),
            }
            if sample is None:
                unknown_checkpoints += 1
                levels.append(None)
                entry.update(level=None, reason="Weather unavailable for this time and place")
                entry.update(wind_mph=None, gust_mph=None, rain_in_hr=None, snow_in_hr=None)
                entry.update(wind_level=None, rain_level=None, snow_level=None)
                entry["load_rule_applied"] = False
            else:
                assessment = assess(sample, request.load_lb)
                levels.append(assessment.level)
                entry.update(
                    level=assessment.level.key,
                    reason=assessment.reason,
                    wind_mph=sample.wind_mph,
                    gust_mph=sample.gust_mph,
                    rain_in_hr=sample.rain_in_hr,
                    snow_in_hr=sample.snow_in_hr,
                    # Each condition's own level (wind after the load rules), for the map popup.
                    wind_level=assessment.wind_level.key,
                    rain_level=assessment.rain_level.key,
                    snow_level=assessment.snow_level.key,
                    load_rule_applied=assessment.load_rule_applied,
                )
            checkpoint_payload.append(entry)

        risk = summarize_route(route_id, total_mi, timeline.duration_s, miles, levels)
        risks.append(risk)
        routes_payload[route_id] = {
            "id": route_id,
            "road_names": list(candidate.road_names),
            "distance_mi": round(total_mi, 2),
            "duration_s": round(timeline.duration_s),
            "arrival": round(departure + timeline.duration_s),
            "miles_by_level": {
                **{level.key: round(m, 2) for level, m in risk.miles_by_level.items()},
                "unknown": round(risk.unknown_miles, 2),
            },
            "avg_risk": None if risk.avg_risk is None else round(risk.avg_risk, 3),
            "worst_level": _level_key(risk.worst_level),
            "checkpoints": checkpoint_payload,
            "path": _path(timeline),
        }

    ranking = rank_routes(risks)
    ranked: RankedRoute
    for ranked in ranking.routes:
        routes_payload[ranked.risk.route_id].update(
            rank=ranked.rank, recommended=ranked.recommended, reason=ranked.reason
        )
    timer.lap("scoring", started)

    warnings = []
    if len(candidates) < 3:
        warnings.append(
            f"Only {len(candidates)} distinct truck route{'s' if len(candidates) != 1 else ''} "
            "found between these places within twice the fastest travel time."
        )
    fastest_s = min(candidate.timeline.duration_s for _, candidate, _ in planned)
    for route_id, candidate, _ in planned:
        ratio = candidate.timeline.duration_s / fastest_s
        if ratio > MAX_DURATION_RATIO:
            warnings.append(
                f"Route {route_id} takes {ratio:.1f}x as long as the fastest route; it is shown "
                "because no closer third route exists."
            )
    if unknown_checkpoints:
        warnings.append(
            f"Weather was unavailable for {unknown_checkpoints} checkpoint"
            f"{'s' if unknown_checkpoints != 1 else ''}; they are shown as Unknown."
        )

    all_coordinates = [c for r in routes_payload.values() for c in r["path"]["coordinates"]]
    result = {
        "request": {
            "origin": asdict(request.origin),
            "destination": asdict(request.destination),
            "departure_local": request.departure.astimezone(ZoneInfo(request.timezone))
            .replace(tzinfo=None)
            .isoformat(timespec="minutes"),
            "timezone": request.timezone,
            "load_lb": request.load_lb,
            "interval_mi": request.interval_mi,
        },
        "departure": round(departure),
        "recommended_route_id": ranking.routes[0].risk.route_id,
        "no_safe_route": ranking.no_safe_route,
        "warnings": warnings,
        "bounds": {
            "west": min(c[0] for c in all_coordinates),
            "south": min(c[1] for c in all_coordinates),
            "east": max(c[0] for c in all_coordinates),
            "north": max(c[1] for c in all_coordinates),
        },
        "routes": [routes_payload[route_id] for route_id, _, _ in planned],
    }
    return result, timer.timings


async def build_heatmap(
    result: dict[str, Any], load_lb: float, weather: OpenMeteoProvider
) -> dict[str, Any]:
    """Hourly risk and conditions across the trip corridor, hours 0-48 after departure."""
    routes = [[(lat, lon) for lon, lat in r["path"]["coordinates"]] for r in result["routes"]]
    grid = corridor_grid(routes)
    start = floor_hour(result["departure"])
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
        forecasts = await hourly_for_points(weather, client, grid.cells, start, FRAME_COUNT + 1)
    series = [forecasts.get(snap(cell)) for cell in grid.cells]
    return {
        "bounds": {
            "west": grid.west,
            "south": grid.south,
            "east": grid.east,
            "north": grid.north,
        },
        "width": grid.width,
        "height": grid.height,
        "indices": list(grid.indices),
        "cell_km": round(grid.cell_km, 1),
        "departure": result["departure"],
        **build_frames(series, start, load_lb),
    }
