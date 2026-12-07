# Weather-Aware Truck Routing

A React + Django app that helps a truck driver pick the safest of 3 routes, based on the
forecast weather at each checkpoint **when the truck gets there**, the load weight, and travel time.

> Status: work in progress (day 2 of 4). Live app and walkthrough links will be added here.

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

1. Geocode origin and destination (US and Canada).
2. Request truck routes with the departure time and gross weight (HERE or TomTom).
3. Keep 3 distinct routes. If the provider offers fewer, ask again through a stop point on each
   side of the main route and in shortest-route mode (see "Three distinct routes").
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

Each answer is used as soon as it lands. The search stops at 3 distinct routes within 1.5x the
fastest time, or after 4 seconds. Why parallel: on TomTom, one truck route takes about 1 s but
the same request with alternatives takes 3-9 s, so waiting for alternatives first made plans
slow. If the road network truly offers fewer than 3 routes, the app says so rather than
inventing one.

The `Server-Timing` header on `POST /api/plans` records what happened to each request, e.g.:

```text
routing;dur=4283;desc="3 routes, 2 provider alternatives | fastest 1.9s kept;
  left 2.0s over 1.5x time; right 4.2s late; alternatives 3.6s kept/kept/not needed"
```

## Deployment

- **API:** Render, from `render.yaml` (Starter plan, so it never sleeps; free Key Value cache).
  Set `ROUTING_API_KEY`, `DATABASE_URL` (Neon free tier) and `CSRF_TRUSTED_ORIGINS` in the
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
frontend/
  src/               React + TypeScript (Vite, Tailwind, shadcn/ui)
```

## Tests

```powershell
cd backend; pytest          # domain rules + API
cd frontend; npm test       # vitest
```

CI (GitHub Actions) runs lint, type checks, tests and the frontend build on every push.

`frontend/src/components/ui` will hold components generated by the shadcn CLI.
