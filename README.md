# Weather-Aware Truck Routing

A React + Django app that helps a truck driver pick the safest of 3 routes, based on the
forecast weather at each checkpoint **when the truck gets there**, the load weight, and travel time.

> Status: work in progress (day 3 of 4). Live app and walkthrough links will be added here.

## Quick start

Requirements: Python 3.10+ and Node 20.19+ (or Docker).

**Backend** (Windows PowerShell; on macOS/Linux use `source .venv/bin/activate`):

```powershell
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements-dev.txt
copy .env.example .env        # then add your routing API key
python manage.py migrate
python manage.py runserver    # http://localhost:8000/api/health
```

**Frontend** (second terminal):

```powershell
cd frontend
npm install
npm run dev                   # http://localhost:5173, proxies /api to :8000
```

**Or with Docker:** `docker compose up`, then open http://localhost:5173.

API docs (OpenAPI): http://localhost:8000/api/docs/

## How a plan is computed

1. Geocode origin and destination (anywhere the routing provider covers).
2. Request truck routes with the departure time and gross weight (HERE or TomTom).
3. Keep 3 distinct routes: the fastest, detour corridors on each side and the provider's own
   alternatives, requested in parallel (see "Three distinct routes").
4. Spread each provider span's drive time over its vertices, so ETAs follow real road speeds.
5. Place checkpoints at mile 0, every 10 / 25 / 50 miles (user's choice) and at the destination.
6. Fetch the hourly forecast at each checkpoint (batched, cached) and read it **at that
   checkpoint's ETA**.
7. Classify risk, apply the load rules, total the miles at each level, rank the routes and
   explain the ranking.
8. Save the plan. Its heatmap (hours 0-48 over a 25-mile corridor) is built on first request.

## API

| Method | Path | Returns |
| --- | --- | --- |
| POST | `/api/plans` | 3 ranked routes with checkpoints, risk, ETAs and reasons (`Server-Timing` header shows routing/weather/scoring time) |
| GET | `/api/plans/{id}` | A saved plan, exactly as computed |
| GET | `/api/plans/{id}/heatmap` | Corridor grid and 49 hourly frames as base64 typed arrays |
| GET | `/api/geocode?q=` | Up to 5 place suggestions |
| GET | `/api/timezone?lat=&lon=` | IANA time zone at a point |
| GET | `/api/health` | Liveness and routing-key status |

Errors always look like `{"error": "<code>", "detail": "...", "fields"?: {...}}`.

## Risk rules and assumptions

| Level | Wind (mph) | Rain (in/hr) | Snow (in/hr) |
| --- | --- | --- | --- |
| Low | below 25 | below 0.10 | below 0.5 |
| Moderate | 25 to below 35 | 0.10 to below 0.25 | 0.5 to below 1.0 |
| High | 35 to below 45 | 0.25 to below 0.50 | 1.0 to below 2.0 |
| Severe | 45 to below 55 | 0.50 to 1.00 | 2.0 to 3.0 |
| No Travel | 55 and above | above 1.00 | above 3.0 |

Decisions where the brief is open:

- **Band edges:** each band includes its lower edge, so a value on a shared edge goes to the
  higher band. The top band follows the brief exactly (wind ≥ 55, rain > 1.00, snow > 3.0).
- **Load rules:** 45–54 mph with a load above 30,000 lb → No Travel; 35–44 mph above
  40,000 lb → Severe. "Above" is strict, and load rules never lower a level.
- **Combining:** a checkpoint's level is the worst of wind (after load rules), rain and snow.
- **Wind:** sustained 10 m wind is classified; gusts are shown but not classified.
- **Rain** = rain + showers. **Snow** = snowfall depth.
- **Timing:** Open-Meteo reports precipitation and gusts as totals/maxima for the hour *before*
  each timestamp, so an ETA of 14:40 uses the value stamped 15:00. Wind is interpolated
  between 14:00 and 15:00.
- **Miles per checkpoint:** each checkpoint covers half the distance to each neighbour, so
  the miles add up exactly to the route length.
- **Average risk:** distance-weighted, with Low = 0 … No Travel = 4.
- **Missing weather:** shown as Unknown, never counted as Low, and left out of the average.
- **Departure time** is entered in the origin's local time zone; ETAs are shown in it too.
- **Gross weight for routing** = load + 35,000 lb (a typical tractor-trailer's empty weight),
  because road weight limits apply to the whole vehicle. The risk load rules use the load alone.
- **Weather points** are snapped to a 0.05° grid (about 5 km, near the forecast models'
  resolution) so overlapping routes share forecasts and stay within Open-Meteo's free limits.
- **Ranking:** No Travel miles, then Severe miles, High miles, average risk, travel time.
  No Travel comes first on purpose: the brief starts at Severe, but No Travel is worse.
  Miles are compared at 0.1 mi and average risk at 0.01, so float noise never decides.

## Three distinct routes

Two routes count as the same when 90% or more of one lies within 300 m of the other. Four
requests go to the routing provider **in parallel**:

1. the fastest truck route on its own;
2. a corridor left of the straight origin-destination line (two stop points pushed sideways by
   12% of the trip, 10-120 miles, at one and two thirds of the way);
3. the same corridor on the right;
4. the provider's own alternatives.

Each answer is used as soon as it lands. A corridor that misses gets one retry on the same
side: twice as far out if its route merged back onto one already kept (Dallas to Atlanta: 12%
south of the line still ends up on I-20), half as far if it was over 1.5x the fastest time or
found no road. The search stops as soon as it has 3 distinct routes within 1.5x the fastest
time, or after 8 seconds (`ROUTE_ALTERNATIVES_WAIT_S`). Why parallel: on TomTom, one truck
route takes about 1 s but the same request with alternatives takes 3-9 s, so waiting for
alternatives first made plans slow. If fewer than 3 distinct routes come within 1.5x, the
quickest distinct route up to 2x the fastest time fills in, and the plan warns that it is much
slower. If the road network truly offers fewer than 3 routes, the app says so rather than
inventing one.

The `Server-Timing` header on `POST /api/plans` records what happened to each request, e.g.:

```text
routing;dur=4283;desc="3 routes, 2 provider alternatives | fastest 1.9s kept;
  left 2.0s over 1.5x time; right 4.2s late; alternatives 3.6s kept/kept/not needed"
```

## The interface

- **Trip form:** place search (debounced, cancellable), departure in the origin's local time
  (the zone is looked up from the origin), load with presets that show the load rules, and
  checkpoint spacing. Once a plan is open the form folds into a one-line trip summary.
- **Recommendation:** the route to take, why it beat each other route, and a warning when every
  route crosses No Travel. Each route row has a risk strip: the colour of every stretch, in
  order, so you can see where along the trip the danger is.
- **Map (MapLibre):** routes coloured stretch by stretch by risk, every route's checkpoints
  (the selected route's drawn larger) with ETA and conditions on hover, and route labels with
  road shields, travel time and the recommended route marked.
- **Time slider (0-48 h):** scrub or play. A truck marker on each route moves to where it would
  be at that hour, and the corridor heatmap shows risk for this load, sustained wind, or
  rain/snow at that hour, with a colour scale for each.
- **Checkpoint details:** hover any checkpoint on any route for its ETA and the wind, rain and
  snow there, each with its own level and any load rule spelled out. Clicking one (on the map
  or in the list) also moves the slider to that ETA.
- **Trips:** plan anywhere the routing provider covers (not only the US). Every plan has a URL
  (`?plan=<id>`) and a copy-link button; New trip starts over, and recent trips (kept in this
  browser) reopen in one click from the header.
- **Light and dark mode:** follows the system setting, with a toggle that is remembered. The
  dark theme has its own basemap and a brighter risk palette so every level reads on it.

### Performance

- **Heatmap:** the corridor grid (about 200 cells) is drawn into a tiny image, one pixel per
  cell, and the GPU smooths it across the map. A slider step recolours it (0.03 ms) and swaps
  the image (0.2 ms); fractional hours blend the two neighbouring hourly frames, so motion is
  continuous. All 49 frames arrive once as base64 typed arrays (81 KB, 7 KB gzipped).
- **Measured** on the production build in headless Chrome with software WebGL (slower than a
  real GPU): 51-57 fps while playing, 0.8 ms of main-thread work per slider step (median), no
  long tasks. Date labels reuse `Intl.DateTimeFormat` instances (0.24 ms to build one, 0.007
  ms to use one).
- **Loading:** the app shell is 114 KB gzipped; MapLibre (316 KB gzipped) loads in its own chunk
  while the form is already usable. The API gzips responses (a plan: 90 KB to 29 KB).
- **Server:** route comparisons use each route's prepared footprint and a GEOS distance test
  instead of building buffer polygons: 64 ms instead of 3.4 s for two 20,000-point routes. A
  whole plan's own computation (not counting provider calls) takes about 0.3 s.

## Deployment

- **API:** Render, from `render.yaml` (Starter plan, so it never sleeps; free Key Value cache).
  Set `ROUTING_API_KEY` and `DATABASE_URL` (Neon free tier, in the same region) in the
  dashboard.
- **Frontend:** Vercel with root directory `frontend`. `frontend/vercel.json` rewrites `/api/*`
  to the Render service, so the browser talks to one origin.

## Project layout

```text
backend/
  config/            Django settings and URLs
  trips/domain/      pure rules: risk, weather timing, sampling, ranking, alternatives,
                     corridor grid, heatmap frames (no Django, no I/O)
  trips/providers/   HERE, TomTom and Open-Meteo adapters
  trips/services/    plan orchestration, cached weather, 3-route guarantee
  trips/api/         REST endpoints, validation, error format
  trips/tests/       pytest suite (providers mocked; no network)
frontend/src/
  api/               typed API client (errors, Server-Timing)
  components/        form, results, road shields; ui/ holds shadcn/ui-style primitives
  components/map/    MapLibre map, heatmap painter, legend, time slider
  lib/               pure helpers: time zones, geometry along a route, heatmap colours
  state/             UI state (selected route, slider hour, layer) in a small Zustand store
```

## Tests

```powershell
cd backend; pytest          # 184 tests: domain rules, route search, API (no network)
cd frontend; npm test       # 32 tests: API client, time zones, geometry, heatmap, shields
```

CI (GitHub Actions) runs lint, type checks, tests and the frontend build on every push.

`frontend/src/components/ui` holds shadcn/ui-style components written by hand (on Radix
primitives), because the shadcn registry wasn't reachable when the project was set up.
