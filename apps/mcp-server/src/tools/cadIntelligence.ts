import type { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod/v4'
import { RpcMethod } from '@aleph-connector/cad-protocol'
import {
  analyzeReferenceDrawing,
  compareReferenceToTarget,
  extractSemanticModel,
  censusBlockAttributes,
  attributesByBlockFromCensus,
  layerByBlockFromCensus,
  resolvePcccBlocks,
  type RawCadEntity,
  type ReferenceDrawingInventory,
  type ReferenceDesignProfile,
  type AttributeCensusInstance
} from '@aleph-connector/engineering'
import type { BridgeClient } from '../bridge/BridgeClient.js'
import { withInstance } from './instanceScope.js'
import { portableInputSchema } from './portableSchema.js'
import { documentName, instanceId, literalValues } from './shared.js'
import { textResult } from './textResult.js'
import {
  getReferenceProfile,
  listReferenceProfiles,
  rememberReferenceProfile
} from './referenceProfileStore.js'

const DRAWING_OPEN_TIMEOUT_MS = 60_000
const SCAN_PAGE = 200
const SCAN_MAX_PAGES = 8
/** Max distinct block names to deepen via block.inspect when scan attributes are thin. */
const ATTR_INSPECT_CAP = 24

/**
 * CAD Intelligence — read-only understanding of target and reference drawings.
 *
 * Complements `drawing.inspect_floorplan` (room refs) and `pccc_*` overlays (draw):
 * this tool builds a SemanticModel / ReferenceDesignProfile so the agent designs from
 * evidence rather than keyword guesses.
 */
const inputSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('understand'),
    documentName,
    instanceId,
    /**
     * When true, page cad.scan for blockReferences/polylines/texts (bounded) to enrich the
     * semantic model. Default true.
     */
    scanGeometry: z.boolean().optional()
  }),
  z.object({
    operation: z.literal('analyze_reference'),
    /**
     * Absolute path to a reference DWG. Opened read-only, analyzed, then closed.
     * Prefer this when the reference is not already a tab.
     */
    path: z.string().min(1).optional(),
    /** Already-open tab name — used when `path` is omitted. */
    documentName,
    instanceId,
    discipline: z
      .enum(['pccc', 'architecture', 'structural', 'mep', 'civil', 'general'])
      .optional()
  }),
  z.object({
    operation: z.literal('compare'),
    profileId: z.string().min(1).describe('profileId from a prior analyze_reference call.'),
    documentName,
    instanceId
  }),
  z.object({
    operation: z.literal('list_profiles'),
    instanceId
  }),
  z.object({
    operation: z.literal('get_profile'),
    profileId: z.string().min(1),
    instanceId
  }),
  z.object({
    operation: z.literal('attribute_census'),
    documentName,
    instanceId,
    /**
     * When true (default), deepen up to 24 weakly-identified block names with
     * block.inspect { includeContents: true } to read instance ATTRIB in WCS.
     */
    deepenInspect: z.boolean().optional()
  })
])

function compactSemantic(model: ReturnType<typeof extractSemanticModel>) {
  return {
    documentName: model.documentName,
    rooms: model.rooms.map((r) => ({
      id: r.id,
      name: r.name,
      usage: r.usage,
      areaM2: r.areaM2,
      isProtected: r.isProtected,
      boundarySource: r.boundarySource
    })),
    openings: model.openings.map((o) => ({
      handle: o.handle,
      type: o.type,
      location: o.location,
      width: o.width,
      connectsRooms: o.connectsRooms
    })),
    equipment: model.equipment.map((e) => ({
      handle: e.handle,
      type: e.type,
      blockName: e.blockName,
      category: e.category,
      mountingType: e.mountingType,
      position: e.position,
      layer: e.layer,
      spaceId: e.spaceId,
      nearbyOpening: e.nearbyOpening,
      confidence: e.confidence,
      evidence: e.evidence
    })),
    walls: model.walls.length,
    protectedRegions: model.protectedRegions.length,
    excludedRegions: model.excludedRegions.length,
    relationships: model.relationships.length,
    unclassifiedHandles: model.unclassifiedHandles.length,
    analyzedAt: model.analyzedAt
  }
}

async function listAllBlockNames(bridge: BridgeClient, doc: string | undefined): Promise<string[]> {
  const result = await bridge.request(RpcMethod.BlockList, { documentName: doc })
  return result.blocks.map((b) => b.name)
}

