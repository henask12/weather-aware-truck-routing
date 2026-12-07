"""The whole planning flow with fake providers: routes, ETAs, weather timing, load, ranking."""

import asyncio
import time
from datetime import datetime, timedelta, timezone

import pytest

from trips.domain.weather_time import HOUR
from trips.providers.base import NoRouteFound, Place
from trips.services.plans import PlanRequest, build_heatmap, create_plan

from .fakes import DESTINATION, DIRECT, NORTH, ORIGIN, SOUTH, FakeRouting, FakeWeather, path_route

DEPARTURE = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(
    days=1
)
DEP = int(DEPARTURE.timestamp())


def scenario(lat: float, lon: float, t: int) -> tuple[float, float, float]:
    """A storm sits on the direct route (lat 40) from hour 1 to hour 3 after departure.
    It's windy (38 mph) on the northern arc and moderately rainy on the southern arc."""
    hours_after = (t - DEP) / HOUR
    if 39.95 <= lat <= 40.05 and -104.5 <= lon <= -100.5 and 1 <= hours_after <= 3:
        return 5.0, 0.7, 0.0  # rain 0.7 in/hr: Severe
    if lat >= 40.6:
        return 38.0, 0.0, 0.0  # High wind; Severe above 40,000 lb
    if lat <= 39.6:
        return 5.0, 0.3, 0.0  # High rain, whatever the load
    return 5.0, 0.0, 0.0


def request(load_lb=20_000, interval=25):
    return PlanRequest(
        origin=Place(*ORIGIN, "Denver, CO"),
        destination=Place(*DESTINATION, "Goodland, KS"),
        departure=DEPARTURE,
        timezone="UTC",
        load_lb=load_lb,
        interval_mi=interval,
    )


def plan(load_lb=20_000, routing=None, interval=25):
    routing = routing or FakeRouting(alternatives=[DIRECT, NORTH, SOUTH])
    return asyncio.run(create_plan(request(load_lb, interval), routing, FakeWeather(scenario)))


def by_id(result):
    return {route["id"]: route for route in result["routes"]}


def test_three_routes_with_checkpoints_and_timings():
    result, timings = plan()
    assert [r["id"] for r in result["routes"]] == ["A", "B", "C"]
    assert set(timings) == {"routing", "weather", "scoring"}
    assert timings["routing"][1].split(" | ")[0] == "3 routes, 2 provider alternatives"
    direct = by_id(result)["A"]
    assert direct["checkpoints"][0]["mile"] == 0
    assert direct["checkpoints"][-1]["mile"] == pytest.approx(direct["distance_mi"])
    assert direct["checkpoints"][-1]["eta"] == pytest.approx(DEP + 4 * HOUR, abs=1)
    assert sum(cp["covered_mi"] for cp in direct["checkpoints"]) == pytest.approx(
        direct["distance_mi"], abs=0.05
    )
    assert len(direct["path"]["coordinates"]) == len(direct["path"]["cum_time_s"])


def test_weather_is_read_at_each_checkpoint_eta():
    result, _ = plan()
    checkpoints = by_id(result)["A"]["checkpoints"]
    first, last = checkpoints[0], checkpoints[-1]
    assert first["level"] == "low"  # mile 0 at departure: before the storm arrives
    assert last["level"] == "low"  # arrival after hour 4: the storm has passed
    stormy = [cp for cp in checkpoints if DEP + HOUR <= cp["eta"] <= DEP + 3 * HOUR]
    assert stormy and all(cp["level"] == "severe" for cp in stormy if cp["lon"] <= -100.5)
    assert "Rain 0.7 in/hr" in stormy[0]["reason"]
    assert stormy[0]["rain_level"] == "severe" and stormy[0]["wind_level"] == "low"


def test_light_load_prefers_the_windy_northern_route():
    result, _ = plan(load_lb=20_000)
    routes = by_id(result)
    assert routes["A"]["miles_by_level"]["severe"] > 0
    assert routes["B"]["miles_by_level"]["severe"] == 0
    assert routes["B"]["miles_by_level"]["high"] < routes["C"]["miles_by_level"]["high"]
    assert result["recommended_route_id"] == "B"
    assert routes["B"]["rank"] == 1 and routes["B"]["recommended"]


def test_heavy_load_turns_the_wind_severe_and_flips_the_recommendation():
    result, _ = plan(load_lb=45_000)
    routes = by_id(result)
    assert routes["B"]["miles_by_level"]["severe"] > 0
    raised = [cp for cp in routes["B"]["checkpoints"] if cp["load_rule_applied"]]
    assert raised and all(cp["wind_level"] == "severe" for cp in raised)
    assert result["recommended_route_id"] == "C"
    assert routes["C"]["recommended"] and routes["C"]["reason"].startswith("Fewer ")


