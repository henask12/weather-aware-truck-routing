import { describe, expect, it } from 'vitest'
import { ApiError, parseServerTiming, readPlanStream } from './client'

describe('parseServerTiming', () => {
  it('reads durations and quoted descriptions that contain commas and semicolons', () => {
    const header =
      'routing;dur=4283;desc="3 routes, 2 provider alternatives | fastest 1.9s kept; left 2.0s over 1.5x time", ' +
      'weather;dur=581, scoring;dur=120'
    expect(parseServerTiming(header)).toEqual([
      {
        name: 'routing',
        ms: 4283,
        description: '3 routes, 2 provider alternatives | fastest 1.9s kept; left 2.0s over 1.5x time',
      },
      { name: 'weather', ms: 581, description: '' },
      { name: 'scoring', ms: 120, description: '' },
    ])
  })

  it('handles a missing header', () => {
    expect(parseServerTiming(null)).toEqual([])
  })
})

describe('ApiError', () => {
  it('flattens nested field errors into readable lines', () => {
    const error = new ApiError(400, 'invalid_request', 'Some fields need fixing.', {
      departure_local: ['Departure is in the past.'],
      origin: { lat: ['Ensure this value is less than or equal to 90.'] },
    })
    expect(error.fieldMessages()).toEqual([
      'departure_local: Departure is in the past.',
      'origin: lat: Ensure this value is less than or equal to 90.',
    ])
  })
})

describe('readPlanStream', () => {
  const streamOf = (chunks: string[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
          controller.close()
        },
      }),
    )

  it('reports stages as lines arrive, even split across chunks, then returns the plan', async () => {
    const seen: string[] = []
    const result = await readPlanStream(
      streamOf([
        '{"type":"progress","stage":"routing","message":"Finding truck routes"}\n{"type":"pro',
        'gress","stage":"routes","message":"Found 3 routes"}\n',
        '{"type":"plan","plan":{"id":"p1"},"server_timing":"routing;dur=3000"}\n',
      ]),
      (p) => seen.push(p.stage),
    )
    expect(seen).toEqual(['routing', 'routes'])
    expect(result.plan.id).toBe('p1')
    expect(result.timings).toEqual([{ name: 'routing', ms: 3000, description: '' }])
  })

  it('throws the error line as an ApiError', async () => {
    const stream = streamOf(['{"type":"error","status":422,"error":"no_route","detail":"No truck route"}\n'])
    await expect(readPlanStream(stream, () => {})).rejects.toMatchObject({ code: 'no_route', status: 422 })
  })

  it('fails clearly when the stream ends without a plan', async () => {
    const stream = streamOf(['{"type":"progress","stage":"routing","message":"Finding truck routes"}\n'])
    await expect(readPlanStream(stream, () => {})).rejects.toMatchObject({ code: 'incomplete' })
  })
})
