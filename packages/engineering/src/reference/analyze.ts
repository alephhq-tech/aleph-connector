import {
  ReferenceDesignProfileSchema,
  type ReferenceDesignProfile,
  type LegendEntry,
  type PlacementPattern,
  type LayerStandard,
  type IdentificationConfidence,
  PCCC_PROFILE_DEVICE_TYPES
} from '../schemas/reference-design-profile'
import {
  foldName,
  resolvePcccBlocksWithEvidence,
  type LegendHint
} from '../pccc/equipment-identity'
import {
  censusBlockAttributes,
  attributesByBlockFromCensus,
  layerByBlockFromCensus
} from '../pccc/attribute-census'
import type { FireAlarmDeviceType } from '../pccc/fire-alarm-types'

/** Minimal CAD inventory the analyzer needs — produced by MCP from block.list + entity scans. */
export interface ReferenceDrawingInventory {
  documentName: string
  documentPath?: string
  revision?: string
  /** Block definition names from block.list. */
  blockNames: string[]
  /** Text entities that may form a legend or notes (model or paper space). */
  texts?: Array<{
    handle?: string
    text: string
    position?: [number, number]
    height?: number
    layer?: string
  }>
  /** Sample block references in the drawing (instances), for placement patterns. */
  blockReferences?: Array<{
    handle?: string
    blockName: string
    position: [number, number]
    layer?: string
    rotationDeg?: number
    attributes?: Record<string, string> | Array<{ tag: string; value: string }>
  }>
  /** Known openings (doors) for spatial placement relative-to analysis. */
  openings?: Array<{
    position: [number, number]
    type?: 'door' | 'window' | 'opening'
  }>
  layers?: Array<{
    name: string
    color?: number | string
    linetype?: string
  }>
}

export interface AnalyzeReferenceOptions {
  profileId?: string
  discipline?: ReferenceDesignProfile['discipline']
  now?: number
}

const LEGEND_LAYER_HINT = /LEGEND|CHU_GIAI|KY_HIEU|BANG_KY|SYMBOL/i
const NOTE_HINT = /GHI_CHU|NOTE|TCVN|QCVN|7568|7336|3890/i

function parseLegendEntries(
  inventory: ReferenceDrawingInventory
): { entries: LegendEntry[]; hints: LegendHint[] } {
  const entries: LegendEntry[] = []
  const hints: LegendHint[] = []
  const texts = inventory.texts ?? []
  let idx = 0
  for (const t of texts) {
    const raw = t.text.trim()
    if (raw.length < 2 || raw.length > 120) continue
    const folded = foldName(raw)
    const onLegendLayer = t.layer ? LEGEND_LAYER_HINT.test(foldName(t.layer)) : false
    // Keep short technical labels; skip pure coordinates / sheet numbers.
    if (!onLegendLayer && !/[A-Za-zÀ-ỹ]{3,}/.test(raw)) continue
    if (/^\d+([.,]\d+)?$/.test(raw)) continue

    // Try to bind a nearby block name mentioned in the same text.
    let blockName: string | undefined
    for (const name of inventory.blockNames) {
      if (folded.includes(foldName(name)) || foldName(name).includes(folded.slice(0, 12))) {
        blockName = name
        break
      }
    }

    const id = `legend_${++idx}`
    const hint: LegendHint = { foldedLabel: folded, rawLabel: raw, ...(blockName && { blockName }) }
    hints.push(hint)
    entries.push({
      id,
      label: raw,
      ...(blockName && { blockName }),
      evidence: [
        {
          kind: 'legend_entry',
          detail: onLegendLayer
            ? `text on legend-like layer "${t.layer}"`
            : 'candidate legend/note text',
          weight: onLegendLayer ? 0.7 : 0.35
        }
      ]
    })
  }
  return { entries, hints }
}

function deriveLayerStandards(inventory: ReferenceDrawingInventory): LayerStandard[] {
  const standards: LayerStandard[] = []
  for (const layer of inventory.layers ?? []) {
    const folded = foldName(layer.name)
    let role: string | null = null
    if (/FA_?DEVICE|PCCC.*DEVICE|BAO_CHAY/.test(folded)) role = 'devices'
    else if (/FA_?WIR|PCCC.*WIRE|DAY_TIN_HIEU/.test(folded)) role = 'signal_wiring'
    else if (/FA_?TEXT|PCCC.*TEXT|GHI_CHU/.test(folded)) role = 'annotation'
    else if (/FA_?POWER|NGUON/.test(folded)) role = 'power'
    else if (LEGEND_LAYER_HINT.test(folded)) role = 'legend'
    if (!role) continue
    standards.push({
      role,
      layerName: layer.name,
      ...(layer.color !== undefined && { color: layer.color }),
      ...(layer.linetype !== undefined && { linetype: layer.linetype })
    })
  }
  return standards
}

