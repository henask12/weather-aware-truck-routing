import type { RiskKey } from '@/api/types'
import { riskColor, riskLabel } from '@/lib/risk'

/** A risk level as colour plus words, never colour alone. */
export function LevelTag({ level }: { level: RiskKey | null }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
      <span className="size-2.5 rounded-full" style={{ background: riskColor(level) }} aria-hidden />
      {riskLabel(level)}
    </span>
  )
}
