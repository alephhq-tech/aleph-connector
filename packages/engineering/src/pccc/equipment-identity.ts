import type { FireAlarmDeviceType } from './fire-alarm-types'
import {
  type EquipmentEvidence,
  type IdentificationConfidence,
  type MountingType,
  type SymbolMapping
} from '../schemas/reference-design-profile'

/** Same set as `REQUIRED_PCCC_SYMBOLS` in block-library — kept here to avoid a circular import. */
const ALL_PCCC_DEVICE_TYPES: readonly FireAlarmDeviceType[] = [
  'SMOKE_DETECTOR',
  'HEAT_DETECTOR',
  'MANUAL_CALL_POINT',
  'COMBINATION_ALARM',
  'JUNCTION_BOX',
  'END_OF_LINE_RESISTOR'
]

/**
 * Folded name tokens for each device type (Vietnamese PCCC + English).
 * Earlier token wins. This is ONE evidence source — never the sole authority when
 * legend/attribute/spatial evidence is available.
 */
export const SYMBOL_TOKENS: Record<FireAlarmDeviceType, string[]> = {
  SMOKE_DETECTOR: ['DAU_BAO_KHOI', 'BAO_KHOI', 'SMOKE_DETECTOR', 'SMOKE', 'KHOI'],
  HEAT_DETECTOR: ['DAU_BAO_NHIET', 'BAO_NHIET', 'HEAT_DETECTOR', 'HEAT', 'NHIET'],
  MANUAL_CALL_POINT: ['NUT_NHAN_KHAN_CAP', 'NUT_NHAN', 'CALL_POINT', 'MCP', 'BREAK_GLASS'],
  COMBINATION_ALARM: ['CHUONG_BAO_CHAY', 'COI_DEN', 'COI_BAO', 'HORN_STROBE', 'CHUONG', 'ALARM'],
  JUNCTION_BOX: ['BOX_NOI_DAY', 'HOP_NOI', 'NOI_DAY', 'JUNCTION', 'JB'],
  END_OF_LINE_RESISTOR: ['DIEN_TRO', 'TRO_CUOI', 'EOL', 'RESISTOR']
}

/** Legend / note phrases that imply a device type (folded). */
const LEGEND_PHRASES: Record<FireAlarmDeviceType, string[]> = {
  SMOKE_DETECTOR: ['DAU_BAO_KHOI', 'SMOKE_DETECTOR', 'DETECTOR_KHOI', 'BAO_KHOI'],
  HEAT_DETECTOR: ['DAU_BAO_NHIET', 'HEAT_DETECTOR', 'DETECTOR_NHIET', 'BAO_NHIET'],
  MANUAL_CALL_POINT: ['NUT_NHAN', 'CALL_POINT', 'MCP', 'BAM_KHAN'],
  COMBINATION_ALARM: ['CHUONG_BAO', 'COI_DEN', 'HORN', 'STROBE', 'BAO_DONG'],
  JUNCTION_BOX: ['HOP_NOI', 'BOX_NOI', 'JUNCTION_BOX', 'HOP_KY_THUAT'],
  END_OF_LINE_RESISTOR: ['DIEN_TRO_CUOI', 'EOL', 'END_OF_LINE', 'TRO_CUOI_TUYEN']
}

/** Negative tokens that disqualify a keyword hit (e.g. ALARM VALVE ≠ combination alarm). */
const NEGATIVE_TOKENS: Partial<Record<FireAlarmDeviceType, string[]>> = {
  COMBINATION_ALARM: ['VALVE', 'VAN_', 'PANEL', 'FACP', 'CONTROL', 'EXHAUST', 'FAN', 'QUAT'],
  SMOKE_DETECTOR: ['EXHAUST', 'FAN', 'QUAT', 'HUT_KHOI', 'DAMPER'],
  HEAT_DETECTOR: ['EXHAUST', 'FAN', 'HEATER', 'MAY_SUOI'],
  JUNCTION_BOX: ['ELECTRICAL_PANEL', 'TU_DIEN']
}

