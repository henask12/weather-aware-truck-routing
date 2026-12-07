"""Weather risk classification: the thresholds and load rules from the assessment brief.

Band edges
    Each band includes its lower edge and excludes its upper edge, so a value that sits on
    a shared edge (0.25 in/hr of rain is in both "0.10-0.25" and "0.25-0.50") goes to the
    higher band. The top band follows the brief literally: wind >= 55 mph, rain > 1.00 in/hr,
    snow > 3.0 in/hr. So exactly 1.00 in/hr of rain is Severe, not No Travel.

Load rules
    They only ever raise the wind level, and "above" is strict: exactly 30,000 lb does not
    trigger the No Travel rule.

Combining
    A checkpoint's level is the worst of its wind level (after load rules), rain level and
    snow level.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, fields
from enum import IntEnum
from itertools import pairwise
from typing import Any

# Tolerance for floating-point noise, e.g. 0.07 + 0.03 == 0.09999999999999999.
EPS = 1e-9


class RiskLevel(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return _LABELS[self]

    @property
    def key(self) -> str:
        """Stable machine-readable name for the API: "low", "no_travel", ..."""
        return self.name.lower()


_LABELS = {
    RiskLevel.LOW: "Low",
    RiskLevel.MODERATE: "Moderate",
    RiskLevel.HIGH: "High",
    RiskLevel.SEVERE: "Severe",
    RiskLevel.NO_TRAVEL: "No Travel",
}

RANKING_KEYS = ("no_travel_miles", "severe_miles", "high_miles", "avg_risk", "duration")


@dataclass(frozen=True)
class RiskRules:
    """Every number the risk model and the ranking use. The defaults are the brief's.

    Each threshold tuple holds the lower edges of Moderate, High, Severe and No Travel. Edge
    semantics are fixed (module docstring): wind No Travel is inclusive (>= 55 mph), rain and
    snow No Travel are exclusive (> 1.00 in/hr, > 3.0 in/hr). Override any of these with the
    RISK_RULES setting (JSON); `from_mapping` validates what it is given.
    """

    wind_mph: tuple[float, float, float, float] = (25.0, 35.0, 45.0, 55.0)
    rain_in_hr: tuple[float, float, float, float] = (0.10, 0.25, 0.50, 1.00)
    snow_in_hr: tuple[float, float, float, float] = (0.5, 1.0, 2.0, 3.0)
    # Wind in the Severe band with a load above this becomes No Travel...
    load_no_travel_lb: float = 30_000
    # ...and wind in the High band with a load above this becomes Severe.
    load_severe_lb: float = 40_000
    # Routes are compared on these, in order; the first difference decides.
    ranking: tuple[str, ...] = RANKING_KEYS

    def __post_init__(self) -> None:
        for name in ("wind_mph", "rain_in_hr", "snow_in_hr"):
            edges = getattr(self, name)
            if len(edges) != 4 or any(e <= 0 for e in edges):
                raise ValueError(f"{name}: give 4 positive thresholds (Moderate..No Travel)")
            if any(b <= a for a, b in pairwise(edges)):
                raise ValueError(f"{name}: thresholds must increase, got {list(edges)}")
        if self.load_no_travel_lb <= 0 or self.load_severe_lb <= 0:
            raise ValueError("load limits must be positive")
        if sorted(self.ranking) != sorted(RANKING_KEYS):
            raise ValueError(f"ranking must list each of {list(RANKING_KEYS)} once")

    @classmethod
    def from_mapping(cls, values: Mapping[str, Any] | None) -> RiskRules:
        """Rules from a (partial) mapping, e.g. parsed JSON; missing keys keep the defaults."""
        values = dict(values or {})
        unknown = set(values) - {f.name for f in fields(cls)}
        if unknown:
            raise ValueError(f"unknown risk rule settings: {sorted(unknown)}")
        for name in ("wind_mph", "rain_in_hr", "snow_in_hr", "ranking"):
            if name in values:
                values[name] = tuple(values[name])
        return cls(**values)

    def as_dict(self) -> dict[str, Any]:
        """JSON-ready: tuples become lists."""
        out: dict[str, Any] = {}
        for f in fields(self):
            value = getattr(self, f.name)
            out[f.name] = list(value) if isinstance(value, tuple) else value
        return out


DEFAULT_RULES = RiskRules()


@dataclass(frozen=True)
class WeatherSample:
    """Conditions at one place and time, already in the brief's units."""

    wind_mph: float  # sustained 10 m wind; drives classification
    rain_in_hr: float  # liquid: rain + showers
    snow_in_hr: float  # snowfall depth
    gust_mph: float | None = None  # shown to the user, not classified


