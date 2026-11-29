import { describe, expect, test } from 'bun:test'
import { portableInputSchema } from './portableSchema.js'
import * as z from 'zod/v4'
import { documentName, instanceId } from './shared.js'
import {
  analyzeReferenceDrawing,
  compareReferenceToTarget
} from '@aleph-connector/engineering'
import {
  getReferenceProfile,
  rememberReferenceProfile,
  listReferenceProfiles
} from './referenceProfileStore.js'

/**
 * Schema mirror of cad_intelligence — building the flattened portable schema is the
 * collision assertion (same posture as entity.test.ts).
 */
const cadIntelligenceInputSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('understand'),
    documentName,
    instanceId,
    scanGeometry: z.boolean().optional()
  }),
  z.object({
    operation: z.literal('analyze_reference'),
    path: z.string().min(1).optional(),
    documentName,
    instanceId,
    discipline: z
      .enum(['pccc', 'architecture', 'structural', 'mep', 'civil', 'general'])
      .optional()
  }),
  z.object({
    operation: z.literal('compare'),
    profileId: z.string().min(1),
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
    deepenInspect: z.boolean().optional()
  })
])

describe('cad_intelligence portable schema', () => {
  test('flattens without field-name collisions', () => {
    const flatten = () =>
      portableInputSchema(cadIntelligenceInputSchema)['~standard'].jsonSchema.input({
        target: 'draft-07'
      }) as Record<string, unknown>
    expect(() => flatten()).not.toThrow()
    const schema = flatten()
    expect(schema.type).toBe('object')
    expect(schema.properties).toBeTruthy()
  })
})

describe('referenceProfileStore', () => {
  test('remembers and retrieves a profile by id', () => {
    const profile = analyzeReferenceDrawing({
      documentName: 'REF.dwg',
      blockNames: ['DAU BAO KHOI', 'DAU BAO NHIET', 'NUT NHAN', 'CHUONG BAO CHAY', 'BOX NOI DAY', 'DIEN TRO']
    })
    rememberReferenceProfile(profile)
    expect(getReferenceProfile(profile.id)?.sourceDocument).toBe('REF.dwg')
    expect(listReferenceProfiles().some((p) => p.id === profile.id)).toBe(true)

    const comparison = compareReferenceToTarget(profile, {
      documentName: 'TARGET.dwg',
      blockNames: ['DAU BAO KHOI']
    })
    expect(comparison.profileId).toBe(profile.id)
    expect(comparison.matched.length).toBeGreaterThan(0)
  })
})
