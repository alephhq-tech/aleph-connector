import { describe, expect, it } from 'bun:test'
import {
  analyzeReferenceDrawing,
  compareReferenceToTarget,
  verifyEngineeringDesign,
  type ReferenceDrawingInventory
} from '../src/index'

const sampleInventory = (): ReferenceDrawingInventory => ({
  documentName: 'PCCC_TRAI_BO.dwg',
  documentPath: 'D:/refs/PCCC_TRAI_BO.dwg',
  revision: 'tdu:1;saves:1',
  blockNames: [
    'DAU BAO KHOI',
    'DAU BAO NHIET',
    'NUT NHAN KHAN CAP',
    'CHUONG BAO CHAY',
    'BOX NOI DAY',
    'DIEN TRO CUOI TUYEN'
  ],
  texts: [
    { text: 'Đầu báo khói', layer: 'LEGEND', position: [0, 0] },
    { text: 'Đầu báo nhiệt', layer: 'KY_HIEU', position: [0, 100] },
    { text: 'Theo TCVN 7568-14:2025', layer: 'GHI_CHU', position: [0, 200] }
  ],
  blockReferences: [
    {
      blockName: 'NUT NHAN KHAN CAP',
      position: [10100, 5000],
      layer: 'FA-DEVICES'
    },
    {
      blockName: 'CHUONG BAO CHAY',
      position: [10400, 5000],
      layer: 'FA-DEVICES'
    },
    {
      blockName: 'DAU BAO KHOI',
      position: [5000, 5000],
      layer: 'FA-DEVICES'
    }
  ],
  openings: [{ position: [10000, 5000], type: 'door' }],
  layers: [
    { name: 'FA-DEVICES', color: 1 },
    { name: 'FA-WIRING', color: 3 },
    { name: 'FA-TEXT', color: 7 },
    { name: 'LEGEND', color: 7 }
  ]
})

describe('reference drawing analyzer', () => {
  it('builds a ReferenceDesignProfile with symbol mappings and legend', () => {
    const profile = analyzeReferenceDrawing(sampleInventory(), {
      profileId: 'ref-test-01',
      now: 1_700_000_000_000
    })
    expect(profile.id).toBe('ref-test-01')
    expect(profile.sourceDocument).toBe('PCCC_TRAI_BO.dwg')
    expect(profile.symbolMappings.length).toBeGreaterThanOrEqual(5)
    expect(profile.legend.length).toBeGreaterThan(0)
    expect(profile.layerStandards.some((l) => l.role === 'devices')).toBe(true)
    expect(profile.engineeringNotes.some((n) => /7568/i.test(n))).toBe(true)
    expect(profile.confidence === 'medium' || profile.confidence === 'high').toBe(true)

    const mcp = profile.placementPatterns.find((p) => p.deviceType === 'MANUAL_CALL_POINT')
    expect(mcp?.relativeTo).toBe('beside_stair_door')
  })

  it('compareReferenceToTarget reports missing symbols in the target', () => {
    const profile = analyzeReferenceDrawing(sampleInventory(), { profileId: 'ref-cmp' })
    const comparison = compareReferenceToTarget(profile, {
      documentName: 'SUNLAND.dwg',
      blockNames: ['DAU BAO KHOI', 'RANDOM_BLOCK']
    })
    expect(comparison.matched.some((m) => m.deviceType === 'SMOKE_DETECTOR')).toBe(true)
    expect(comparison.missingInTarget.length).toBeGreaterThan(0)
    expect(comparison.transferable).toBe(true)
    expect(comparison.notes.length).toBeGreaterThan(0)
  })
})

describe('fire-alarm engineering verification', () => {
  it('PASSes a clean FA layout and marks sprinkler/hydraulic NOT_APPLICABLE', () => {
    const report = verifyEngineeringDesign({
      targetDocument: 'SUNLAND.dwg',
      fireAlarmLayout: {
        status: 'PASS',
        zones: [{ zoneId: 'ZONE_01', name: 'Z1', areaM2: 100, deviceCount: 2, maxAreaM2: 2000 }],
        devices: [
          {
            id: 'DB-01',
            type: 'SMOKE_DETECTOR',
            x: 1000,
            y: 1000,
            zoneId: 'ZONE_01',
            label: 'DB-01',
            blockName: 'DAU BAO KHOI'
          },
          {
            id: 'DB-02',
            type: 'SMOKE_DETECTOR',
            x: 5000,
            y: 5000,
            zoneId: 'ZONE_01',
            label: 'DB-02',
            blockName: 'DAU BAO KHOI'
          }
        ],
        deviceCounts: {
          SMOKE_DETECTOR: 2,
          HEAT_DETECTOR: 0,
          MANUAL_CALL_POINT: 0,
          COMBINATION_ALARM: 0,
          JUNCTION_BOX: 0,
          END_OF_LINE_RESISTOR: 0
        },
        totalProtectedAreaM2: 100,
        violations: []
      },
      labelClearance: 80
    })

    expect(report.findings.find((f) => f.checkId === 'CHK_SPRINKLER_SPACING')?.status).toBe(
      'NOT_APPLICABLE'
    )
    expect(report.findings.find((f) => f.checkId === 'CHK_HYDRAULIC_PRESSURE')?.status).toBe(
      'NOT_APPLICABLE'
    )
    expect(report.findings.find((f) => f.checkId === 'CHK_FA_LAYOUT_VIOLATIONS')?.status).toBe(
      'PASS'
    )
    expect(report.findings.find((f) => f.checkId === 'CHK_FA_LABEL_COLLISION')?.status).toBe('PASS')
    expect(report.overallStatus).not.toBe('FAIL')
  })

  it('FAILs stacked device inserts', () => {
    const report = verifyEngineeringDesign({
      fireAlarmLayout: {
        status: 'PASS',
        zones: [{ zoneId: 'ZONE_01', name: 'Z1', areaM2: 10, deviceCount: 2, maxAreaM2: 2000 }],
        devices: [
          {
            id: 'A',
            type: 'SMOKE_DETECTOR',
            x: 0,
            y: 0,
            zoneId: 'ZONE_01',
            label: 'A'
          },
          {
            id: 'B',
            type: 'HEAT_DETECTOR',
            x: 10,
            y: 0,
            zoneId: 'ZONE_01',
            label: 'B'
          }
        ],
        deviceCounts: {
          SMOKE_DETECTOR: 1,
          HEAT_DETECTOR: 1,
          MANUAL_CALL_POINT: 0,
          COMBINATION_ALARM: 0,
          JUNCTION_BOX: 0,
          END_OF_LINE_RESISTOR: 0
        },
        totalProtectedAreaM2: 10,
        violations: []
      },
      labelClearance: 80
    })
    expect(report.findings.find((f) => f.checkId === 'CHK_FA_LABEL_COLLISION')?.status).toBe('FAIL')
    expect(report.overallStatus).toBe('FAIL')
  })
})