@dataclass(frozen=True)
class RiskAssessment:
    level: RiskLevel
    wind_level: RiskLevel  # after load rules
    rain_level: RiskLevel
    snow_level: RiskLevel
    load_rule_applied: bool
    reason: str


def _band(value: float, edges: tuple[float, ...]) -> RiskLevel:
    """Low, Moderate, High or Severe from the first three (inclusive) lower edges."""
    level = RiskLevel.LOW
    for rank, edge in enumerate(edges[:3], start=1):
        if value >= edge - EPS:
            level = RiskLevel(rank)
    return level


def classify_wind(mph: float, rules: RiskRules = DEFAULT_RULES) -> RiskLevel:
    if mph >= rules.wind_mph[3] - EPS:
        return RiskLevel.NO_TRAVEL
    return _band(mph, rules.wind_mph)


def classify_rain(in_hr: float, rules: RiskRules = DEFAULT_RULES) -> RiskLevel:
    if in_hr > rules.rain_in_hr[3] + EPS:
        return RiskLevel.NO_TRAVEL
    return _band(in_hr, rules.rain_in_hr)


def classify_snow(in_hr: float, rules: RiskRules = DEFAULT_RULES) -> RiskLevel:
    if in_hr > rules.snow_in_hr[3] + EPS:
        return RiskLevel.NO_TRAVEL
    return _band(in_hr, rules.snow_in_hr)


def apply_load_rules(
    wind_level: RiskLevel, load_lb: float, rules: RiskRules = DEFAULT_RULES
) -> RiskLevel:
    """Raise the wind level for heavy loads. Never lowers it."""
    if wind_level == RiskLevel.SEVERE and load_lb > rules.load_no_travel_lb:
        return RiskLevel.NO_TRAVEL
    if wind_level == RiskLevel.HIGH and load_lb > rules.load_severe_lb:
        return RiskLevel.SEVERE
    return wind_level


def assess(
    sample: WeatherSample, load_lb: float, rules: RiskRules = DEFAULT_RULES
) -> RiskAssessment:
    base_wind = classify_wind(sample.wind_mph, rules)
    wind = apply_load_rules(base_wind, load_lb, rules)
    rain = classify_rain(sample.rain_in_hr, rules)
    snow = classify_snow(sample.snow_in_hr, rules)
    level = max(wind, rain, snow)
    load_rule_applied = wind != base_wind
    return RiskAssessment(
        level=level,
        wind_level=wind,
        rain_level=rain,
        snow_level=snow,
        load_rule_applied=load_rule_applied,
        reason=_reason(sample, load_lb, level, wind, rain, snow, load_rule_applied),
    )


def _num(value: float, decimals: int) -> str:
    """Trim trailing zeros: 0.250 -> "0.25", 38.0 -> "38"."""
    text = f"{value:.{decimals}f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


def _reason(
    sample: WeatherSample,
    load_lb: float,
    level: RiskLevel,
    wind: RiskLevel,
    rain: RiskLevel,
    snow: RiskLevel,
    load_rule_applied: bool,
) -> str:
    if level == RiskLevel.LOW:
        return "All conditions below Moderate thresholds"
    parts: list[str] = []
    if wind == level:
        if load_rule_applied:
            parts.append(
                f"Wind {_num(sample.wind_mph, 1)} mph + {load_lb:,.0f} lb "
                f"→ {level.label} (load rule)"
            )
        else:
            parts.append(f"Wind {_num(sample.wind_mph, 1)} mph → {level.label}")
    if rain == level:
        parts.append(f"Rain {_num(sample.rain_in_hr, 3)} in/hr → {level.label}")
    if snow == level:
        parts.append(f"Snow {_num(sample.snow_in_hr, 3)} in/hr → {level.label}")
    return "; ".join(parts)