const DEFAULT_MOUNTING: Record<FireAlarmDeviceType, MountingType> = {
  SMOKE_DETECTOR: 'ceiling',
  HEAT_DETECTOR: 'ceiling',
  MANUAL_CALL_POINT: 'wall',
  COMBINATION_ALARM: 'wall',
  JUNCTION_BOX: 'wall',
  END_OF_LINE_RESISTOR: 'wall'
}

export function foldName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'D')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export interface LegendHint {
  /** Folded legend label text. */
  foldedLabel: string
  /** Optional block name tied to this legend row. */
  blockName?: string
  rawLabel: string
}

export interface AttributeHint {
  tag: string
  value: string
}

export interface SpatialHint {
  /** Near a stair/egress door. */
  nearStairDoor?: boolean
  /** Inside a parking/garage-like space name. */
  inParkingSpace?: boolean
  /** On or near a wall (vs room interior). */
  nearWall?: boolean
}

export interface IdentifyEquipmentInput {
  blockName: string
  layer?: string
  attributes?: AttributeHint[]
  legendHints?: LegendHint[]
  spatial?: SpatialHint
  /** Restrict candidates; defaults to all required PCCC symbols. */
  candidates?: readonly FireAlarmDeviceType[]
}

export interface EquipmentIdentification {
  deviceType: FireAlarmDeviceType | null
  confidence: IdentificationConfidence
  evidence: EquipmentEvidence[]
  mountingType: MountingType
  /** Score used for ranking; not a probability. */
  score: number
}

function hasNegative(folded: string, deviceType: FireAlarmDeviceType): boolean {
  const negatives = NEGATIVE_TOKENS[deviceType] ?? []
  return negatives.some((n) => folded.includes(n))
}

function scoreTokenMatch(
  folded: string,
  deviceType: FireAlarmDeviceType
): { score: number; evidence: EquipmentEvidence | null } {
  if (hasNegative(folded, deviceType)) {
    return {
      score: -1,
      evidence: {
        kind: 'block_name_token',
        detail: `negative token disqualified ${deviceType} for "${folded}"`,
        weight: 0
      }
    }
  }
  const tokens = SYMBOL_TOKENS[deviceType]
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (!folded.includes(token)) continue
    // Prefer longer / earlier tokens; bare ALARM is weak. Base 0.55 so a specific
    // Vietnamese token (DAU_BAO_KHOI, HOP_NOI, DIEN_TRO) clears the resolve threshold alone.
    const specificity = Math.min(1, token.length / 10)
    const rankBoost = 1 - i * 0.08
    const score = 0.55 * specificity * rankBoost
    return {
      score,
      evidence: {
        kind: 'block_name_token',
        detail: `block name matches token "${token}"`,
        weight: Math.min(0.9, score + 0.15)
      }
    }
  }
  return { score: 0, evidence: null }
}

function scoreLegend(
  blockName: string,
  foldedBlock: string,
  deviceType: FireAlarmDeviceType,
  hints: LegendHint[] | undefined
): { score: number; evidence: EquipmentEvidence[] } {
  if (!hints || hints.length === 0) return { score: 0, evidence: [] }
  const evidence: EquipmentEvidence[] = []
  let score = 0
  const phrases = LEGEND_PHRASES[deviceType]
  for (const hint of hints) {
    if (hint.blockName && foldName(hint.blockName) === foldedBlock) {
      for (const phrase of phrases) {
        if (hint.foldedLabel.includes(phrase)) {
          score += 0.55
          evidence.push({
            kind: 'legend_entry',
            detail: `legend "${hint.rawLabel}" maps block "${blockName}" → ${deviceType}`,
            weight: 0.85
          })
          break
        }
      }
    } else {
      // Legend row without an explicit block: still boost if label strongly matches and
      // the block name also weakly matches the same family.
      for (const phrase of phrases) {
        if (hint.foldedLabel.includes(phrase) && foldedBlock.includes(phrase.split('_')[0]!)) {
          score += 0.25
          evidence.push({
            kind: 'legend_entry',
            detail: `legend "${hint.rawLabel}" consistent with ${deviceType}`,
            weight: 0.55
          })
          break
        }
      }
    }
  }
  return { score, evidence }
}

