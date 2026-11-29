import { describe, expect, it } from 'bun:test'
import {
  censusBlockAttributes,
  attributesByBlockFromCensus,
  resolvePcccBlocks,
  inferRoomUsage,
  reconcileRoomUsage,
  placeWallMountedPair,
  inferAlongWall,
  type FireAlarmRoomInput
} from '../src/index'
import { generateFireAlarmLayout } from '../src/pccc/fire-alarm-layout.js'

describe('attribute census', () => {
  it('rescues a non-standard block name via ATTRIB text', () => {
    const census = censusBlockAttributes([
      {
        handle: '1',
        blockName: 'B01',
        layer: 'FA-DEVICES',
        attributes: [{ tag: 'TYPE', value: 'Đầu báo khói' }]
      },
      {
        handle: '2',
        blockName: 'ALARM VALVE',
        attributes: [{ tag: 'DESC', value: 'Sprinkler alarm valve' }]
      }
    ])
    expect(census.rescuedByAttributes).toContain('B01')
    expect(census.byBlockName['B01']?.identification.deviceType).toBe('SMOKE_DETECTOR')
    // Negative token still rejects ALARM VALVE even with attributes that don't say combination.
    expect(census.byBlockName['ALARM VALVE']?.identification.deviceType).not.toBe(
      'COMBINATION_ALARM'
    )

    const resolved = resolvePcccBlocks(['B01', 'DAU BAO NHIET', 'NUT NHAN', 'CHUONG BAO CHAY', 'BOX NOI DAY', 'DIEN TRO'], {
      attributesByBlock: attributesByBlockFromCensus(census)
    })
    expect(resolved.blocks.SMOKE_DETECTOR).toBe('B01')
  })
})

describe('usage evidence', () => {
  it('infers stairwell from Vietnamese room name', () => {
    const inferred = inferRoomUsage({ name: 'Buồng thang thoát hiểm 1' })
    expect(inferred.usage).toBe('stairwell')
    expect(inferred.confidence).toBe('high')
  })

  it('overrides wrong caller garage with CAD stair evidence', () => {
    const inferred = inferRoomUsage({ name: 'Cầu thang bộ CT1' })
    const reconciled = reconcileRoomUsage('garage', inferred, 'r1')
    expect(reconciled.conflict).toBe(true)
    expect(reconciled.usage).toBe('stairwell')
    expect(reconciled.warnings.some((w) => w.startsWith('USAGE_CONFLICT'))).toBe(true)
  })

  it('keeps declaration when CAD evidence is weak', () => {
    const inferred = inferRoomUsage({ name: 'Khu A' })
    const reconciled = reconcileRoomUsage('office', inferred, 'r2')
    expect(reconciled.usage).toBe('office')
    expect(reconciled.warnings.some((w) => w.startsWith('USAGE_WEAK_EVIDENCE'))).toBe(true)
  })
})

describe('wall-mount placement', () => {
  it('offsets combination along a vertical wall, not world +X', () => {
    const door: [number, number] = [10000, 108000]
    const placed = placeWallMountedPair({
      doorPoint: door,
      combinationOffset: 300,
      alongWall: [0, 1]
    })
    expect(placed.mcp).toEqual(door)
    expect(placed.combination[0]).toBe(10000)
    expect(placed.combination[1]).toBe(108300)
    expect(placed.inferredAxis).toBe(false)
  })

  it('infers wall tangent from nearest room edge', () => {
    const door: [number, number] = [10000, 105000]
    // Vertical left wall of a garage plate.
    const dir = inferAlongWall(door, [
      { a: [10000, 100000], b: [10000, 112000] },
      { a: [10000, 100000], b: [28000, 100000] }
    ])
    expect(dir).not.toBeNull()
    expect(Math.abs(dir![0])).toBeLessThan(1e-9)
    expect(Math.abs(Math.abs(dir![1]) - 1)).toBeLessThan(1e-9)
  })
})

describe('zoning by sensor class (not hardcoded basement)', () => {
  const garage: FireAlarmRoomInput = {
    id: 'g1',
    name: 'Gara',
    usage: 'garage',
    boundary: [
      [0, 0],
      [20000, 0],
      [20000, 10000],
      [0, 10000]
    ]
  }
  const office: FireAlarmRoomInput = {
    id: 'o1',
    name: 'VP',
    usage: 'office',
    boundary: [
      [0, 10000],
      [10000, 10000],
      [10000, 18000],
      [0, 18000]
    ]
  }

  it('names zones by heat/smoke class instead of Gara/Phu tro', () => {
    const layout = generateFireAlarmLayout({
      rooms: [garage, office],
      junctionBoxLocation: [500, 500],
      insUnits: 'mm'
    })
    expect(layout.zones.map((z) => z.zoneId).sort()).toEqual(['ZONE_HEAT', 'ZONE_SMOKE'])
    expect(layout.zones.some((z) => /Gara do xe/i.test(z.name))).toBe(false)
  })

  it('honors explicit design-basis zone plan', () => {
    const layout = generateFireAlarmLayout({
      rooms: [garage, office],
      junctionBoxLocation: [500, 500],
      insUnits: 'mm',
      zoning: {
        mode: 'explicit',
        zones: [
          { zoneId: 'Z_PARK', name: 'Parking detection', usages: ['garage', 'parking'] },
          { zoneId: 'Z_OCC', name: 'Occupied spaces', roomIds: ['o1'] }
        ]
      }
    })
    expect(layout.zones.map((z) => z.zoneId).sort()).toEqual(['Z_OCC', 'Z_PARK'])
  })
})
