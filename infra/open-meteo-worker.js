// Cloudflare Worker in front of Open-Meteo's forecast API (free Cloudflare plan is enough).
//
// Why: Open-Meteo's free limits are per IP address, and Render's outgoing IPs are shared with
// other apps, so their usage counts against ours. Open-Meteo applies limits per Cloudflare
// user for requests from Workers. The edge cache below also answers repeated requests (same
// points, same hours) for 15 minutes without calling Open-Meteo at all.
//
// Deploy: Cloudflare dashboard > Workers & Pages > Create > Worker, paste this file, Deploy.
// Then on Render set OPEN_METEO_URL=https://<worker>.<you>.workers.dev/v1/forecast
//
// Only the forecast endpoint is passed through, with GET, so this isn't an open proxy.

const UPSTREAM = 'https://api.open-meteo.com/v1/forecast'
const CACHE_SECONDS = 15 * 60

export default {
  async fetch(request) {
    const url = new URL(request.url)
    if (request.method !== 'GET' || url.pathname !== '/v1/forecast') {
      return new Response('Not found', { status: 404 })
    }
    const response = await fetch(UPSTREAM + url.search, {
      cf: { cacheTtl: CACHE_SECONDS, cacheEverything: true },
    })
    return new Response(response.body, response)
  },
}