def test_interval_changes_checkpoint_spacing():
    ten, _ = plan(interval=10)
    fifty, _ = plan(interval=50)
    assert len(by_id(ten)["A"]["checkpoints"]) > len(by_id(fifty)["A"]["checkpoints"])


def test_detours_fill_in_when_the_provider_alternatives_are_duplicates():
    nudged = path_route([(40.001, -105.0), (40.001, -100.0)], 4 * HOUR)  # duplicate of DIRECT
    routing = FakeRouting(alternatives=[DIRECT, nudged], detours=[[NORTH], [SOUTH]])
    result, timings = plan(routing=routing)
    assert len(result["routes"]) == 3
    assert result["warnings"] == []
    assert timings["routing"][1].split(" | ")[0] == "3 routes, 2 from corridors"
    details = timings["routing"][1].split(" | ")[1]
    assert "fastest" in details and "left" in details and "right" in details
    assert "alternatives 0.0s not needed" in details
    # One fastest-route request, two corridor requests and one alternatives request.
    assert len(routing.calls) == 4
    assert sum(1 for call in routing.calls if call.get("via")) == 2


def test_corridors_mean_no_wait_for_slow_provider_alternatives():
    routing = FakeRouting(
        alternatives=[DIRECT, NORTH, SOUTH], alternatives_delay_s=2.0, detours=[[NORTH], [SOUTH]]
    )
    started = time.perf_counter()
    result, timings = plan(routing=routing)
    assert time.perf_counter() - started < 1.0
    assert len(result["routes"]) == 3
    assert timings["routing"][1].split(" | ")[0] == "3 routes, 2 from corridors"


def test_provider_alternatives_past_the_deadline_are_dropped(settings):
    settings.ROUTE_ALTERNATIVES_WAIT_S = 0.05
    routing = FakeRouting(alternatives=[DIRECT, NORTH, SOUTH], alternatives_delay_s=2.0)
    started = time.perf_counter()
    result, timings = plan(routing=routing)
    assert time.perf_counter() - started < 1.0
    assert len(result["routes"]) == 1
    assert timings["routing"][1].split(" | ")[0] == "1 route, stopped waiting at the deadline"


def test_provider_alternatives_fill_in_when_corridors_are_too_slow_to_drive():
    crawl = path_route([ORIGIN, (41.0, -102.5), DESTINATION], 6.5 * HOUR)  # > 1.5 x 4 h
    routing = FakeRouting(alternatives=[DIRECT, NORTH, SOUTH], detours=[[crawl], [crawl]])
    result, timings = plan(routing=routing)
    assert len(result["routes"]) == 3
    assert timings["routing"][1].split(" | ")[0] == "3 routes, 2 provider alternatives"


def corridor_answers(
    north, south, *, north_wide=None, south_wide=None, north_near=None, south_near=None
):
    """A `detour_for` that answers by side (north/south of the lat-40 trip) and by how far out
    the stop points are: the first corridor sits ~32 mi out (0.46 deg), wider ~64, nearer ~16."""

    def answer(via):
        lat = via[0][0]
        offset = abs(lat - ORIGIN[0])
        if lat > ORIGIN[0]:
            routes = north_wide if offset > 0.7 else north_near if offset < 0.3 else north
        else:
            routes = south_wide if offset > 0.7 else south_near if offset < 0.3 else south
        return [routes] if routes is not None else []

    return answer


def test_a_corridor_that_merges_into_a_kept_route_is_retried_wider():
    hugging = path_route([ORIGIN, (40.001, -102.5), DESTINATION], 4.1 * HOUR)  # ~DIRECT
    routing = FakeRouting(
        alternatives=[DIRECT],
        detour_for=corridor_answers(hugging, SOUTH, north_wide=NORTH),
    )
    result, timings = plan(routing=routing)
    assert len(result["routes"]) == 3
    details = timings["routing"][1].split(" | ")[1]
    assert "left 0.0s too similar" in details
    assert "left wider 0.0s kept" in details


def test_a_corridor_too_slow_to_drive_is_retried_nearer_the_straight_line():
    crawl = path_route([ORIGIN, (39.5, -102.5), DESTINATION], 6.5 * HOUR)  # > 1.5 x 4 h
    routing = FakeRouting(
        alternatives=[DIRECT],
        detour_for=corridor_answers(NORTH, crawl, south_near=SOUTH),
    )
    result, timings = plan(routing=routing)
    assert len(result["routes"]) == 3
    details = timings["routing"][1].split(" | ")[1]
    assert "right 0.0s over 1.5x time" in details
    assert "right narrower 0.0s kept" in details


