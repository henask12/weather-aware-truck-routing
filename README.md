# Weather-Aware Truck Routing

A React + Django app that helps a truck driver pick the safest of 3 routes, based on the
forecast weather at each checkpoint **when the truck gets there**, the load weight, and travel time.

Built with Django 5.2 + Django REST Framework and React 19 + MUI v9 + MapLibre.

> Live app and walkthrough links will be added here.

## Quick start

Requirements: Python 3.10+ and Node 20.19+ (or Docker).

**Backend** (Windows PowerShell; on macOS/Linux use `source .venv/bin/activate`):

```powershell
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements-dev.txt
copy .env.example .env        # then add your routing API key (and optionally GEMINI_API_KEY)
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
| POST | `/api/plans` | 3 ranked routes with checkpoints, risk, ETAs and reasons (`Server-Timing` header shows routing/weather/scoring time). With `Accept: application/x-ndjson` each stage streams as it starts, the plan last |
| GET | `/api/plans/{id}` | A saved plan, exactly as computed |
| GET | `/api/plans/{id}/heatmap` | Corridor grid and 49 hourly frames as base64 typed arrays |
| GET | `/api/plans/{id}/departures` | The best route for each departure hour over the next day (computed once, then stored) |
| GET | `/api/geocode?q=` | Up to 5 place suggestions |
| GET | `/api/timezone?lat=&lon=` | IANA time zone at a point |
| POST | `/api/plans/{id}/briefing` | A driver briefing written by Gemini from the plan (written once, then stored) |
| GET | `/api/rules` | The risk thresholds, load rules and ranking order this server uses |
| GET | `/api/stats` | Aggregates for the Insights page (cached for a minute) |
| GET | `/api/health` | Liveness, routing-key status and which optional features are on |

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

### Configurable rules

The thresholds above are the brief's and the default. A deployment can change any of them, the
load limits or the ranking order with one environment variable, checked at startup (a typo
stops the server rather than scoring with half-applied rules):

```text
RISK_RULES={"wind_mph": [20, 30, 40, 50], "load_severe_lb": 36000, "ranking": ["no_travel_miles", "severe_miles", "high_miles", "duration", "avg_risk"]}
```

Each tuple holds the lower edges of Moderate, High, Severe and No Travel. Every plan stores the
rules it was scored with, so an old plan, its heatmap and its legend stay consistent after the
rules change. The form's load hint and presets come from `GET /api/rules`, and the ranking
reasons follow the configured order ("1 h faster" only reads as a tie-breaker when time is last).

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
- **Why not the fastest route:** when the pick is slower, a callout names the hazard it
  avoids on the fastest route (miles, times, conditions, level) and what it costs in time,
  with a button that shows it on the map. "Worst weather" on the time slider jumps to the
  worst checkpoint of any route at the hour the truck meets it.
- **If you leave later:** a strip of the next 24 departure hours, each the best route if the
  truck left then (same routes, rules and drive times, re-scored on the forecast for the new
  arrival times), coloured by its worst level. A clearly safer departure is spelled out with
  a "Plan this departure" button; any hour can be planned with a click. It loads after the
  plan: it needs a day more of forecast, and Open-Meteo takes several times longer for that
  window (about 1 s for 24 hours of 100 points, 5-6 s for 48), so it never slows planning.
- **Live progress:** planning streams its stages (routes found, with their roads; forecasts
  being checked at N checkpoints; scoring), so the wait shows what is happening. Django's gzip
  would hold those lines back, so the stream is sent uncompressed.
- **Driver briefing (optional):** with `GEMINI_API_KEY` set, a "Write briefing" button asks
  Gemini for a short summary for the driver. The server sends only facts taken from the plan
  (merged risky stretches with mile markers, local times and conditions; each route's ranking
  reason), the prompt forbids inventing anything or changing the recommendation, and
  temperature is 0.2. On a hazard-free trip it answers in a sentence or two. Models are tried
  in order (`GEMINI_MODELS`, three stable Flash and Flash-Lite models by default, each with
  its own quota): a rate-limited, failing or retired model hands over to the next, and one
  that hit its limit is skipped for a minute. A rejected key stops at once, and when every
  model is busy the card says to try again in a minute. The briefing is written once and
  stored with the plan; the endpoint is throttled (10 a minute) and the key travels in a
  header, never the URL. Without a key the card
  is hidden and the endpoint answers 503 `provider_not_configured`.
- **Insights (`?view=insights`):** how plans turn out on this server: how often the weather
  changed the pick from the fastest route, how often the heavy-load rule applied, the
  recommended route's worst level, planning time per stage (median and 90th percentile), plans
  per day, the most planned trips and how often three distinct routes were found. Each chart
  has a table view. The endpoint reads only each plan's small `summary` column (never the
  90 KB result), counts per day in SQL on an indexed `created_at`, and is cached for a minute.
- **Light and dark mode:** MUI colour schemes on CSS variables, so switching repaints without
  re-rendering React. Follows the system setting, with a toggle that is remembered and applied
  before first paint (no flash). The dark theme has its own basemap and a brighter risk palette
  so every level reads on it.

### Performance

- **Heatmap:** the corridor grid (about 200 cells) is drawn into a tiny image, one pixel per
  cell, and the GPU smooths it across the map. A slider step recolours it (0.03 ms) and swaps
  the image (0.2 ms); fractional hours blend the two neighbouring hourly frames, so motion is
  continuous. All 49 frames arrive once as base64 typed arrays (81 KB, 7 KB gzipped).
- **Measured** on the production build in headless Chrome with software WebGL (much slower than
  a real GPU): about 3 ms of script per frame while playing (React, the MUI slider, recolouring
  the heatmap) and under 1 ms of style and layout; the rest of each frame is the software
  rasterizer drawing the map, which a GPU does off the main thread. No long tasks; a key press
  on the slider runs 2-3 ms of handlers. While playing, only the time readout, the slider, the
  truck markers and the heatmap re-render; the truck markers use plain inline styles because
  they change every frame. Date labels reuse `Intl.DateTimeFormat` instances (0.24 ms to build
  one, 0.007 ms to use one).
- **Loading:** the app shell is 186 KB gzipped (React, MUI, TanStack Query). MapLibre, the legend
  and the time slider (329 KB gzipped) load in their own chunk while the form is already
  usable, and the Insights page is a separate 7 KB chunk. Outlined fields are composed from
  MUI's input parts instead of `TextField`, which bundles Select and the filled and standard
  inputs (about 7 KB gzipped) whether or not they render. The API gzips responses (a plan:
  90 KB to 29 KB).
- **Server:** route comparisons use each route's prepared footprint and a GEOS distance test
  instead of building buffer polygons: 64 ms instead of 3.4 s for two 20,000-point routes. A
  whole plan's own computation (not counting provider calls) takes about 0.3 s.

## Deployment

- **API:** Render, from `render.yaml` (Starter plan, so it never sleeps; free Key Value cache).
  Set `ROUTING_API_KEY` and `DATABASE_URL` (Neon free tier, in the same region) in the
  dashboard, and optionally `GEMINI_API_KEY` and `RISK_RULES`.
- **Frontend:** Vercel with root directory `frontend`. `frontend/vercel.json` rewrites `/api/*`
  to the Render service, so the browser talks to one origin.

## Project layout

```text
backend/
  config/            Django settings and URLs
  trips/domain/      pure rules: risk (configurable), weather timing, sampling, ranking,
                     alternatives, corridor grid, heatmap frames (no Django, no I/O)
  trips/providers/   HERE, TomTom, Open-Meteo and Gemini adapters
  trips/services/    plan orchestration, cached weather, 3-route guarantee, stats, briefing
  trips/api/         REST endpoints, validation, error format
  trips/tests/       pytest suite (providers mocked; no network)
frontend/src/
  api/               typed API client (errors, Server-Timing)
  theme.ts           MUI theme: light and dark colour schemes, risk palette, component defaults
  components/        form, results, briefing, recent trips, road shields (MUI)
  components/map/    MapLibre map, heatmap painter, legend, time slider
  components/insights/  the Insights dashboard (plain HTML charts, each with a table view)
  lib/               pure helpers: time zones, geometry along a route, heatmap colours, rules text
  state/             UI state (selected route, slider hour, layer) in a small Zustand store
```

## Tests

```powershell
cd backend; pytest          # 217 tests: domain rules, route search, API, Gemini (no network)
cd frontend; npm test       # 54 tests: API client, time zones, geometry, heatmap, rules, charts
```

CI (GitHub Actions) runs lint, type checks, tests and the frontend build on every push.
