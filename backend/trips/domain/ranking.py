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

from .risk import RANKING_KEYS, RiskLevel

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


CRITERIA: dict[str, _Criterion] = {
    "no_travel_miles": _Criterion(
        "No Travel miles", lambda r: round(r.no_travel_miles, MILES_PRECISION), "miles"
    ),
    "severe_miles": _Criterion(
        "Severe miles", lambda r: round(r.severe_miles, MILES_PRECISION), "miles"
    ),
    "high_miles": _Criterion("High miles", lambda r: round(r.high_miles, MILES_PRECISION), "miles"),
    "avg_risk": _Criterion("average risk", _avg, "avg"),
    "duration": _Criterion("travel time", lambda r: round(r.duration_s), "time"),
}


def sort_key(route: RouteRisk, order: Sequence[str] = RANKING_KEYS) -> tuple[float, ...]:
    return tuple(CRITERIA[key].value(route) for key in order)


def rank_routes(routes: Sequence[RouteRisk], order: Sequence[str] = RANKING_KEYS) -> Ranking:
    """Best route first, comparing `order` criteria in turn (RiskRules.ranking). Ties keep
    the provider's order (Python's sort is stable)."""
    if not routes:
        raise ValueError("no routes to rank")
    ordered = sorted(routes, key=lambda route: sort_key(route, order))
    winner = ordered[0]
    ranked = [RankedRoute(winner, 1, True, _winner_reason(winner, ordered[1:], order))]
    for position, route in enumerate(ordered[1:], start=2):
        above = ordered[position - 2]
        ranked.append(RankedRoute(route, position, False, _runner_up_reason(route, above, order)))
    return Ranking(routes=ranked, no_safe_route=winner.no_travel_miles > 0)


def _deciding(better: RouteRisk, worse: RouteRisk, order: Sequence[str]) -> _Criterion | None:
    for key in order:
        criterion = CRITERIA[key]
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


def _time_clause(route: RouteRisk, other: RouteRisk, *, contrast: bool) -> str:
    """How `route`'s time compares with `other`'s, e.g. " and 3 h 36 min faster"."""
    delta = route.duration_s - other.duration_s
    if abs(delta) < 60:
        return ""
    if delta < 0:
        return f" and {_fmt_minutes(delta)} faster"
    joiner = ", though" if contrast else " and"
    return f"{joiner} {_fmt_minutes(delta)} slower"


def _winner_reason(winner: RouteRisk, others: Sequence[RouteRisk], order: Sequence[str]) -> str:
    """One sentence per other route, naming the criterion that put the winner ahead of it."""
    if not others:
        return "Only route available."
    sentences = []
    for other in others:
        criterion = _deciding(winner, other, order)
        name = f"Route {other.route_id}"
        time = _time_clause(winner, other, contrast=True)
        if criterion is None:
            sentences.append(f"Ties {name} on every criterion.")
        elif criterion.kind == "miles":
            sentences.append(
                f"Fewer {criterion.name} than {name} ({_fmt_miles(criterion.value(winner))} vs "
                f"{_fmt_miles(criterion.value(other))}){time}."
            )
        elif criterion.kind == "avg":
            sentences.append(
                f"Lower average risk than {name} ({_avg(winner):.2f} vs {_avg(other):.2f}){time}."
            )
        elif _risk_ties_before_time(order):
            sentences.append(f"Same risk as {name}{time}.")
        else:
            sentences.append(
                f"{_fmt_minutes(other.duration_s - winner.duration_s)} faster than {name}."
            )
    return " ".join(sentences)


def _runner_up_reason(route: RouteRisk, above: RouteRisk, order: Sequence[str]) -> str:
    """Why `route` ranks below the route just above it."""
    criterion = _deciding(above, route, order)
    name = f"Route {above.route_id}"
    if criterion is None:
        return f"Ties {name} on every criterion."
    if criterion.kind == "miles":
        return (
            f"More {criterion.name} than {name} "
            f"({_fmt_miles(criterion.value(route))} vs {_fmt_miles(criterion.value(above))})."
        )
    if criterion.kind == "avg":
        return f"Higher average risk than {name} ({_avg(route):.2f} vs {_avg(above):.2f})."
    if _risk_ties_before_time(order):
        return f"Same risk as {name}{_time_clause(route, above, contrast=False)}."
    return f"{_fmt_minutes(route.duration_s - above.duration_s)} slower than {name}."


def _risk_ties_before_time(order: Sequence[str]) -> bool:
    """True when travel time is compared after every risk criterion, so a time decision
    means the risk tied."""
    return order.index("duration") == len(order) - 1
