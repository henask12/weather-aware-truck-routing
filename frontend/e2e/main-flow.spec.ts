import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

// The main flow a reviewer takes: plan a trip, read the recommendation, find the storm on the
// map, compare routes, open the details, switch theme, and open Insights. The API is mocked.

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
const plan = fixture('plan.json')
const heatmap = fixture('heatmap.json')
const departures = {
  options: Array.from({ length: 25 }, (_, h) => ({
    offset_h: h,
    departure: plan.departure + h * 3600,
    route_id: h < 6 ? 'A' : 'B',
    arrival: plan.departure + h * 3600 + 20 * 3600,
    worst_level: h < 6 ? 'severe' : 'low',
    miles: { moderate: 0, high: 0, severe: h < 6 ? 40 : 0, no_travel: 0 },
    unknown_mi: 0,
  })),
}
const stats = {
  generated_at: new Date().toISOString(),
  total_plans: 12,
  sample: 12,
  per_day: Array.from({ length: 14 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, plans: i % 4 })),
  weather_changed_pick: { count: 5, share: 0.42 },
  load_rule_plans: 3,
  no_safe_route_plans: 1,
  routes_found: { '3': 11, '2': 1 },
  recommended_worst_level: { low: 7, moderate: 2, high: 1, severe: 1, no_travel: 1, unknown: 0 },
  planning_ms: { routing: { p50: 1500, p90: 3200 }, weather: { p50: 300, p90: 900 }, scoring: { p50: 80, p90: 140 }, total: { p50: 1900, p90: 4100 }, sample: 12 },
  top_trips: [{ origin: 'Salt Lake City, UT', destination: 'Denver, CO', plans: 4 }],
}
const blankStyle = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef0ec' } }] }

async function mockApi(page: Page) {
  await page.route('https://tiles.openfreemap.org/**', (route) =>
    route.request().url().includes('/styles/')
      ? route.fulfill({ json: blankStyle })
      : route.abort(),
  )
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/health') return route.fulfill({ json: { status: 'ok', routing_configured: true, features: { briefing: false } } })
    if (path === '/api/rules') return route.fulfill({ json: plan.rules })
    if (path === '/api/stats') return route.fulfill({ json: stats })
    if (path === '/api/timezone') return route.fulfill({ json: { timezone: 'America/Denver', abbreviation: 'MST', utc_offset_seconds: -25200 } })
    if (path === '/api/geocode') return route.fulfill({ json: { results: [{ lat: 39.74, lon: -104.99, label: 'Denver, CO' }] } })
    if (path === `/api/plans/${plan.id}`) return route.fulfill({ json: plan })
    if (path === `/api/plans/${plan.id}/heatmap`) return route.fulfill({ json: heatmap })
    if (path === `/api/plans/${plan.id}/departures`) return route.fulfill({ json: departures })
    if (path === '/api/plans' && route.request().method() === 'POST') {
      const lines = [
        { type: 'progress', stage: 'routing', message: 'Finding truck routes' },
        { type: 'progress', stage: 'routes', message: 'Found 3 routes (I-76, I-70, I-25)' },
        { type: 'plan', plan, server_timing: 'routing;dur=1500, weather;dur=300, scoring;dur=80' },
      ]
      return route.fulfill({ contentType: 'application/x-ndjson', body: lines.map((l) => JSON.stringify(l)).join('\n') + '\n' })
    }
    return route.fulfill({ status: 404, json: { error: 'not_found', detail: path } })
  })
}

test.beforeEach(async ({ page }) => {
  await mockApi(page)
  // Light mode to start with, unless the test already chose (a reload keeps the choice).
  await page.addInitScript(() => localStorage.getItem('spotter-theme') ?? localStorage.setItem('spotter-theme', 'light'))
})

test('plans an example trip and explains the recommendation', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Denver to Chicago' }).click()
  await expect(page.getByRole('heading', { name: /Take route A/ })).toBeVisible()
  await expect(page).toHaveURL(/\?plan=fixture/)
  // Each route row says why it ranks where it does; the departure strip has 25 hours.
  await expect(page.getByText('More High miles than Route A (50 vs 25).')).toBeVisible()
  await expect(page.getByRole('group', { name: /Best route for each departure hour/ }).getByRole('button')).toHaveCount(25)
})

test('finds the worst weather on the map and shows its checkpoint', async ({ page }) => {
  await page.goto(`/?plan=${plan.id}`)
  await expect(page.getByRole('heading', { name: /Take route A/ })).toBeVisible()
  await page.getByRole('button', { name: 'Worst weather' }).click()
  const popup = page.locator('.maplibregl-popup')
  await expect(popup).toContainText('No Travel')
  await expect(popup).toContainText('Truck arrives')
  await expect(popup).toContainText(`Route ${plan.routes[0].id}, mile`)
})

test('switches routes and opens the details tabs', async ({ page }) => {
  await page.goto(`/?plan=${plan.id}`)
  const routeB = page.locator('[role="button"][aria-pressed]').filter({ hasText: '1,009 mi' })
  await routeB.click()
  await expect(routeB).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('tab', { name: /Checkpoints/ }).click()
  await expect(page.getByRole('tabpanel')).toContainText('Route B, every 25 miles')
  await expect(page.getByRole('tabpanel').getByText(/^mile \d+$/).first()).toBeVisible()
})

test('switches to dark mode and remembers it', async ({ page }) => {
  await page.goto(`/?plan=${plan.id}`)
  await page.getByRole('button', { name: 'Switch to dark mode' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/dark/)
})

test('shows Insights with a table view', async ({ page }) => {
  await page.goto('/?view=insights')
  await expect(page.getByText('Weather changed the pick')).toBeVisible()
  await expect(page.getByText('42%')).toBeVisible()
  await page.getByRole('button', { name: 'Show table' }).first().click()
  await expect(page.getByRole('table').first()).toBeVisible()
})
