"""Departure options: how the same routes score if the truck leaves later.

For each hour after the requested departure (up to `hours`), every checkpoint's arrival time
moves by that much; the weather it meets is re-read from the forecasts the plan already has,
re-scored with the same rules, and the routes re-ranked the same way. Drive times are kept as
planned. The result answers "is there a better time to leave?" with no extra provider calls.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from .ranking import rank_routes, summarize_route
from .risk import DEFAULT_RULES, RiskLevel, RiskRules, assess
from .weather_time import HourlySeries, sample_at

HOUR = 3600
OPTION_HOURS = 24


@dataclass(frozen=True)
class RouteSchedule:
    """One route as planned: its checkpoints' miles, arrival times and forecast series."""

    route_id: str
    distance_mi: float
    duration_s: float
    miles: Sequence[float]
    etas: Sequence[float]
    series: Sequence[HourlySeries | None]


def _levels(
    route: RouteSchedule, shift_s: float, load_lb: float, rules: RiskRules
) -> list[RiskLevel | None]:
    levels: list[RiskLevel | None] = []
    for eta, series in zip(route.etas, route.series, strict=True):
        sample = sample_at(series, eta + shift_s) if series is not None else None
        levels.append(None if sample is None else assess(sample, load_lb, rules).level)
    return levels


def departure_options(
    routes: Sequence[RouteSchedule],
    departure: float,
    load_lb: float,
    rules: RiskRules = DEFAULT_RULES,
    hours: int = OPTION_HOURS,
    latest: float | None = None,
) -> list[dict[str, Any]]:
    """The best route for each whole-hour departure from now to `hours` later (none after
    `latest`, the last departure the API accepts), with its risk and arrival."""
    options = []
    for offset in range(hours + 1):
        leave = departure + offset * HOUR
        if latest is not None and leave > latest:
            break
        risks = [
            summarize_route(
                r.route_id,
                r.distance_mi,
                r.duration_s,
                r.miles,
                _levels(r, offset * HOUR, load_lb, rules),
            )
            for r in routes
        ]
        ranking = rank_routes(risks, rules.ranking)
        best = ranking.routes[0].risk
        options.append(
            {
                "offset_h": offset,
                "departure": round(leave),
                "route_id": best.route_id,
                "arrival": round(leave + best.duration_s),
                "worst_level": None if best.worst_level is None else best.worst_level.key,
                "miles": {
                    level.key: round(best.miles_by_level[level], 1)
                    for level in (
                        RiskLevel.MODERATE,
                        RiskLevel.HIGH,
                        RiskLevel.SEVERE,
                        RiskLevel.NO_TRAVEL,
                    )
                },
                "unknown_mi": round(best.unknown_miles, 1),
            }
        )
    return options
