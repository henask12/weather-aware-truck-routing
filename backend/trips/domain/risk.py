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

from dataclasses import dataclass
from enum import IntEnum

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

# Inclusive lower edges of Moderate, High and Severe.
WIND_EDGES_MPH = (25.0, 35.0, 45.0)
RAIN_EDGES_IN_HR = (0.10, 0.25, 0.50)
SNOW_EDGES_IN_HR = (0.5, 1.0, 2.0)

# No Travel edges. Wind uses >=, rain and snow use > (as written in the brief).
WIND_NO_TRAVEL_MPH = 55.0
RAIN_NO_TRAVEL_IN_HR = 1.00
SNOW_NO_TRAVEL_IN_HR = 3.0

# Load rules: wind in the Severe band with a load above this becomes No Travel...
LOAD_NO_TRAVEL_LB = 30_000
# ...and wind in the High band with a load above this becomes Severe.
LOAD_SEVERE_LB = 40_000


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


def _band(value: float, edges: tuple[float, float, float]) -> RiskLevel:
    level = RiskLevel.LOW
    for rank, edge in enumerate(edges, start=1):
        if value >= edge - EPS:
            level = RiskLevel(rank)
    return level


def classify_wind(mph: float) -> RiskLevel:
    if mph >= WIND_NO_TRAVEL_MPH - EPS:
        return RiskLevel.NO_TRAVEL
    return _band(mph, WIND_EDGES_MPH)


def classify_rain(in_hr: float) -> RiskLevel:
    if in_hr > RAIN_NO_TRAVEL_IN_HR + EPS:
        return RiskLevel.NO_TRAVEL
    return _band(in_hr, RAIN_EDGES_IN_HR)


def classify_snow(in_hr: float) -> RiskLevel:
    if in_hr > SNOW_NO_TRAVEL_IN_HR + EPS:
        return RiskLevel.NO_TRAVEL
    return _band(in_hr, SNOW_EDGES_IN_HR)


def apply_load_rules(wind_level: RiskLevel, load_lb: float) -> RiskLevel:
    """Raise the wind level for heavy loads. Never lowers it."""
    if wind_level == RiskLevel.SEVERE and load_lb > LOAD_NO_TRAVEL_LB:
        return RiskLevel.NO_TRAVEL
    if wind_level == RiskLevel.HIGH and load_lb > LOAD_SEVERE_LB:
        return RiskLevel.SEVERE
    return wind_level


def assess(sample: WeatherSample, load_lb: float) -> RiskAssessment:
    base_wind = classify_wind(sample.wind_mph)
    wind = apply_load_rules(base_wind, load_lb)
    rain = classify_rain(sample.rain_in_hr)
    snow = classify_snow(sample.snow_in_hr)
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