def test_a_retried_corridor_is_not_retried_again():
    hugging = path_route([ORIGIN, (40.001, -102.5), DESTINATION], 4.1 * HOUR)
    routing = FakeRouting(alternatives=[DIRECT], detour_for=corridor_answers(hugging, SOUTH))
    result, _ = plan(routing=routing)
    assert len(result["routes"]) == 2  # the wider retry found no road; no third attempt
    assert sum(1 for call in routing.calls if call.get("via")) == 3


def test_a_slower_distinct_route_fills_in_when_nothing_closer_exists():
    crawl = path_route([ORIGIN, (41.0, -102.5), DESTINATION], 6.5 * HOUR)  # 1.6x the 4 h
    result, timings = plan(routing=FakeRouting(alternatives=[DIRECT], detours=[[crawl], [SOUTH]]))
    assert len(result["routes"]) == 3
    assert "kept, over 1.5x time" in timings["routing"][1]
    slow = next(r for r in result["routes"] if r["duration_s"] == 6.5 * HOUR)
    assert any(w.startswith(f"Route {slow['id']} takes 1.6x as long") for w in result["warnings"])


def test_routes_over_twice_the_fastest_time_are_never_used():
    crawl = path_route([ORIGIN, (41.0, -102.5), DESTINATION], 8.5 * HOUR)  # > 2 x 4 h
    result, _ = plan(routing=FakeRouting(alternatives=[DIRECT], detours=[[crawl], [SOUTH]]))
    assert len(result["routes"]) == 2
    assert "Only 2 distinct truck routes" in result["warnings"][0]


def test_fewer_routes_are_reported_not_invented():
    result, _ = plan(routing=FakeRouting(alternatives=[DIRECT]))
    assert len(result["routes"]) == 1
    assert "Only 1 distinct truck route" in result["warnings"][0]


def test_no_route_error_is_raised():
    routing = FakeRouting(alternatives=[], fail_with=NoRouteFound("no road"))
    with pytest.raises(NoRouteFound):
        plan(routing=routing)


def test_gross_weight_adds_the_truck_to_the_load():
    routing = FakeRouting(alternatives=[DIRECT, NORTH, SOUTH])
    plan(load_lb=40_000, routing=routing)
    assert routing.calls[0]["gross_weight_kg"] == pytest.approx(75_000 * 0.45359237)


def test_heatmap_for_the_plan():
    result, _ = plan()
    heatmap = asyncio.run(build_heatmap(result, 20_000, FakeWeather(scenario)))
    assert heatmap["frames"] == 49
    assert heatmap["cells"] == len(heatmap["indices"]) > 50
    assert heatmap["start"] == DEP
    assert heatmap["bounds"]["west"] < -105 and heatmap["bounds"]["east"] > -100


def test_briefing_facts_merge_risky_checkpoints_into_stretches():
    from trips.services.briefing import plan_facts

    result, _ = plan()
    facts = plan_facts(result)
    assert facts["recommended_route"] == result["recommended_route_id"]
    assert [r["rank"] for r in facts["routes"]] == sorted(r["rank"] for r in facts["routes"])
    stormy = next(r for r in facts["routes"] if r["id"] == "A")["risky_stretches"]
    assert stormy, "route A crosses the storm"
    first = stormy[0]
    start, end = (int(x) for x in first["miles"].split("-"))
    assert start <= end and first["worst_level"] == "severe"
    assert " to " in first["times"] and "Rain 0.7 in/hr" in first["worst_conditions"]


def test_long_drives_include_the_drivers_break_and_rest():
    long_route = path_route([ORIGIN, DESTINATION], 12 * HOUR, names=("I-76",))
    result, _ = plan(routing=FakeRouting(alternatives=[long_route]))
    route = by_id(result)["A"]
    assert route["drive_s"] == 12 * HOUR
    assert route["duration_s"] == 12 * HOUR + 0.5 * HOUR + 10 * HOUR  # break at 8 h, rest at 11 h
    assert route["arrival"] == DEP + route["duration_s"]
    assert [(s["kind"], s["arrive"] - DEP, s["leave"] - s["arrive"]) for s in route["stops"]] == [
        ("break", 8 * HOUR, 0.5 * HOUR),
        ("rest", 11.5 * HOUR, 10 * HOUR),
    ]
    # Checkpoints after the rest meet the weather 10.5 hours later than drive time alone says.
    last = route["checkpoints"][-1]
    assert last["eta"] == route["arrival"]
    assert route["path"]["cum_time_s"][-1] == route["duration_s"]
    # The map path keeps the stop: the truck stands still through the 10-hour rest.
    path = route["path"]
    paused = [
        (path["cum_mi"][i], path["cum_time_s"][i + 1] - path["cum_time_s"][i])
        for i in range(len(path["cum_mi"]) - 1)
        if path["cum_mi"][i] == path["cum_mi"][i + 1]
    ]
    assert [round(seconds) for _, seconds in paused] == [0.5 * HOUR, 10 * HOUR]