function scoreAttributes(
  deviceType: FireAlarmDeviceType,
  attributes: AttributeHint[] | undefined
): { score: number; evidence: EquipmentEvidence[] } {
  if (!attributes || attributes.length === 0) return { score: 0, evidence: [] }
  const evidence: EquipmentEvidence[] = []
  let score = 0
  const phrases = LEGEND_PHRASES[deviceType]
  for (const attr of attributes) {
    const folded = foldName(`${attr.tag}_${attr.value}`)
    for (const phrase of phrases) {
      if (folded.includes(phrase)) {
        score += 0.4
        evidence.push({
          kind: 'block_attribute',
          detail: `attribute ${attr.tag}="${attr.value}" matches ${deviceType}`,
          weight: 0.7
        })
        break
      }
    }
  }
  return { score, evidence }
}

function scoreLayer(
  deviceType: FireAlarmDeviceType,
  layer: string | undefined
): { score: number; evidence: EquipmentEvidence | null } {
  if (!layer) return { score: 0, evidence: null }
  const folded = foldName(layer)
  if (!folded.includes('PCCC') && !folded.includes('FA') && !folded.includes('FIRE') && !folded.includes('BAO_CHAY')) {
    return { score: 0, evidence: null }
  }
  const phrases = LEGEND_PHRASES[deviceType]
  for (const phrase of phrases) {
    if (folded.includes(phrase)) {
      return {
        score: 0.2,
        evidence: {
          kind: 'layer_semantics',
          detail: `layer "${layer}" suggests ${deviceType}`,
          weight: 0.45
        }
      }
    }
  }
  // Generic PCCC layer — weak positive for any fire-alarm type.
  return {
    score: 0.05,
    evidence: {
      kind: 'layer_semantics',
      detail: `layer "${layer}" is fire-alarm related`,
      weight: 0.2
    }
  }
}

function scoreSpatial(
  deviceType: FireAlarmDeviceType,
  spatial: SpatialHint | undefined
): { score: number; evidence: EquipmentEvidence[] } {
  if (!spatial) return { score: 0, evidence: [] }
  const evidence: EquipmentEvidence[] = []
  let score = 0
  if (spatial.nearStairDoor && (deviceType === 'MANUAL_CALL_POINT' || deviceType === 'COMBINATION_ALARM')) {
    score += 0.3
    evidence.push({
      kind: 'spatial_context',
      detail: `${deviceType} commonly mounted at stair egress`,
      weight: 0.6
    })
  }
  if (spatial.inParkingSpace && deviceType === 'HEAT_DETECTOR') {
    score += 0.15
    evidence.push({
      kind: 'spatial_context',
      detail: 'parking/garage occupancy favors heat detectors',
      weight: 0.4
    })
  }
  if (spatial.nearWall && (deviceType === 'MANUAL_CALL_POINT' || deviceType === 'COMBINATION_ALARM' || deviceType === 'JUNCTION_BOX')) {
    score += 0.1
    evidence.push({
      kind: 'spatial_context',
      detail: 'wall-adjacent placement matches wall-mounted device',
      weight: 0.35
    })
  }
  return { score, evidence }
}

function confidenceFromScore(score: number, evidenceCount: number): IdentificationConfidence {
  if (score >= 0.75 && evidenceCount >= 2) return 'high'
  if (score >= 0.45) return 'medium'
  if (score >= 0.25) return 'low'
  return 'unknown'
}

