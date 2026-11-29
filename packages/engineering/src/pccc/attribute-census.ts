import { foldName, identifyEquipment, type AttributeHint } from './equipment-identity'
import type { FireAlarmDeviceType } from './fire-alarm-types'
import type { IdentificationConfidence } from '../schemas/reference-design-profile'

/** One block-reference instance contributing attributes to the census. */
export interface AttributeCensusInstance {
  handle?: string
  blockName: string
  layer?: string
  position?: [number, number]
  /** Tag → value from ATTRIB / geometry.attributes / BlockInspect.instanceAttributes. */
  attributes?: Record<string, string> | Array<{ tag: string; value: string }>
  /** Free text on the instance (joined ATTDEF values, cad.scan text field). */
  text?: string
}

export interface BlockAttributeAggregate {
  blockName: string
  instanceCount: number
  /** Unique tag→values seen across instances. */
  attributes: AttributeHint[]
  layers: string[]
  /** Best FA identification using name + aggregated attributes. */
  identification: {
    deviceType: FireAlarmDeviceType | null
    confidence: IdentificationConfidence
    score: number
  }
}

export interface AttributeCensusResult {
  byBlockName: Record<string, BlockAttributeAggregate>
  /** Blocks whose name alone is weak but attributes raise identification. */
  rescuedByAttributes: string[]
  /** Blocks still unidentified after attributes. */
  unresolved: string[]
  instanceCount: number
}

function normalizeAttributes(
  raw: AttributeCensusInstance['attributes']
): AttributeHint[] {
  if (!raw) return []
  if (Array.isArray(raw)) {
    return raw
      .filter((a) => a.tag && a.value)
      .map((a) => ({ tag: String(a.tag), value: String(a.value) }))
  }
  return Object.entries(raw)
    .filter(([, v]) => v != null && String(v).trim() !== '')
    .map(([tag, value]) => ({ tag, value: String(value) }))
}

function mergeHints(into: AttributeHint[], more: AttributeHint[]): void {
  const seen = new Set(into.map((h) => `${foldName(h.tag)}=${foldName(h.value)}`))
  for (const h of more) {
    const key = `${foldName(h.tag)}=${foldName(h.value)}`
    if (seen.has(key)) continue
    seen.add(key)
    into.push(h)
  }
}

/**
 * Aggregate ATTRIB / text from many block-reference instances without requiring a new plugin RPC.
 * Callers feed rows from `cad.scan` (geometry.attributes / text) and optional `block.inspect`
 * `instanceAttributes` — one census, then pass `attributesByBlock` into `resolvePcccBlocks`.
 */
export function censusBlockAttributes(
  instances: readonly AttributeCensusInstance[]
): AttributeCensusResult {
  const map = new Map<
    string,
    {
      blockName: string
      instanceCount: number
      attributes: AttributeHint[]
      layers: Set<string>
    }
  >()

  for (const inst of instances) {
    const name = inst.blockName?.trim()
    if (!name || name.startsWith('*')) continue
    let agg = map.get(name)
    if (!agg) {
      agg = { blockName: name, instanceCount: 0, attributes: [], layers: new Set() }
      map.set(name, agg)
    }
    agg.instanceCount++
    if (inst.layer) agg.layers.add(inst.layer)
    mergeHints(agg.attributes, normalizeAttributes(inst.attributes))
    if (inst.text && inst.text.trim()) {
      mergeHints(agg.attributes, [{ tag: 'TEXT', value: inst.text.trim() }])
    }
  }

  const byBlockName: Record<string, BlockAttributeAggregate> = {}
  const rescuedByAttributes: string[] = []
  const unresolved: string[] = []

  for (const agg of map.values()) {
    const nameOnly = identifyEquipment({ blockName: agg.blockName })
    const withAttrs = identifyEquipment({
      blockName: agg.blockName,
      layer: [...agg.layers][0],
      attributes: agg.attributes
    })
    byBlockName[agg.blockName] = {
      blockName: agg.blockName,
      instanceCount: agg.instanceCount,
      attributes: agg.attributes,
      layers: [...agg.layers],
      identification: {
        deviceType: withAttrs.deviceType,
        confidence: withAttrs.confidence,
        score: withAttrs.score
      }
    }
    if (!nameOnly.deviceType && withAttrs.deviceType) {
      rescuedByAttributes.push(agg.blockName)
    } else if (!withAttrs.deviceType) {
      unresolved.push(agg.blockName)
    }
  }

  return {
    byBlockName,
    rescuedByAttributes,
    unresolved,
    instanceCount: instances.length
  }
}

/** Flatten census into the `attributesByBlock` map `resolvePcccBlocks` accepts. */
export function attributesByBlockFromCensus(
  census: AttributeCensusResult
): Record<string, AttributeHint[]> {
  const out: Record<string, AttributeHint[]> = {}
  for (const [name, agg] of Object.entries(census.byBlockName)) {
    if (agg.attributes.length > 0) out[name] = agg.attributes
  }
  return out
}

/** Flatten census layers for `resolvePcccBlocks` layerByBlock. */
export function layerByBlockFromCensus(
  census: AttributeCensusResult
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, agg] of Object.entries(census.byBlockName)) {
    if (agg.layers[0]) out[name] = agg.layers[0]!
  }
  return out
}
