import pytest

from trips.domain.risk import (
    DEFAULT_RULES,
    RiskLevel,
    RiskRules,
    WeatherSample,
    apply_load_rules,
    assess,
    classify_rain,
    classify_snow,
    classify_wind,
)

L, M, H, S, N = (
    RiskLevel.LOW,
    RiskLevel.MODERATE,
    RiskLevel.HIGH,
    RiskLevel.SEVERE,
    RiskLevel.NO_TRAVEL,
)


@pytest.mark.parametrize(
    ("mph", "expected"),
    [
        (0, L),
        (24.99, L),
        (25, M),
        (34.99, M),
        (35, H),
        (44.99, H),
        (45, S),
        (54.99, S),
        (55, N),
        (80, N),
    ],
)
def test_wind_bands(mph, expected):
    assert classify_wind(mph) == expected


@pytest.mark.parametrize(
    ("in_hr", "expected"),
    [
        (0, L),
        (0.099, L),
        (0.10, M),
        (0.249, M),
        (0.25, H),  # shared edge goes to the higher band
        (0.499, H),
        (0.50, S),
        (1.00, S),  # brief: No Travel is "> 1.00", so exactly 1.00 is Severe
        (1.001, N),
        (1.01, N),
    ],
)
def test_rain_bands(in_hr, expected):
    assert classify_rain(in_hr) == expected


@pytest.mark.parametrize(
    ("in_hr", "expected"),
    [
        (0, L),
        (0.49, L),
        (0.5, M),
        (0.99, M),
        (1.0, H),
        (1.99, H),
        (2.0, S),
        (3.0, S),  # brief: No Travel is "> 3.0"
        (3.01, N),
    ],
)
def test_snow_bands(in_hr, expected):
    assert classify_snow(in_hr) == expected


def test_float_noise_does_not_drop_a_band():
    # 0.07 + 0.03 == 0.09999999999999999 in binary floating point.
    assert classify_rain(0.07 + 0.03) == M


@pytest.mark.parametrize(
    ("wind_level", "load_lb", "expected"),
    [
        (S, 30_000, S),  # "above 30,000" is strict
        (S, 30_001, N),
        (S, 45_000, N),
        (H, 40_000, H),  # "above 40,000" is strict
        (H, 40_001, S),
        (M, 80_000, M),  # no rule for Moderate wind
        (L, 80_000, L),
        (N, 0, N),  # >= 55 mph is No Travel for any load
    ],
)
def test_load_rules(wind_level, load_lb, expected):
    assert apply_load_rules(wind_level, load_lb) == expected


@pytest.mark.parametrize("level", list(RiskLevel))
@pytest.mark.parametrize("load_lb", [0, 30_001, 40_001, 80_000])
def test_load_rules_never_lower_a_level(level, load_lb):
    assert apply_load_rules(level, load_lb) >= level


def test_load_rule_through_assess_at_the_band_edges():
    at_45 = WeatherSample(wind_mph=45, rain_in_hr=0, snow_in_hr=0)
    assert assess(at_45, 30_000).level == S
    assert assess(at_45, 30_001).level == N
    at_35 = WeatherSample(wind_mph=35, rain_in_hr=0, snow_in_hr=0)
    assert assess(at_35, 40_000).level == H
    assert assess(at_35, 40_001).level == S


def test_checkpoint_takes_the_worst_condition():
    sample = WeatherSample(wind_mph=30, rain_in_hr=0.3, snow_in_hr=2.5)  # M, H, S
    result = assess(sample, 20_000)
    assert (result.wind_level, result.rain_level, result.snow_level) == (M, H, S)
    assert result.level == S


def test_reason_names_the_load_rule():
    result = assess(WeatherSample(wind_mph=38, rain_in_hr=0, snow_in_hr=0), 42_000)
    assert result.level == S
    assert result.load_rule_applied
    assert result.reason == "Wind 38 mph + 42,000 lb → Severe (load rule)"


def test_reason_lists_every_factor_at_the_top_level():
    result = assess(WeatherSample(wind_mph=40, rain_in_hr=0.3, snow_in_hr=0), 10_000)
    assert result.reason == "Wind 40 mph → High; Rain 0.3 in/hr → High"


def test_reason_for_calm_weather():
    result = assess(WeatherSample(wind_mph=5, rain_in_hr=0, snow_in_hr=0), 10_000)
    assert result.level == L
    assert result.reason == "All conditions below Moderate thresholds"


def test_gusts_are_shown_but_not_classified():
    result = assess(WeatherSample(wind_mph=10, rain_in_hr=0, snow_in_hr=0, gust_mph=60), 50_000)
    assert result.level == L


# --- configurable rules -----------------------------------------------------------------------


def test_default_rules_are_the_briefs():
    assert DEFAULT_RULES.wind_mph == (25, 35, 45, 55)
    assert DEFAULT_RULES.rain_in_hr == (0.10, 0.25, 0.50, 1.00)
    assert DEFAULT_RULES.snow_in_hr == (0.5, 1.0, 2.0, 3.0)
    assert (DEFAULT_RULES.load_no_travel_lb, DEFAULT_RULES.load_severe_lb) == (30_000, 40_000)


def test_custom_rules_change_the_classification_and_keep_the_edge_semantics():
    rules = RiskRules.from_mapping(
        {"wind_mph": [20, 30, 40, 50], "rain_in_hr": [0.1, 0.2, 0.3, 0.4]}
    )
    assert classify_wind(50, rules) == RiskLevel.NO_TRAVEL  # wind No Travel stays inclusive
    assert classify_wind(49.9, rules) == RiskLevel.SEVERE
    assert classify_rain(0.4, rules) == RiskLevel.SEVERE  # rain No Travel stays exclusive
    assert classify_rain(0.41, rules) == RiskLevel.NO_TRAVEL
    assert classify_wind(50) == RiskLevel.SEVERE  # the defaults are untouched


def test_custom_load_limits():
    rules = RiskRules.from_mapping({"load_severe_lb": 20_000})
    assert apply_load_rules(RiskLevel.HIGH, 25_000, rules) == RiskLevel.SEVERE
    assert apply_load_rules(RiskLevel.HIGH, 25_000) == RiskLevel.HIGH


@pytest.mark.parametrize(
    "bad",
    [
        {"wind_mph": [25, 35, 30, 55]},  # not increasing
        {"snow_in_hr": [0.5, 1, 2]},  # three edges
        {"rain_in_hr": [0, 0.25, 0.5, 1]},  # not positive
        {"load_severe_lb": -1},
        {"ranking": ["duration", "avg_risk"]},  # not every criterion
        {"wind": [25, 35, 45, 55]},  # unknown key
    ],
)
def test_invalid_rules_are_rejected(bad):
    with pytest.raises(ValueError):
        RiskRules.from_mapping(bad)


def test_rules_round_trip_through_json_shape():
    assert RiskRules.from_mapping(DEFAULT_RULES.as_dict()) == DEFAULT_RULES
