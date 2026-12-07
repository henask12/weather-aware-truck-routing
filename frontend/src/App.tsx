import { useEffect, useState } from 'react'

type Health = { status: string; version: string }

// Placeholder shell for day 1: proves the frontend reaches the API through
// the /api proxy. The real layout (form, map, slider) lands on day 3.
export default function App() {
  const [health, setHealth] = useState<Health | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data: Health) => setHealth(data))
      .catch((err: Error) => setError(err.message))
  }, [])

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 p-8">
      <h1 className="text-2xl font-semibold">Weather-Aware Truck Routing</h1>
      <p className="text-muted-foreground">
        API status:{' '}
        {health ? (
          <span className="font-medium text-risk-low">{health.status}</span>
        ) : error ? (
          <span className="font-medium text-destructive">unreachable ({error})</span>
        ) : (
          'checking…'
        )}
      </p>
    </main>
  )
}
