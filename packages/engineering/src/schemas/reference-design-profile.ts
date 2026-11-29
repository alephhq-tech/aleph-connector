import { z } from 'zod'
import type { FireAlarmDeviceType } from '../pccc/fire-alarm-types'

/**
 * Evidence kinds used when identifying a CAD block or mapping it to a device type.
 * Keyword-only match is the weakest signal; legend + attributes + spatial context raise confidence.
 */
export const EquipmentEvidenceKindSchema = z.enum([
  'block_name_token',
  'legend_entry',
  'block_attribute',
  'layer_semantics',
  'spatial_context',
  'block_definition_geometry',
  'connected_circuit',
  'caller_override'
])
export type EquipmentEvidenceKind = z.infer<typeof EquipmentEvidenceKindSchema>

export const EquipmentEvidenceSchema = z.object({
  kind: EquipmentEvidenceKindSchema,
  detail: z.string(),
  weight: z.number().min(0).max(1).default(0.5)
})
export type EquipmentEvidence = z.infer<typeof EquipmentEvidenceSchema>

export const IdentificationConfidenceSchema = z.enum(['high', 'medium', 'low', 'unknown'])
export type IdentificationConfidence = z.infer<typeof IdentificationConfidenceSchema>

export const MountingTypeSchema = z.enum(['ceiling', 'wall', 'floor', 'unknown'])
export type MountingType = z.infer<typeof MountingTypeSchema>

/** One row from a drawing legend / bảng ký hiệu. */
export const LegendEntrySchema = z.object({
  id: z.string(),
  /** Human-readable device name as written on the sheet (e.g. "Đầu báo khói"). */
  label: z.string(),
  /** Block definition name when the legend ties to one; empty when only text/geometry. */
  blockName: z.string().optional(),
  /** Canonical device type when resolved; absent when the row could not be classified. */
  deviceType: z.string().optional(),
  evidence: z.array(EquipmentEvidenceSchema).default([])
})
export type LegendEntry = z.infer<typeof LegendEntrySchema>

/** How a device type is typically placed in the reference drawing. */
export const PlacementPatternSchema = z.object({
  deviceType: z.string(),
  mountingType: MountingTypeSchema.default('unknown'),
  /** e.g. "beside_stair_door", "ceiling_grid", "near_egress" */
  relativeTo: z.string().optional(),
  /** Observed median offset from the related anchor, in drawing mm when known. */
  typicalOffsetMm: z
    .object({
      alongWall: z.number().optional(),
      perpendicular: z.number().optional(),
      labelDx: z.number().optional(),
      labelDy: z.number().optional()
    })
    .optional(),
  sampleCount: z.number().int().nonnegative().default(0),
  evidence: z.array(EquipmentEvidenceSchema).default([])
})
export type PlacementPattern = z.infer<typeof PlacementPatternSchema>

export const LayerStandardSchema = z.object({
  role: z.string(),
  layerName: z.string(),
  color: z.union([z.number(), z.string()]).optional(),
  linetype: z.string().optional()
})
export type LayerStandard = z.infer<typeof LayerStandardSchema>

export const AnnotationStyleSchema = z.object({
  labelOffsetMm: z
    .object({
      dx: z.number(),
      dy: z.number()
    })
    .optional(),
  textHeightMm: z.number().optional(),
  textStyle: z.string().optional(),
  avoidCollision: z.boolean().default(false)
})
export type AnnotationStyle = z.infer<typeof AnnotationStyleSchema>

export const CircuitPatternSchema = z.object({
  /** e.g. "daisy_chain", "class_a_loop", "unknown" */
  topology: z.string().default('unknown'),
  hasEndOfLineResistor: z.boolean().optional(),
  signalLayer: z.string().optional(),
  powerLayer: z.string().optional(),
  evidence: z.array(EquipmentEvidenceSchema).default([])
})
export type CircuitPattern = z.infer<typeof CircuitPatternSchema>

/** Resolved block assignment for one device type, with provenance. */
export const SymbolMappingSchema = z.object({
  deviceType: z.string(),
  blockName: z.string(),
  confidence: IdentificationConfidenceSchema.default('medium'),
  evidence: z.array(EquipmentEvidenceSchema).default([]),
  mountingType: MountingTypeSchema.default('unknown')
})
export type SymbolMapping = z.infer<typeof SymbolMappingSchema>

/**
 * Compact, revision-bound extract of a reference technical drawing's design method —
 * symbols, legend, placement habits, layers, annotation — NOT a full DWG clone.
 *
 * Presentation standards (layers, annotation, symbol library) may transfer across projects;
 * engineering rules (zone splits, detector type by occupancy) must still be checked against
 * the target building's design basis.
 */
export const ReferenceDesignProfileSchema = z.object({
  id: z.string(),
  sourceDocument: z.string(),
  sourcePath: z.string().optional(),
  sourceRevision: z.string().optional(),
  discipline: z.enum(['pccc', 'architecture', 'structural', 'mep', 'civil', 'general']).default('pccc'),
  analyzedAt: z.number().default(() => Date.now()),
  symbolMappings: z.array(SymbolMappingSchema).default([]),
  legend: z.array(LegendEntrySchema).default([]),
  placementPatterns: z.array(PlacementPatternSchema).default([]),
  layerStandards: z.array(LayerStandardSchema).default([]),
  annotationStyle: AnnotationStyleSchema.optional(),
  circuitPattern: CircuitPatternSchema.optional(),
  /** Device types or concerns that could not be resolved from the reference. */
  unresolved: z.array(z.string()).default([]),
  /** Free-text engineering notes scraped from the sheet (non-authoritative). */
  engineeringNotes: z.array(z.string()).default([]),
  /** Overall confidence that this profile is usable for symbol/presentation transfer. */
  confidence: IdentificationConfidenceSchema.default('medium')
})
export type ReferenceDesignProfile = z.infer<typeof ReferenceDesignProfileSchema>

/** Fire-alarm device types the profile is expected to cover when discipline is pccc. */
export const PCCC_PROFILE_DEVICE_TYPES: readonly FireAlarmDeviceType[] = [
  'SMOKE_DETECTOR',
  'HEAT_DETECTOR',
  'MANUAL_CALL_POINT',
  'COMBINATION_ALARM',
  'JUNCTION_BOX',
  'END_OF_LINE_RESISTOR'
] as const
