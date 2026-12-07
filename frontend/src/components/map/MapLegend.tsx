import { Segmented } from '@/components/ui/segmented'
import { LEGEND_SCALES, scaleGradient, type HeatLayer, type LegendScale } from '@/lib/heatmap'
import { RISK_LEVELS, RISK_LABEL, riskColor } from '@/lib/risk'
import { useUi } from '@/state/store'

export function MapLegend({ hasHeatmap }: { hasHeatmap: boolean }) {
  const layer = useUi((s) => s.heatLayer)
  const setLayer = useUi((s) => s.setHeatLayer)
  return (
    <div className="w-64 space-y-3 rounded-lg border border-border bg-background/95 p-3 text-xs shadow-lg backdrop-blur">
      <ul className="grid grid-cols-2 gap-x-3 gap-y-1" aria-label="Risk levels">
        {RISK_LEVELS.map((level) => (
          <li key={level} className="flex items-center gap-1.5">
            <span className="h-1.5 w-4 rounded-full" style={{ background: riskColor(level) }} aria-hidden />
            {RISK_LABEL[level]}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span className="h-1.5 w-4 rounded-full" style={{ background: riskColor(null) }} aria-hidden />
          No forecast
        </li>
      </ul>
      {hasHeatmap && (
        <div className="space-y-2 border-t border-border pt-3">
          <Segmented<HeatLayer | 'off'>
            label="Weather shading"
            value={layer}
            onChange={setLayer}
            size="sm"
            className="w-full"
            options={[
              { value: 'risk', label: 'Risk' },
              { value: 'wind', label: 'Wind' },
              { value: 'precip', label: 'Rain/snow' },
              { value: 'off', label: 'Off' },
            ]}
          />
          {layer === 'risk' && (
            <p className="text-muted-foreground">Shading: risk for this load at the slider time, in the route colours.</p>
          )}
          {(layer === 'wind' || layer === 'precip') && (
            <div className="space-y-2">
              {LEGEND_SCALES[layer].map((scale) => (
                <ScaleBar key={scale.label} scale={scale} />
              ))}
              <p className="text-muted-foreground">At the slider time. Labels mark the Moderate to No Travel limits.</p>
            </div>
          )}
          {layer === 'off' && <p className="text-muted-foreground">Weather shading hidden.</p>}
        </div>
      )}
    </div>
  )
}

/** Gradient bar with the last four stops labelled: the brief's Moderate, High, Severe, No Travel limits. */
function ScaleBar({ scale }: { scale: LegendScale }) {
  const last = scale.stops.length - 1
  return (
    <figure>
      <figcaption className="mb-1 flex justify-between">
        <span className="font-semibold">{scale.label}</span>
        <span className="text-muted-foreground">{scale.unit}</span>
      </figcaption>
      <div className="h-2 rounded-full border border-border" style={{ background: scaleGradient(scale.stops) }} aria-hidden />
      <div className="relative mt-0.5 h-3.5 text-[10px] text-muted-foreground" aria-hidden>
        {scale.stops.slice(2).map(([value], i) => (
          <span
            key={value}
            className="absolute -translate-x-1/2 last:-translate-x-full"
            style={{ left: `${((i + 2) / last) * 100}%` }}
          >
            {value}
          </span>
        ))}
      </div>
    </figure>
  )
}