function derivePlacementPatterns(
  inventory: ReferenceDrawingInventory,
  deviceByBlock: Map<string, FireAlarmDeviceType>
): PlacementPattern[] {
  const openings = inventory.openings ?? []
  const refs = inventory.blockReferences ?? []
  const byType = new Map<string, PlacementPattern>()

  for (const ref of refs) {
    const deviceType = deviceByBlock.get(ref.blockName)
    if (!deviceType) continue
    let existing = byType.get(deviceType)
    if (!existing) {
      existing = {
        deviceType,
        mountingType:
          deviceType === 'SMOKE_DETECTOR' || deviceType === 'HEAT_DETECTOR' ? 'ceiling' : 'wall',
        sampleCount: 0,
        evidence: []
      }
      byType.set(deviceType, existing)
    }
    existing.sampleCount++

    if (
      (deviceType === 'MANUAL_CALL_POINT' || deviceType === 'COMBINATION_ALARM') &&
      openings.length > 0
    ) {
      let nearest = Infinity
      for (const op of openings) {
        const dx = ref.position[0] - op.position[0]
        const dy = ref.position[1] - op.position[1]
        nearest = Math.min(nearest, Math.hypot(dx, dy))
      }
      if (nearest < 2500) {
        existing.relativeTo = 'beside_stair_door'
        existing.typicalOffsetMm = {
          ...(existing.typicalOffsetMm ?? {}),
          alongWall: Math.round(nearest)
        }
        existing.evidence = [
          ...existing.evidence,
          {
            kind: 'spatial_context',
            detail: `instance within ${Math.round(nearest)} drawing units of an opening`,
            weight: 0.55
          }
        ]
      }
    }
  }

  return [...byType.values()]
}

function deriveAnnotationStyle(
  inventory: ReferenceDrawingInventory
): ReferenceDesignProfile['annotationStyle'] {
  const texts = (inventory.texts ?? []).filter((t) => t.height && t.height > 0)
  if (texts.length === 0) return undefined
  const heights = texts.map((t) => t.height!).sort((a, b) => a - b)
  const mid = heights[Math.floor(heights.length / 2)]!
  return {
    textHeightMm: mid,
    labelOffsetMm: { dx: 350, dy: 350 },
    avoidCollision: false
  }
}

function collectNotes(inventory: ReferenceDrawingInventory): string[] {
  const notes: string[] = []
  for (const t of inventory.texts ?? []) {
    const folded = foldName(t.text)
    if (NOTE_HINT.test(folded) && t.text.trim().length >= 8 && t.text.trim().length <= 200) {
      notes.push(t.text.trim())
    }
  }
  return [...new Set(notes)].slice(0, 40)
}

function overallConfidence(
  mapped: number,
  required: number,
  legendCount: number
): IdentificationConfidence {
  if (mapped === 0) return 'unknown'
  if (mapped >= required && legendCount > 0) return 'high'
  if (mapped >= Math.ceil(required * 0.5)) return 'medium'
  return 'low'
}

/**
 * Pure Reference Drawing Analyzer: turns a CAD inventory into a ReferenceDesignProfile.
 * Does not open AutoCAD — the MCP tool gathers inventory and calls this.
 */
