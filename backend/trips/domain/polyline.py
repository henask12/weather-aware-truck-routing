"""HERE Flexible Polyline encoding (https://github.com/heremaps/flexible-polyline).

HERE Routing v8 returns route shapes in this format. Only 2D decoding is needed by the app; the
encoder exists so tests can build realistic provider responses.
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence

ENCODING_TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
DECODING_TABLE = {char: index for index, char in enumerate(ENCODING_TABLE)}
FORMAT_VERSION = 1


def _unsigned_values(encoded: str) -> Iterator[int]:
    result = shift = 0
    for char in encoded:
        try:
            value = DECODING_TABLE[char]
        except KeyError:
            raise ValueError(f"invalid character {char!r} in polyline") from None
        result |= (value & 0x1F) << shift
        if value & 0x20:
            shift += 5
        else:
            yield result
            result = shift = 0
    if shift:
        raise ValueError("polyline ends in the middle of a value")


def _to_signed(value: int) -> int:
    return ~(value >> 1) if value & 1 else value >> 1


def decode(encoded: str) -> list[tuple[float, float]]:
    """Decode to (lat, lon) pairs. A third dimension, if present, is read and dropped."""
    values = _unsigned_values(encoded)
    try:
        version = next(values)
        header = next(values)
    except StopIteration:
        raise ValueError("polyline is missing its header") from None
    if version != FORMAT_VERSION:
        raise ValueError(f"unsupported polyline version {version}")
    precision = header & 0x0F
    has_third = (header >> 4) & 0x07 != 0
    factor = 10.0**precision

    points: list[tuple[float, float]] = []
    lat = lon = 0
    for value in values:
        lat += _to_signed(value)
        try:
            lon += _to_signed(next(values))
            if has_third:
                next(values)
        except StopIteration:
            raise ValueError("polyline ends in the middle of a point") from None
        points.append((lat / factor, lon / factor))
    return points


def _encode_unsigned(value: int, out: list[str]) -> None:
    while value > 0x1F:
        out.append(ENCODING_TABLE[(value & 0x1F) | 0x20])
        value >>= 5
    out.append(ENCODING_TABLE[value])


def _encode_signed(value: int, out: list[str]) -> None:
    shifted = value << 1
    _encode_unsigned(~shifted if value < 0 else shifted, out)


def encode(points: Sequence[tuple[float, float]], precision: int = 5) -> str:
    out: list[str] = []
    _encode_unsigned(FORMAT_VERSION, out)
    _encode_unsigned(precision, out)  # no third dimension
    factor = 10**precision
    last_lat = last_lon = 0
    for lat_deg, lon_deg in points:
        lat = round(lat_deg * factor)
        lon = round(lon_deg * factor)
        _encode_signed(lat - last_lat, out)
        _encode_signed(lon - last_lon, out)
        last_lat, last_lon = lat, lon
    return "".join(out)
