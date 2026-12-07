"""The heatmap grid: a corridor around the routes, cut into cells in Web Mercator.

The grid is built in the same projection the map draws in, so one grid cell is exactly one
pixel of the heatmap image and the image lines up with the map at every zoom level. Only cells
inside the corridor are fetched and drawn; the rest of the bounding box stays transparent.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
import shapely
from shapely.geometry import LineString
from shapely.ops import unary_union

from .geo import LatLon, from_mercator, mercator_scale, to_mercator
from .units import miles_to_meters


@dataclass(frozen=True)
class Grid:
    west: float
    south: float
    east: float
    north: float
    width: int
    height: int
    indices: tuple[int, ...]  # row-major positions of corridor cells; row 0 is the north edge
    cells: tuple[LatLon, ...]  # centre of each corridor cell, same order as `indices`
    cell_km: float


def corridor_grid(
    routes: Sequence[Sequence[LatLon]],
    buffer_mi: float = 25.0,
    target_cells: int = 200,
    min_cell_km: float = 10.0,
    max_cell_km: float = 40.0,
) -> Grid:
    usable = [route for route in routes if len(route) >= 2]
    if not usable:
        raise ValueError("at least one route with two points is needed")

    lat0 = float(np.mean([lat for route in usable for lat, _ in route]))
    scale = mercator_scale(lat0)  # Mercator metres per ground metre around the corridor
    lines = [LineString([to_mercator(lat, lon) for lat, lon in route]) for route in usable]
    buffer = miles_to_meters(buffer_mi) * scale
    # A 1 km simplification is invisible in a 25-mile-wide corridor and keeps buffering fast.
    corridor = unary_union([line.simplify(1000 * scale).buffer(buffer) for line in lines])
    shapely.prepare(corridor)

    minx, miny, maxx, maxy = corridor.bounds
    cell = math.sqrt(corridor.area / target_cells)
    cell = min(max(cell, min_cell_km * 1000 * scale), max_cell_km * 1000 * scale)
    width = max(1, math.ceil((maxx - minx) / cell))
    height = max(1, math.ceil((maxy - miny) / cell))

    # Centre the grid on the corridor so the padding is even on both sides.
    x0 = minx - (width * cell - (maxx - minx)) / 2
    y_top = maxy + (height * cell - (maxy - miny)) / 2
    xs = x0 + (np.arange(width) + 0.5) * cell
    ys = y_top - (np.arange(height) + 0.5) * cell
    grid_x, grid_y = np.meshgrid(xs, ys)
    flat_x, flat_y = grid_x.ravel(), grid_y.ravel()
    inside = np.flatnonzero(shapely.contains_xy(corridor, flat_x, flat_y))

    north, west = from_mercator(x0, y_top)
    south, east = from_mercator(x0 + width * cell, y_top - height * cell)
    return Grid(
        west=west,
        south=south,
        east=east,
        north=north,
        width=width,
        height=height,
        indices=tuple(int(i) for i in inside),
        cells=tuple(from_mercator(float(flat_x[i]), float(flat_y[i])) for i in inside),
        cell_km=cell / scale / 1000,
    )
