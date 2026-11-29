import type { CadOperation, FireAlarmDevice, FireAlarmDeviceType } from './fire-alarm-types'
import {
  foldName,
  resolvePcccBlocksWithEvidence,
  type LegendHint
} from './equipment-identity'

export { foldName, SYMBOL_TOKENS } from './equipment-identity'

/** Device types every compliant fire-alarm layout needs a symbol for. */
export const REQUIRED_PCCC_SYMBOLS: readonly FireAlarmDeviceType[] = [
  'SMOKE_DETECTOR',
  'HEAT_DETECTOR',
  'MANUAL_CALL_POINT',
  'COMBINATION_ALARM',
  'JUNCTION_BOX',
  'END_OF_LINE_RESISTOR'
]

export type PcccBlockAssignment = Partial<Record<FireAlarmDeviceType, string>>

export interface PcccBlockResolution {
  /** Device type -> the exact definition name read from the library drawing. */
  blocks: PcccBlockAssignment
  /** Device types with no symbol in the library — the caller must fail closed on these. */
  missing: FireAlarmDeviceType[]
  /** Every non-layout definition name the library actually carries. */
  available: string[]
}

export interface ResolvePcccBlocksOptions {
  legendHints?: LegendHint[]
  attributesByBlock?: Record<string, Array<{ tag: string; value: string }>>
  layerByBlock?: Record<string, string>
}

/**
 * Maps every fire-alarm device type onto a definition that ACTUALLY exists in the library drawing.
 *
 * Uses multi-evidence identification (block name tokens + optional legend/attributes/layer).
 * Names are never hardcoded: an unrecognised device type is reported as missing, never drawn as a guess.
 */
export function resolvePcccBlocks(
  availableNames: readonly string[],
  options: ResolvePcccBlocksOptions = {}
): PcccBlockResolution {
  const usable = availableNames
    .map((name) => ({ name, folded: foldName(name) }))
    .filter((entry) => entry.folded.length > 0 && !entry.name.startsWith('*'))

  const withEvidence = resolvePcccBlocksWithEvidence({
    availableNames: usable.map((e) => e.name),
    legendHints: options.legendHints,
    attributesByBlock: options.attributesByBlock,
    layerByBlock: options.layerByBlock
  })

  const blocks: PcccBlockAssignment = {}
  for (const mapping of withEvidence.mappings) {
    blocks[mapping.deviceType as FireAlarmDeviceType] = mapping.blockName
  }

  return {
    blocks,
    missing: withEvidence.missing,
    available: withEvidence.available
  }
}

/**
 * Compiles one device as a single `blockReference` of the library symbol it resolved to.
 *
 * Deliberately contains no hand-drawn fallback geometry. A detector whose symbol is missing is not
 * drawn as a circle + letter: `planHighwayFireAlarm` reports the unresolved type as a violation and
 * blocks apply, so a plan is never silently decorated with substitute symbols.
 */
export function compilePcccDeviceCadEntities(
  device: FireAlarmDevice,
  options: {
    blockNames?: PcccBlockAssignment
    layerDevices?: string
    layerText?: string
    scale?: number
    /**
     * Drawing units per millimetre, required: label offsets/heights below are
     * physical millimetres and must be scaled by it. No mm default — a caller
     * that does not know the units must not compile labels at all.
     */
    unitsPerMm: number
    /** Override label offset from a Reference Design Profile annotation style (mm). */
    labelOffsetMm?: { dx: number; dy: number }
    /** Block rotation in radians; default 0. */
    rotation?: number
  }
): CadOperation[] {
  const layerDev = options.layerDevices ?? 'FA-DEVICES'
  const layerTxt = options.layerText ?? 'FA-TEXT'
  const scale = options.scale ?? 1.0
  const unitsPerMm = options.unitsPerMm

  const round3 = (v: number) => Math.round(v * 1000) / 1000
  const labelOffset = (mm: number) => mm * unitsPerMm * scale
  const labelDx = options.labelOffsetMm?.dx ?? 350
  const labelDy = options.labelOffsetMm?.dy ?? 350

  const blockName = device.blockName ?? options.blockNames?.[device.type]
  if (!blockName) return []

  const ops: CadOperation[] = [
    {
      op: 'create',
      entity: {
        kind: 'blockReference',
        blockName,
        position: { x: device.x, y: device.y, z: 0 },
        scale: { x: scale, y: scale, z: scale },
        rotation: options.rotation ?? 0,
        layer: layerDev
      }
    }
  ]

  ops.push({
    op: 'create',
    entity: {
      kind: 'text.singleLine',
      text: device.label,
      insertion: {
        x: round3(device.x + labelOffset(labelDx)),
        y: round3(device.y + labelOffset(labelDy)),
        z: 0
      },
      height: round3(labelOffset(250)),
      layer: layerTxt
    }
  })

  return ops
}