/**
 * Multi-evidence equipment identification. Keyword match alone can return a candidate, but
 * high confidence requires legend, attribute, or spatial corroboration (or a very specific token).
 */
export function identifyEquipment(input: IdentifyEquipmentInput): EquipmentIdentification {
  const folded = foldName(input.blockName)
  const candidates = input.candidates ?? ALL_PCCC_DEVICE_TYPES
  let best: EquipmentIdentification = {
    deviceType: null,
    confidence: 'unknown',
    evidence: [],
    mountingType: 'unknown',
    score: 0
  }

  for (const deviceType of candidates) {
    const evidence: EquipmentEvidence[] = []
    let score = 0

    const token = scoreTokenMatch(folded, deviceType)
    if (token.score < 0) continue
    if (token.evidence) {
      score += token.score
      evidence.push(token.evidence)
    }

    const legend = scoreLegend(input.blockName, folded, deviceType, input.legendHints)
    score += legend.score
    evidence.push(...legend.evidence)

    const attrs = scoreAttributes(deviceType, input.attributes)
    score += attrs.score
    evidence.push(...attrs.evidence)

    const layer = scoreLayer(deviceType, input.layer)
    if (layer.evidence) {
      score += layer.score
      evidence.push(layer.evidence)
    }

    const spatial = scoreSpatial(deviceType, input.spatial)
    score += spatial.score
    evidence.push(...spatial.evidence)

    if (score > best.score) {
      best = {
        deviceType,
        confidence: confidenceFromScore(score, evidence.length),
        evidence,
        mountingType: DEFAULT_MOUNTING[deviceType],
        score
      }
    }
  }

  // Specific long token without corroboration → medium, not high.
  if (best.deviceType && best.confidence === 'high' && best.evidence.every((e) => e.kind === 'block_name_token')) {
    best = { ...best, confidence: 'medium' }
  }

  return best
}

export interface ResolveBlocksWithEvidenceInput {
  availableNames: readonly string[]
  legendHints?: LegendHint[]
  /** Optional per-block attribute map keyed by exact block name. */
  attributesByBlock?: Record<string, AttributeHint[]>
  /** Optional per-block layer. */
  layerByBlock?: Record<string, string>
}

export interface BlockResolutionWithEvidence {
  mappings: SymbolMapping[]
  missing: FireAlarmDeviceType[]
  available: string[]
}

/**
 * Resolve each required PCCC device type to a block name using multi-evidence identity.
 * Prefer high-confidence legend-backed matches; fall back to best token match.
 */
export function resolvePcccBlocksWithEvidence(
  input: ResolveBlocksWithEvidenceInput
): BlockResolutionWithEvidence {
  const usable = input.availableNames.filter((n) => n.length > 0 && !n.startsWith('*'))
  const claimed = new Set<string>()
  const mappings: SymbolMapping[] = []
  const missing: FireAlarmDeviceType[] = []

  // First pass: types with legend-backed block ties.
  for (const deviceType of ALL_PCCC_DEVICE_TYPES) {
    let bestName: string | null = null
    let bestId: EquipmentIdentification | null = null
    for (const name of usable) {
      if (claimed.has(name)) continue
      const id = identifyEquipment({
        blockName: name,
        layer: input.layerByBlock?.[name],
        attributes: input.attributesByBlock?.[name],
        legendHints: input.legendHints,
        candidates: [deviceType]
      })
      if (!id.deviceType) continue
      if (!bestId || id.score > bestId.score) {
        bestId = id
        bestName = name
      }
    }
    if (bestName && bestId && bestId.score >= 0.2) {
      claimed.add(bestName)
      mappings.push({
        deviceType,
        blockName: bestName,
        confidence: bestId.confidence,
        evidence: bestId.evidence,
        mountingType: bestId.mountingType
      })
    } else {
      missing.push(deviceType)
    }
  }

  return { mappings, missing, available: usable }
}
