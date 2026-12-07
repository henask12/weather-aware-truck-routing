import pytest

from trips.domain import polyline

# The example from HERE's flexible-polyline README.
README_POINTS = [
    (50.1022829, 8.6982122),
    (50.1020076, 8.6956695),
    (50.1006313, 8.6914960),
    (50.0987800, 8.6875156),
]
README_ENCODED = "BFoz5xJ67i1B1B7PzIhaxL7Y"


def test_encodes_the_reference_example():
    assert polyline.encode(README_POINTS) == README_ENCODED


def test_decodes_the_reference_example():
    decoded = polyline.decode(README_ENCODED)
    assert len(decoded) == 4
    for (lat, lon), (expected_lat, expected_lon) in zip(decoded, README_POINTS, strict=True):
        assert lat == pytest.approx(expected_lat, abs=1e-5)
        assert lon == pytest.approx(expected_lon, abs=1e-5)


def test_round_trip_across_the_us():
    points = [(40.0, -105.0), (41.12345, -102.5), (39.0, -100.00001), (47.6, -122.3)]
    decoded = polyline.decode(polyline.encode(points))
    assert decoded == pytest.approx(points, abs=1e-5)


@pytest.mark.parametrize("bad", ["", "B", "BF!", "BFoz5"])
def test_invalid_input_raises(bad):
    with pytest.raises(ValueError):
        polyline.decode(bad)
