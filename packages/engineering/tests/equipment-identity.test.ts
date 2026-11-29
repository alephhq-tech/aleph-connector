import { describe, expect, it } from 'bun:test'
import {
  identifyEquipment,
  resolvePcccBlocksWithEvidence,
  resolvePcccBlocks,
  foldName
} from '../src/index'

describe('multi-evidence equipment identity', () => {
  it('rejects ALARM VALVE as combination alarm via negative token', () => {
    const id = identifyEquipment({ blockName: 'ALARM VALVE' })
    expect(id.deviceType).not.toBe('COMBINATION_ALARM')
  })

  it('rejects SMOKE EXHAUST FAN as smoke detector', () => {
    const id = identifyEquipment({ blockName: 'SMOKE EXHAUST FAN' })
    expect(id.deviceType).not.toBe('SMOKE_DETECTOR')
  })

  it('identifies specific smoke detector token from name alone', () => {
    const id = identifyEquipment({ blockName: 'DAU BAO KHOI - KHONG DIA CHI' })
    expect(id.deviceType).toBe('SMOKE_DETECTOR')
    expect(['low', 'medium', 'high']).toContain(id.confidence)
    expect(id.evidence.some((e) => e.kind === 'block_name_token')).toBe(true)
  })

  it('raises confidence when legend corroborates the block', () => {
    const without = identifyEquipment({ blockName: 'B01' })
    expect(without.deviceType).toBeNull()

    const withLegend = identifyEquipment({
      blockName: 'B01',
      legendHints: [
        {
          foldedLabel: foldName('Đầu báo khói'),
          rawLabel: 'Đầu báo khói',
          blockName: 'B01'
        }
      ]
    })
    expect(withLegend.deviceType).toBe('SMOKE_DETECTOR')
    expect(withLegend.evidence.some((e) => e.kind === 'legend_entry')).toBe(true)
    expect(withLegend.confidence === 'medium' || withLegend.confidence === 'high').toBe(true)
  })

  it('prefers MCP when spatial context is near stair door', () => {
    const id = identifyEquipment({
      blockName: 'NUT_NHAN_01',
      spatial: { nearStairDoor: true, nearWall: true }
    })
    expect(id.deviceType).toBe('MANUAL_CALL_POINT')
    expect(id.mountingType).toBe('wall')
  })

  it('resolvePcccBlocksWithEvidence maps a realistic Bách Khoa-like library', () => {
    const names = [
      'DAU BAO KHOI',
      'DAU BAO NHIET',
      'NUT NHAN KHAN CAP',
      'CHUONG BAO CHAY',
      'BOX NOI DAY',
      'DIEN TRO CUOI TUYEN',
      'ALARM VALVE',
      'SMOKE EXHAUST FAN'
    ]
    const resolved = resolvePcccBlocksWithEvidence({ availableNames: names })
    expect(resolved.missing).toEqual([])
    expect(resolved.mappings.find((m) => m.deviceType === 'SMOKE_DETECTOR')?.blockName).toBe(
      'DAU BAO KHOI'
    )
    expect(resolved.mappings.find((m) => m.deviceType === 'COMBINATION_ALARM')?.blockName).toBe(
      'CHUONG BAO CHAY'
    )
    // Negative-token blocks must not be claimed as FA devices.
    const claimed = new Set(resolved.mappings.map((m) => m.blockName))
    expect(claimed.has('ALARM VALVE')).toBe(false)
    expect(claimed.has('SMOKE EXHAUST FAN')).toBe(false)
  })

  it('resolvePcccBlocks remains backward compatible and accepts legend options', () => {
    const result = resolvePcccBlocks(['B01', 'OTHER'], {
      legendHints: [
        { foldedLabel: foldName('Hộp nối dây'), rawLabel: 'Hộp nối dây', blockName: 'B01' }
      ]
    })
    expect(result.blocks.JUNCTION_BOX).toBe('B01')
  })
})