async function scanEntities(
  bridge: BridgeClient,
  doc: string | undefined
): Promise<RawCadEntity[]> {
  const entities: RawCadEntity[] = []
  let offset = 0
  for (let page = 0; page < SCAN_MAX_PAGES; page++) {
    const res = await bridge.request(RpcMethod.CadScan, {
      documentName: doc,
      offset,
      limit: SCAN_PAGE,
      detail: 'full'
    })
    for (const row of res.entities) {
      const geom = { ...(row.geometry ?? {}) } as Record<string, unknown>
      if (row.blockName) {
        geom.name = row.blockName
        geom.blockName = row.blockName
      }
      if (row.text) geom.text = row.text
      // Promote common attribute shapes from full geometry onto a stable key.
      if (!geom.attributes && geom.attribs && typeof geom.attribs === 'object') {
        geom.attributes = geom.attribs
      }
      entities.push({
        handle: row.handle,
        kind: row.kind,
        layer: row.layer,
        bounds: row.bounds,
        geometry: geom
      })
    }
    if (!res.hasMore) break
    offset += res.entities.length
    if (res.entities.length === 0) break
  }
  return entities
}

interface SummaryLike {
  name: string
  path: string | null
  revision?: string
  layers: Array<{ name: string; count: number }>
  texts: Array<{ text: string; layer: string; block?: string }>
  blockTexts: Array<{ text: string; layer: string; block?: string }>
}

function inventoryFromSummary(
  summary: SummaryLike,
  blockNames: string[],
  scanned: RawCadEntity[]
): ReferenceDrawingInventory {
  const texts = [
    ...summary.texts.map((t) => ({ text: t.text, layer: t.layer })),
    ...summary.blockTexts.map((t) => ({
      text: t.text,
      layer: t.layer
    }))
  ]

  const blockReferences = scanned
    .filter((e) => e.kind === 'blockReference')
    .map((e) => {
      const name =
        (e.geometry?.name as string | undefined) ??
        (e.geometry?.blockName as string | undefined) ??
        'unknown'
      const pos = e.geometry?.position as { x: number; y: number } | undefined
      const position: [number, number] = pos
        ? [pos.x, pos.y]
        : e.bounds
          ? [(e.bounds.min.x + e.bounds.max.x) / 2, (e.bounds.min.y + e.bounds.max.y) / 2]
          : [0, 0]
      const attrs = e.geometry?.attributes as
        | Record<string, string>
        | Array<{ tag: string; value: string }>
        | undefined
      return {
        handle: e.handle,
        blockName: name,
        position,
        layer: e.layer,
        rotationDeg: (e.geometry?.rotation as number | undefined) ?? 0,
        ...(attrs && { attributes: attrs })
      }
    })

  const openings = scanned
    .filter((e) => {
      const layer = e.layer.toUpperCase()
      const bn = String(e.geometry?.name ?? e.geometry?.blockName ?? '').toUpperCase()
      return layer.includes('DOOR') || layer.includes('CUA') || bn.includes('DOOR')
    })
    .map((e) => {
      const pos = e.geometry?.position as { x: number; y: number } | undefined
      const position: [number, number] = pos
        ? [pos.x, pos.y]
        : e.bounds
          ? [(e.bounds.min.x + e.bounds.max.x) / 2, (e.bounds.min.y + e.bounds.max.y) / 2]
          : [0, 0]
      return { position, type: 'door' as const }
    })

  return {
    documentName: summary.name,
    ...(summary.path && { documentPath: summary.path }),
    ...(summary.revision && { revision: summary.revision }),
    blockNames,
    texts,
    blockReferences,
    openings,
    layers: summary.layers.map((l) => ({ name: l.name }))
  }
}

function instancesFromScan(scanned: RawCadEntity[]): AttributeCensusInstance[] {
  return scanned
    .filter((e) => e.kind === 'blockReference')
    .map((e) => {
      const blockName =
        (e.geometry?.name as string | undefined) ??
        (e.geometry?.blockName as string | undefined) ??
        'unknown'
      const attrs = e.geometry?.attributes as AttributeCensusInstance['attributes']
      const text = e.geometry?.text as string | undefined
      const pos = e.geometry?.position as { x: number; y: number } | undefined
      const position: [number, number] | undefined = pos
        ? [pos.x, pos.y]
        : e.bounds
          ? [(e.bounds.min.x + e.bounds.max.x) / 2, (e.bounds.min.y + e.bounds.max.y) / 2]
          : undefined
      return {
        handle: e.handle,
        blockName,
        layer: e.layer,
        ...(position && { position }),
        ...(attrs && { attributes: attrs }),
        ...(text && { text })
      }
    })
}

/**
 * For block names still weak after scan attributes, pull instance ATTRIB via block.inspect
 * (includeContents) — reuses existing plugin RPC, no new wire method.
 */
