import pytest

from trips.domain.ranking import covered_miles, rank_routes, summarize_route
from trips.domain.risk import RiskLevel

L, M, H, S, N = (
    RiskLevel.LOW,
    RiskLevel.MODERATE,
    RiskLevel.HIGH,
    RiskLevel.SEVERE,
    RiskLevel.NO_TRAVEL,
)


def route(route_id, levels, *, distance=100.0, hours=2.0, miles=None):
    """A route whose checkpoints are evenly spaced unless `miles` is given."""
    if miles is None:
        step = distance / (len(levels) - 1)
        miles = [i * step for i in range(len(levels))]
    return summarize_route(route_id, distance, hours * 3600, miles, levels)


def test_covered_miles_add_up_to_the_route():
    parts = covered_miles([0, 25, 50, 75, 100, 103.6], 103.6)
    assert parts == pytest.approx([12.5, 25, 25, 25, 14.3, 1.8])
    assert sum(parts) == pytest.approx(103.6)


def test_single_checkpoint_covers_everything():
    assert covered_miles([0], 42.0) == [42.0]


def test_summary_totals_and_average():
    r = route("A", [L, H, S, L, L])  # checkpoints at 0, 25, 50, 75, 100
    assert r.miles_by_level[H] == pytest.approx(25)
    assert r.miles_by_level[S] == pytest.approx(25)
    assert r.miles_by_level[L] == pytest.approx(50)
    assert r.avg_risk == pytest.approx((2 * 25 + 3 * 25) / 100)
    assert r.worst_level == S
    assert r.unknown_miles == 0


def test_unknown_weather_is_kept_out_of_the_average():
    r = route("A", [None, S, L, L, L])  # first checkpoint covers 12.5 mi
    assert r.unknown_miles == pytest.approx(12.5)
    assert r.avg_risk == pytest.approx(3 * 25 / 87.5)


def test_fewer_severe_miles_wins_even_if_slower():
    a = route("A", [L, S, S, L, L], hours=2)
    b = route("B", [L, H, H, H, L], hours=5)
    ranking = rank_routes([a, b])
    assert [r.risk.route_id for r in ranking.routes] == ["B", "A"]
    assert ranking.routes[0].recommended
    assert ranking.routes[0].reason == (
        "Fewer Severe miles than Route A (0 vs 50), though 3 h 0 min slower."
    )
    assert ranking.routes[1].reason == "More Severe miles than Route B (50 vs 0)."


def test_high_miles_decide_when_severe_ties():
    a = route("A", [L, H, H, L, L])
    b = route("B", [L, H, L, L, L], hours=3)
    assert rank_routes([a, b]).routes[0].risk.route_id == "B"


def test_average_risk_decides_when_severe_and_high_tie():
    a = route("A", [M, M, M, M, M])
    b = route("B", [L, M, L, L, L], hours=3)
    ranking = rank_routes([a, b])
    assert ranking.routes[0].risk.route_id == "B"
    assert "average risk" in ranking.routes[0].reason


def test_travel_time_decides_last():
    a = route("A", [L, L, L], hours=3)
    b = route("B", [L, L, L], hours=2)
    ranking = rank_routes([a, b])
    assert ranking.routes[0].risk.route_id == "B"
    assert ranking.routes[0].reason == "Same risk as Route A and 1 h 0 min faster."
    assert ranking.routes[1].reason == "Same risk as Route B and 1 h 0 min slower."


def test_no_travel_outranks_severe():
    a = route("A", [L, N, L, L, L])  # 25 No Travel miles, 0 Severe
    b = route("B", [L, S, S, S, L], hours=9)  # 75 Severe miles
    ranking = rank_routes([a, b])
    assert ranking.routes[0].risk.route_id == "B"
    assert not ranking.no_safe_route


def test_no_safe_route_flag():
    a = route("A", [L, N, L, L, L])
    b = route("B", [N, N, L, L, L])
    ranking = rank_routes([a, b])
    assert ranking.routes[0].risk.route_id == "A"
    assert ranking.no_safe_route


def test_float_noise_does_not_flip_the_order():
    # Same Severe miles up to floating-point noise; B is faster, so B must win.
    a = route("A", [L, S, L], miles=[0, 50, 100], hours=3)
    b = route(
        "B", [L, S, L], miles=[0, 50.000000001, 100.000000001], hours=2, distance=100.000000001
    )
    assert rank_routes([a, b]).routes[0].risk.route_id == "B"


def test_exact_ties_keep_provider_order():
    a = route("A", [L, L, L])
    b = route("B", [L, L, L])
    ranking = rank_routes([a, b])
    assert [r.risk.route_id for r in ranking.routes] == ["A", "B"]
    assert ranking.routes[1].reason == "Ties Route A on every criterion."


def test_three_routes_get_ranks_1_to_3():
    routes = [
        route("A", [L, S, L, L, L]),
        route("B", [L, H, L, L, L]),
        route("C", [L, L, L, L, L], hours=4),
    ]
    ranking = rank_routes(routes)
    assert [(r.risk.route_id, r.rank) for r in ranking.routes] == [("C", 1), ("B", 2), ("A", 3)]
    assert [r.recommended for r in ranking.routes] == [True, False, False]
    assert ranking.routes[0].reason.count("Route") == 2  # explains against both others


def test_single_route():
    ranking = rank_routes([route("A", [L, L])])
    assert ranking.routes[0].reason == "Only route available."


def test_a_different_ranking_order_changes_the_pick():
    fast_but_high = route("A", [L, H, H, L, L])
    slow_and_calm = route("B", [L, L, L, L, L], hours=3)
    assert rank_routes([fast_but_high, slow_and_calm]).routes[0].risk.route_id == "B"
    time_first = ("duration", "no_travel_miles", "severe_miles", "high_miles", "avg_risk")
    ranking = rank_routes([fast_but_high, slow_and_calm], time_first)
    assert ranking.routes[0].risk.route_id == "A"
    assert ranking.routes[0].reason == "1 h 0 min faster than Route B."
    assert ranking.routes[1].reason == "1 h 0 min slower than Route A."