export function analyzeReferenceDrawing(
  inventory: ReferenceDrawingInventory,
  options: AnalyzeReferenceOptions = {}
): ReferenceDesignProfile {
  const { entries, hints } = parseLegendEntries(inventory)

  const census = censusBlockAttributes(
    (inventory.blockReferences ?? []).map((ref) => ({
      handle: ref.handle,
      blockName: ref.blockName,
      layer: ref.layer,
      position: ref.position,
      attributes: ref.attributes
    }))
  )
  const attributesByBlock = attributesByBlockFromCensus(census)
  const layerByBlock = {
    ...layerByBlockFromCensus(census)
  }
  for (const ref of inventory.blockReferences ?? []) {
    if (ref.layer && !layerByBlock[ref.blockName]) layerByBlock[ref.blockName] = ref.layer
  }

  const resolved = resolvePcccBlocksWithEvidence({
    availableNames: inventory.blockNames,
    legendHints: hints,
    attributesByBlock,
    layerByBlock
  })

  // Enrich legend entries with resolved device types when block names match.
  const blockToType = new Map(resolved.mappings.map((m) => [m.blockName, m.deviceType]))
  for (const entry of entries) {
    if (entry.blockName && blockToType.has(entry.blockName)) {
      entry.deviceType = blockToType.get(entry.blockName)
    } else {
      // Phrase-only: attach deviceType from mapping evidence when label matches a mapped type's tokens.
      for (const m of resolved.mappings) {
        if (foldName(entry.label).includes(foldName(m.deviceType).slice(0, 8))) {
          entry.deviceType = m.deviceType
          break
        }
      }
    }
  }

  const deviceByBlock = new Map<string, FireAlarmDeviceType>()
  for (const m of resolved.mappings) {
    deviceByBlock.set(m.blockName, m.deviceType as FireAlarmDeviceType)
  }

  const placementPatterns = derivePlacementPatterns(inventory, deviceByBlock)
  const layerStandards = deriveLayerStandards(inventory)
  const annotationStyle = deriveAnnotationStyle(inventory)
  const engineeringNotes = collectNotes(inventory)

  const unresolved = [
    ...resolved.missing.map((t) => `symbol:${t}`),
    ...(entries.length === 0 ? ['legend:none_detected'] : [])
  ]

  const id =
    options.profileId ??
    `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

  return ReferenceDesignProfileSchema.parse({
    id,
    sourceDocument: inventory.documentName,
    ...(inventory.documentPath && { sourcePath: inventory.documentPath }),
    ...(inventory.revision && { sourceRevision: inventory.revision }),
    discipline: options.discipline ?? 'pccc',
    analyzedAt: options.now ?? Date.now(),
    symbolMappings: resolved.mappings,
    legend: entries,
    placementPatterns,
    layerStandards,
    ...(annotationStyle && { annotationStyle }),
    circuitPattern: {
      topology: 'unknown',
      hasEndOfLineResistor: resolved.mappings.some((m) => m.deviceType === 'END_OF_LINE_RESISTOR'),
      evidence: []
    },
    unresolved,
    engineeringNotes,
    confidence: overallConfidence(
      resolved.mappings.length,
      PCCC_PROFILE_DEVICE_TYPES.length,
      entries.length
    )
  })
}

export interface CompareReferenceResult {
  profileId: string
  targetDocument: string
  /** Device types present in both profile and target. */
  matched: Array<{ deviceType: string; profileBlock: string; targetBlock: string }>
  /** In profile but missing (or differently named) in target. */
  missingInTarget: Array<{ deviceType: string; profileBlock: string }>
  /** Target blocks that look like PCCC but are not in the profile map. */
  extraInTarget: string[]
  /** Whether presentation transfer is advisable. */
  transferable: boolean
  notes: string[]
}

/**
 * Compare a reference profile's symbol map against block names available in the target drawing.
 */
export function compareReferenceToTarget(
  profile: ReferenceDesignProfile,
  target: { documentName: string; blockNames: string[] }
): CompareReferenceResult {
  const targetSet = new Set(target.blockNames.map((n) => n))
  const targetFolded = target.blockNames.map((n) => ({ name: n, folded: foldName(n) }))
  const matched: CompareReferenceResult['matched'] = []
  const missingInTarget: CompareReferenceResult['missingInTarget'] = []

  for (const m of profile.symbolMappings) {
    if (targetSet.has(m.blockName)) {
      matched.push({
        deviceType: m.deviceType,
        profileBlock: m.blockName,
        targetBlock: m.blockName
      })
      continue
    }
    // Same folded token family present under another name?
    const foldedProfile = foldName(m.blockName)
    const alt = targetFolded.find(
      (t) => t.folded.includes(foldedProfile.slice(0, 10)) || foldedProfile.includes(t.folded.slice(0, 10))
    )
    if (alt) {
      matched.push({
        deviceType: m.deviceType,
        profileBlock: m.blockName,
        targetBlock: alt.name
      })
    } else {
      missingInTarget.push({ deviceType: m.deviceType, profileBlock: m.blockName })
    }
  }

  const mappedBlocks = new Set(profile.symbolMappings.map((m) => m.blockName))
  const extraInTarget = target.blockNames.filter((n) => {
    if (mappedBlocks.has(n)) return false
    const id = resolvePcccBlocksWithEvidence({ availableNames: [n] })
    return id.mappings.length > 0
  })

  const notes: string[] = []
  if (profile.confidence === 'low' || profile.confidence === 'unknown') {
    notes.push('Reference profile confidence is low — treat symbol transfer as provisional.')
  }
  if (missingInTarget.length > 0) {
    notes.push(
      `Target is missing ${missingInTarget.length} profile symbol(s); import from reference or catalog before drawing.`
    )
  }
  notes.push(
    'Presentation standards (symbols, layers, annotation) may transfer; occupancy/zone rules must follow the target design basis.'
  )

  return {
    profileId: profile.id,
    targetDocument: target.documentName,
    matched,
    missingInTarget,
    extraInTarget,
    transferable: matched.length > 0 && profile.confidence !== 'unknown',
    notes
  }
}
