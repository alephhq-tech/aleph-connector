import { foldName } from './equipment-identity'
import type { FireAlarmRoomUsage } from './fire-alarm-types'
import type { IdentificationConfidence } from '../schemas/reference-design-profile'

export interface UsageEvidence {
  kind: 'room_name' | 'caller_declared' | 'space_label' | 'occupancy_note'
  detail: string
  weight: number
}

export interface InferredRoomUsage {
  usage: FireAlarmRoomUsage
  confidence: IdentificationConfidence
  evidence: UsageEvidence[]
  score: number
}

/** Name/label patterns → usage. Earlier / more specific patterns win. */
const USAGE_PATTERNS: Array<{ usage: FireAlarmRoomUsage; patterns: RegExp[]; weight: number }> = [
  {
    usage: 'elevator',
    patterns: [/thang\s*m[aá]y/i, /elevator/i, /lift\s*shaft/i, /h[oố]\s*thang\s*m[aá]y/i],
    weight: 0.9
  },
  {
    usage: 'stairwell',
    patterns: [
      /thang\s*b[oộ]/i,
      /bu[oồ]ng\s*thang/i,
      /stair/i,
      /tho[aá]t\s*hi[eể]m/i,
      /c[aầ]u\s*thang/i
    ],
    weight: 0.9
  },
  {
    usage: 'garage',
    patterns: [/gara/i, /garage/i, /đ[oỗ]?\s*xe/i, /do\s*xe/i, /parking\s*basement/i],
    weight: 0.85
  },
  {
    usage: 'parking',
    patterns: [/parking/i, /b[aãi]\s*đ[oỗ]?\s*xe/i, /bai\s*do\s*xe/i],
    weight: 0.85
  },
  {
    usage: 'kitchen',
    patterns: [/b[eế]p/i, /kitchen/i, /canteen/i],
    weight: 0.8
  },
  {
    usage: 'generator',
    patterns: [/m[aá]y\s*ph[aá]t/i, /generator/i, /genset/i],
    weight: 0.85
  },
  {
    usage: 'electrical',
    patterns: [/điện/i, /dien/i, /electrical/i, /t[uủ]\s*điện/i, /switchgear/i],
    weight: 0.8
  },
  {
    usage: 'pump_room',
    patterns: [/b[oơm]/i, /pump/i, /tr[aạ]m\s*b[oơm]/i],
    weight: 0.85
  },
  {
    usage: 'corridor',
    patterns: [/h[aà]nh\s*lang/i, /corridor/i, /lobby/i, /s[aả]nh/i],
    weight: 0.75
  },
  {
    usage: 'storage',
    patterns: [/kho/i, /storage/i, /warehouse/i],
    weight: 0.7
  },
  {
    usage: 'office',
    patterns: [/v[aă]n\s*ph[oò]ng/i, /office/i, /admin/i],
    weight: 0.7
  }
]

/**
 * Infer fire-alarm room usage from CAD labels / room name — independent of what the Agent declared.
 */
export function inferRoomUsage(input: {
  name?: string
  labels?: string[]
}): InferredRoomUsage {
  const corpus = [input.name, ...(input.labels ?? [])].filter(Boolean).join(' | ')
  if (!corpus.trim()) {
    return {
      usage: 'general',
      confidence: 'unknown',
      evidence: [],
      score: 0
    }
  }

  let best: InferredRoomUsage = {
    usage: 'general',
    confidence: 'unknown',
    evidence: [],
    score: 0
  }

  for (const entry of USAGE_PATTERNS) {
    for (const pattern of entry.patterns) {
      if (!pattern.test(corpus)) continue
      const evidence: UsageEvidence = {
        kind: 'room_name',
        detail: `label/name matched ${pattern} → ${entry.usage}`,
        weight: entry.weight
      }
      if (entry.weight > best.score) {
        best = {
          usage: entry.usage,
          confidence: entry.weight >= 0.85 ? 'high' : entry.weight >= 0.7 ? 'medium' : 'low',
          evidence: [evidence],
          score: entry.weight
        }
      }
    }
  }

  if (best.score === 0) {
    return {
      usage: 'general',
      confidence: 'low',
      evidence: [
        {
          kind: 'room_name',
          detail: `no occupancy pattern matched "${corpus.slice(0, 80)}" — defaulting to general`,
          weight: 0.2
        }
      ],
      score: 0.2
    }
  }
  return best
}

export interface ReconciledRoomUsage {
  /** Usage the planner should use. */
  usage: FireAlarmRoomUsage
  /** True when caller declaration was overridden or flagged. */
  conflict: boolean
  warnings: string[]
  inferred: InferredRoomUsage
  declared: FireAlarmRoomUsage
}

/**
 * Reconcile Agent-declared usage with CAD name evidence.
 * - Strong CAD evidence conflicting with declaration → prefer CAD, warn USAGE_CONFLICT.
 * - Weak/unknown CAD evidence → keep declaration, note weak evidence.
 * - Agreement → keep declaration with corroboration.
 */
export function reconcileRoomUsage(
  declared: FireAlarmRoomUsage,
  inferred: InferredRoomUsage,
  roomId: string
): ReconciledRoomUsage {
  const warnings: string[] = []
  const sameFamily = (a: FireAlarmRoomUsage, b: FireAlarmRoomUsage) => {
    if (a === b) return true
    const parking = new Set(['garage', 'parking'])
    return parking.has(a) && parking.has(b)
  }

  if (inferred.confidence === 'unknown' || inferred.score < 0.5) {
    warnings.push(
      `USAGE_WEAK_EVIDENCE: room "${roomId}" usage "${declared}" has weak CAD label evidence` +
        (inferred.evidence[0] ? ` (${inferred.evidence[0].detail})` : '')
    )
    return { usage: declared, conflict: false, warnings, inferred, declared }
  }

  if (sameFamily(declared, inferred.usage)) {
    return { usage: declared, conflict: false, warnings, inferred, declared }
  }

  if (inferred.confidence === 'high' || inferred.score >= 0.85) {
    warnings.push(
      `USAGE_CONFLICT: room "${roomId}" declared "${declared}" but CAD evidence indicates ` +
        `"${inferred.usage}" (${inferred.evidence.map((e) => e.detail).join('; ')}) — using CAD evidence`
    )
    return { usage: inferred.usage, conflict: true, warnings, inferred, declared }
  }

  warnings.push(
    `USAGE_MISMATCH: room "${roomId}" declared "${declared}" vs inferred "${inferred.usage}" ` +
      `(confidence ${inferred.confidence}) — keeping declaration; verify occupancy`
  )
  return { usage: declared, conflict: false, warnings, inferred, declared }
}

/** Fold helper exported for MCP label matching. */
export { foldName }
