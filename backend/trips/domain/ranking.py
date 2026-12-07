"""Route risk totals, the recommendation rule, and its plain-English explanation.

Miles per checkpoint
    Each checkpoint covers half the distance to the checkpoint before it and half to the one
    after; the first covers from mile 0 and the last to the destination. The covered miles
    therefore add up exactly to the route length, whatever the interval.

Recommendation (brief: fewest Severe miles, fewest High miles, lowest average risk, shortest
time). No Travel miles are compared first: the brief starts at Severe, but No Travel is
strictly worse. Miles are rounded to 0.1 and average risk to 0.01 before comparing, so
floating-point noise never decides the order.
"""

from __future__ import annotations

import itertools
import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from .risk import RiskLevel

MILES_PRECISION = 1
AVG_RISK_PRECISION = 2


@dataclass(frozen=True)
class RouteRisk:
    route_id: str
    distance_mi: float
    duration_s: float
    miles_by_level: dict[RiskLevel, float] = field(hash=False)
    unknown_miles: float
    avg_risk: float | None  # None when no checkpoint has weather
    worst_level: RiskLevel | None

    @property
    def no_travel_miles(self) -> float:
        return self.miles_by_level[RiskLevel.NO_TRAVEL]

    @property
    def severe_miles(self) -> float:
        return self.miles_by_level[RiskLevel.SEVERE]

    @property
    def high_miles(self) -> float:
        return self.miles_by_level[RiskLevel.HIGH]


@dataclass(frozen=True)
class RankedRoute:
    risk: RouteRisk
    rank: int  # 1 = recommended
    recommended: bool
    reason: str


@dataclass(frozen=True)
class Ranking:
    routes: list[RankedRoute]
    no_safe_route: bool  # even the recommended route has No Travel miles


def covered_miles(checkpoint_miles: Sequence[float], total_mi: float) -> list[float]:
    if not checkpoint_miles:
        raise ValueError("at least one checkpoint is required")
    bounds = [0.0]
    bounds += [(a + b) / 2 for a, b in itertools.pairwise(checkpoint_miles)]
    bounds.append(total_mi)
    return [end - start for start, end in itertools.pairwise(bounds)]


def summarize_route(
    route_id: str,
    distance_mi: float,
    duration_s: float,
    checkpoint_miles: Sequence[float],
    levels: Sequence[RiskLevel | None],
) -> RouteRisk:
    if len(checkpoint_miles) != len(levels):
        raise ValueError("one level per checkpoint")
    miles_by_level = dict.fromkeys(RiskLevel, 0.0)
    unknown = 0.0
    weighted = 0.0
    for miles, level in zip(covered_miles(checkpoint_miles, distance_mi), levels, strict=True):
        if level is None:
            unknown += miles
        else:
            miles_by_level[level] += miles
            weighted += int(level) * miles
    known = distance_mi - unknown
    known_levels = [level for level in levels if level is not None]
    return RouteRisk(
        route_id=route_id,
        distance_mi=distance_mi,
        duration_s=duration_s,
        miles_by_level=miles_by_level,
        unknown_miles=unknown,
        avg_risk=(weighted / known) if known > 0 else None,
        worst_level=max(known_levels) if known_levels else None,
    )


@dataclass(frozen=True)
class _Criterion:
    name: str
    value: Callable[[RouteRisk], float]
    kind: str  # "miles" | "avg" | "time"


def _avg(route: RouteRisk) -> float:
    return math.inf if route.avg_risk is None else round(route.avg_risk, AVG_RISK_PRECISION)


CRITERIA = (
    _Criterion("No Travel miles", lambda r: round(r.no_travel_miles, MILES_PRECISION), "miles"),
    _Criterion("Severe miles", lambda r: round(r.severe_miles, MILES_PRECISION), "miles"),
    _Criterion("High miles", lambda r: round(r.high_miles, MILES_PRECISION), "miles"),
    _Criterion("average risk", _avg, "avg"),
    _Criterion("travel time", lambda r: round(r.duration_s), "time"),
)


def sort_key(route: RouteRisk) -> tuple[float, ...]:
    return tuple(criterion.value(route) for criterion in CRITERIA)


def rank_routes(routes: Sequence[RouteRisk]) -> Ranking:
    """Best route first. Ties keep the provider's order (Python's sort is stable)."""
    if not routes:
        raise ValueError("no routes to rank")
    ordered = sorted(routes, key=sort_key)
    winner = ordered[0]
    ranked = [RankedRoute(winner, 1, True, _winner_reason(winner, ordered[1:]))]
    for position, route in enumerate(ordered[1:], start=2):
        above = ordered[position - 2]
        ranked.append(
            RankedRoute(route, position, False, _runner_up_reason(route, above, position))
        )
    return Ranking(routes=ranked, no_safe_route=winner.no_travel_miles > 0)


def _deciding(better: RouteRisk, worse: RouteRisk) -> _Criterion | None:
    for criterion in CRITERIA:
        if criterion.value(better) != criterion.value(worse):
            return criterion
    return None


def _fmt_miles(miles: float) -> str:
    rounded = round(miles, MILES_PRECISION)
    return f"{rounded:.0f}" if rounded >= 10 or rounded == int(rounded) else f"{rounded:.1f}"


def _fmt_minutes(seconds: float) -> str:
    minutes = round(abs(seconds) / 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours} h {minutes} min" if hours else f"{minutes} min"


def _time_note(route: RouteRisk, other: RouteRisk) -> str:
    delta = route.duration_s - other.duration_s
    if abs(delta) < 60:
        return "same time"
    return f"+{_fmt_minutes(delta)}" if delta > 0 else f"{_fmt_minutes(delta)} faster"


def _winner_reason(winner: RouteRisk, others: Sequence[RouteRisk]) -> str:
    if not others:
        return "Only route available."
    clauses = []
    for other in others:
        criterion = _deciding(winner, other)
        name = f"Route {other.route_id}"
        if criterion is None:
            clauses.append(f"ties {name} on every criterion")
        elif criterion.kind == "miles":
            clauses.append(
                f"{criterion.name} {_fmt_miles(criterion.value(winner))} vs "
                f"{_fmt_miles(criterion.value(other))} on {name} ({_time_note(winner, other)})"
            )
        elif criterion.kind == "avg":
            clauses.append(
                f"average risk {_avg(winner):.2f} vs {_avg(other):.2f} on {name} "
                f"({_time_note(winner, other)})"
            )
        else:
            clauses.append(
                f"same risk as {name}, {_fmt_minutes(other.duration_s - winner.duration_s)} faster"
            )
    return "Recommended: " + "; ".join(clauses) + "."


def _ordinal(n: int) -> str:
    return {1: "1st", 2: "2nd", 3: "3rd"}.get(n, f"{n}th")


def _runner_up_reason(route: RouteRisk, above: RouteRisk, position: int) -> str:
    criterion = _deciding(above, route)
    name = f"Route {above.route_id}"
    prefix = f"Ranked {_ordinal(position)}"
    if criterion is None:
        return f"{prefix}: ties {name} on every criterion."
    if criterion.kind == "miles":
        return (
            f"{prefix}: more {criterion.name} than {name} "
            f"({_fmt_miles(criterion.value(route))} vs {_fmt_miles(criterion.value(above))})."
        )
    if criterion.kind == "avg":
        return (
            f"{prefix}: higher average risk than {name} ({_avg(route):.2f} vs {_avg(above):.2f})."
        )
    return (
        f"{prefix}: same risk as {name} but "
        f"{_fmt_minutes(route.duration_s - above.duration_s)} slower."
    )
