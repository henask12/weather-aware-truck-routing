"""Heatmap frames: risk and raw conditions for every corridor cell, every hour for 48 hours.

Frames are packed as base64 typed arrays (frame-major: value[frame * cells + cell]) so the
browser can decode them straight into Uint8Array/Uint16Array without parsing JSON numbers.
"""

from __future__ import annotations

import base64
from collections.abc import Sequence

import numpy as np

from .risk import DEFAULT_RULES, RiskRules, assess
from .weather_time import HOUR, HourlySeries, sample_at

FRAME_COUNT = 49  # hours 0..48
UNKNOWN_U8 = 255
UNKNOWN_U16 = 65535


def _b64(array: np.ndarray) -> str:
    return base64.b64encode(array.tobytes()).decode("ascii")


def build_frames(
    series: Sequence[HourlySeries | None],
    start: int,
    load_lb: float,
    frame_count: int = FRAME_COUNT,
    rules: RiskRules = DEFAULT_RULES,
) -> dict[str, object]:
    """`series[i]` is the forecast for corridor cell i; frame f shows conditions at start + f h."""
    cells = len(series)
    risk = np.full(frame_count * cells, UNKNOWN_U8, dtype=np.uint8)
    wind = np.full(frame_count * cells, UNKNOWN_U8, dtype=np.uint8)
    rain = np.full(frame_count * cells, UNKNOWN_U16, dtype="<u2")
    snow = np.full(frame_count * cells, UNKNOWN_U16, dtype="<u2")

    for cell, cell_series in enumerate(series):
        if cell_series is None:
            continue
        for frame in range(frame_count):
            sample = sample_at(cell_series, start + frame * HOUR)
            if sample is None:
                continue
            k = frame * cells + cell
            risk[k] = int(assess(sample, load_lb, rules).level)
            wind[k] = min(round(sample.wind_mph), UNKNOWN_U8 - 1)
            rain[k] = min(round(sample.rain_in_hr * 1000), UNKNOWN_U16 - 1)
            snow[k] = min(round(sample.snow_in_hr * 1000), UNKNOWN_U16 - 1)

    return {
        "start": start,
        "step_s": HOUR,
        "frames": frame_count,
        "cells": cells,
        "risk": _b64(risk),
        "wind_mph": _b64(wind),
        "rain_milli_in": _b64(rain),
        "snow_milli_in": _b64(snow),
    }