async function deepenAttributes(
  bridge: BridgeClient,
  doc: string | undefined,
  instances: AttributeCensusInstance[]
): Promise<AttributeCensusInstance[]> {
  const census = censusBlockAttributes(instances)
  const needDeep = Object.values(census.byBlockName)
    .filter(
      (b) =>
        !b.identification.deviceType ||
        b.identification.confidence === 'low' ||
        b.identification.confidence === 'unknown' ||
        b.attributes.length === 0
    )
    .slice(0, ATTR_INSPECT_CAP)

  if (needDeep.length === 0) return instances

  const handleByBlock = new Map<string, string>()
  for (const inst of instances) {
    if (inst.handle && !handleByBlock.has(inst.blockName)) {
      handleByBlock.set(inst.blockName, inst.handle)
    }
  }

  const extra: AttributeCensusInstance[] = []
  for (const block of needDeep) {
    const handle = handleByBlock.get(block.blockName)
    if (!handle) continue
    try {
      const inspected = await bridge.request(RpcMethod.BlockInspect, {
        handle,
        includeContents: true,
        documentName: doc
      })
      const attrs = (inspected.instanceAttributes ?? [])
        .filter((t) => t.text.trim().length > 0)
        .map((t) => ({
          tag: t.kind === 'attributeReference' ? 'ATTRIB' : t.kind,
          value: t.text
        }))
      if (attrs.length === 0) continue
      extra.push({
        handle,
        blockName: block.blockName,
        layer: inspected.layer,
        attributes: attrs
      })
    } catch {
      // Inspect is best-effort enrichment — census still returns scan-only data.
    }
  }
  return [...instances, ...extra]
}

export function registerCadIntelligenceTools(server: McpServer, baseBridge: BridgeClient): void {
  server.registerTool(
    'cad_intelligence',
    {
      title: 'CAD Intelligence',
      description:
        `Build technical understanding of CAD drawings before designing. operation: ${literalValues(inputSchema.options, 'operation').join(' | ')}. ` +
        `understand: semantic model of the target drawing (rooms, openings, equipment with multi-evidence identity). ` +
        `analyze_reference: read-only analysis of a reference technical DWG into a Reference Design Profile (symbols, legend, placement, layers) — does not modify the reference. ` +
        `attribute_census: bulk ATTRIB/text census over block references (cad.scan + optional block.inspect deepen) for non-standard block names. ` +
        `compare: compare a stored profile to the target drawing's blocks. ` +
        `list_profiles / get_profile: inspect cached profiles. ` +
        `Pass profileId from analyze_reference into pccc_fire_alarm_overlay as referenceProfileId so symbols/annotation follow the reference method.`,
      inputSchema: portableInputSchema(inputSchema),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    async (args) => {
      const input = inputSchema.parse(args)
      const bridge = withInstance(baseBridge, input.instanceId)

      switch (input.operation) {
        case 'list_profiles':
          return textResult({ profiles: listReferenceProfiles() })

        case 'get_profile': {
          const profile = getReferenceProfile(input.profileId)
          if (!profile) {
            return textResult({
              error: 'PROFILE_NOT_FOUND',
              message: `No cached reference profile "${input.profileId}" — call analyze_reference first.`
            })
          }
          return textResult({ profile })
        }

        case 'attribute_census': {
          const summary = await bridge.request(RpcMethod.DrawingSummary, {
            documentName: input.documentName
          })
          const scanned = await scanEntities(bridge, input.documentName ?? summary.name)
          let instances = instancesFromScan(scanned)
          if (input.deepenInspect !== false) {
            instances = await deepenAttributes(
              bridge,
              input.documentName ?? summary.name,
              instances
            )
          }
          const census = censusBlockAttributes(instances)
          const resolved = resolvePcccBlocks(Object.keys(census.byBlockName), {
            attributesByBlock: attributesByBlockFromCensus(census),
            layerByBlock: layerByBlockFromCensus(census)
          })
          return textResult({
            documentName: summary.name,
            census: {
              instanceCount: census.instanceCount,
              blockCount: Object.keys(census.byBlockName).length,
              rescuedByAttributes: census.rescuedByAttributes,
              unresolved: census.unresolved,
              byBlockName: census.byBlockName
            },
            symbolResolution: resolved.blocks,
            missingSymbols: resolved.missing,
            guidance: [
              'Pass attributesByBlock / rescued names into reference analysis or overlay symbol checks.',
              'Blocks in rescuedByAttributes were identified from ATTRIB/text, not block-name tokens alone.'
            ]
          })
        }

        case 'understand': {
          const summary = await bridge.request(RpcMethod.DrawingSummary, {
            documentName: input.documentName
          })
          const scanGeometry = input.scanGeometry !== false
          const entities = scanGeometry
            ? await scanEntities(bridge, input.documentName ?? summary.name)
            : []

          // Seed rooms/equipment from scan; summary texts alone are not enough for a spatial graph.
          const model = extractSemanticModel(entities, { documentName: summary.name })
          return textResult({
            documentName: summary.name,
            path: summary.path,
            revision: summary.revision,
            insUnits: summary.insUnits,
            entityCount: summary.entityCount,
            scannedEntities: entities.length,
            blocks: summary.blocks,
            semantic: compactSemantic(model),
            guidance: [
              'Use semantic.equipment[].type + evidence before placing or replacing devices.',
              'Prefer drawing.inspect_floorplan refs for room boundaries when calling pccc_fire_alarm_overlay.',
              'Low-confidence equipment needs legend or attribute corroboration — do not treat block-name keywords as proof.'
            ]
          })
        }

        case 'analyze_reference': {
          if (!input.path && !input.documentName) {
            return textResult({
              error: 'REFERENCE_REQUIRED',
              message: 'Pass path (read-only open) or documentName of an already-open reference tab.'
            })
          }

          let docName = input.documentName
          let openedPath: string | null = null
          let shouldClose = false

          if (input.path) {
            const opened = await bridge.request(
              RpcMethod.DrawingOpen,
              { path: input.path, readOnly: true },
              { timeoutMs: DRAWING_OPEN_TIMEOUT_MS }
            )
            docName = opened.name
            openedPath = input.path
            shouldClose = true
          }

          try {
            const summary = await bridge.request(RpcMethod.DrawingSummary, {
              documentName: docName
            })
            const blockNames = await listAllBlockNames(bridge, docName)
            const scanned = await scanEntities(bridge, docName)
            const inventory = inventoryFromSummary(summary, blockNames, scanned)
            if (openedPath) inventory.documentPath = openedPath

            // Attribute deepen: merge inspect ATTRIB onto inventory instances before profiling.
            const deepened = await deepenAttributes(
              bridge,
              docName,
              instancesFromScan(scanned)
            )
            const attrsByBlock = attributesByBlockFromCensus(censusBlockAttributes(deepened))
            if (inventory.blockReferences) {
              inventory.blockReferences = inventory.blockReferences.map((ref) => {
                const extra = attrsByBlock[ref.blockName]
                if (!extra || extra.length === 0) return ref
                return {
                  ...ref,
                  attributes: extra.map((a) => ({ tag: a.tag, value: a.value }))
                }
              })
            }

            const profile: ReferenceDesignProfile = analyzeReferenceDrawing(inventory, {
              discipline: input.discipline ?? 'pccc'
            })
            rememberReferenceProfile(profile)

            return textResult({
              profileId: profile.id,
              profile: {
                id: profile.id,
                sourceDocument: profile.sourceDocument,
                sourcePath: profile.sourcePath,
                sourceRevision: profile.sourceRevision,
                discipline: profile.discipline,
                confidence: profile.confidence,
                symbolMappings: profile.symbolMappings,
                legendCount: profile.legend.length,
                legend: profile.legend.slice(0, 40),
                placementPatterns: profile.placementPatterns,
                layerStandards: profile.layerStandards,
                annotationStyle: profile.annotationStyle,
                circuitPattern: profile.circuitPattern,
                unresolved: profile.unresolved,
                engineeringNotes: profile.engineeringNotes.slice(0, 20)
              },
              attributeRescue: Object.keys(attrsByBlock),
              guidance: [
                'Reference was not modified (read-only).',
                'Pass referenceProfileId to pccc_fire_alarm_overlay to prefer these symbol mappings and annotation offsets.',
                'Presentation standards may transfer; zone/occupancy rules must follow the target building design basis.'
              ]
            })
          } finally {
            if (shouldClose && docName) {
              await bridge
                .request(RpcMethod.DrawingClose, { documentName: docName })
                .catch(() => undefined)
            }
          }
        }

        case 'compare': {
          const profile = getReferenceProfile(input.profileId)
          if (!profile) {
            return textResult({
              error: 'PROFILE_NOT_FOUND',
              message: `No cached reference profile "${input.profileId}" — call analyze_reference first.`
            })
          }
          const summary = await bridge.request(RpcMethod.DrawingSummary, {
            documentName: input.documentName
          })
          const blockNames = await listAllBlockNames(bridge, input.documentName ?? summary.name)
          const comparison = compareReferenceToTarget(profile, {
            documentName: summary.name,
            blockNames
          })
          return textResult({ comparison })
        }

        default:
          return textResult({ error: 'UNKNOWN_OPERATION' })
      }
    }
  )
}
