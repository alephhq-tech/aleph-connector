import type { Point2D } from '../schemas/semantic-model'
import { distancePointToSegment } from '../spatial/geometry'

export interface WallMountPlacement {
  mcp: Point2D
  combination: Point2D
  /** Unit tangent along the wall used for the combination offset. */
  alongWall: Point2D
  /** True when alongWall was inferred from geometry rather than supplied. */
  inferredAxis: boolean
  warning?: string
}

export interface PlaceWallMountInput {
  doorPoint: Point2D
  /** Offset MCP → combination horn/strobe, drawing units (already scaled). */
  combinationOffset: number
  /**
   * Preferred direction along the wall (need not be unit). When omitted, inferred from
   * the nearest segment in `wallSegments` / room rings.
   */
  alongWall?: Point2D
  /** Wall centreline segments near the door (from wallObstacles flattened or room edges). */
  wallSegments?: Array<{ a: Point2D; b: Point2D }>
  /** Closed room rings whose edges can serve as wall segments. */
  roomBoundaries?: Point2D[][]
}

function unit(v: Point2D): Point2D | null {
  const len = Math.hypot(v[0], v[1])
  if (len < 1e-9) return null
  return [v[0] / len, v[1] / len]
}

function segmentsFromRings(rings: Point2D[][]): Array<{ a: Point2D; b: Point2D }> {
  const segs: Array<{ a: Point2D; b: Point2D }> = []
  for (const ring of rings) {
    if (ring.length < 2) continue
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!
      const b = ring[(i + 1) % ring.length]!
      segs.push({ a, b })
    }
  }
  return segs
}

/**
 * Infer wall tangent at a door: nearest wall segment within `maxDist`, take its direction.
 * Prefers longer segments when distances are close (within 50 units).
 */
export function inferAlongWall(
  doorPoint: Point2D,
  segments: Array<{ a: Point2D; b: Point2D }>,
  maxDist = 2500
): Point2D | null {
  let best: { dir: Point2D; dist: number; len: number } | null = null
  for (const seg of segments) {
    const dist = distancePointToSegment(doorPoint, seg.a, seg.b)
    if (dist > maxDist) continue
    const dir = unit([seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]])
    if (!dir) continue
    const len = Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1])
    if (
      !best ||
      dist < best.dist - 50 ||
      (Math.abs(dist - best.dist) <= 50 && len > best.len)
    ) {
      best = { dir, dist, len }
    }
  }
  return best?.dir ?? null
}

/**
 * Place MCP at the door point and the combination alarm along the wall (not fixed world +X).
 * Falls back to +X only when no wall axis can be inferred — and reports that assumption.
 */
export function placeWallMountedPair(input: PlaceWallMountInput): WallMountPlacement {
  const segs = [
    ...(input.wallSegments ?? []),
    ...segmentsFromRings(input.roomBoundaries ?? [])
  ]
  let along: Point2D | null = input.alongWall ? unit(input.alongWall) : null
  let inferredAxis = false
  let warning: string | undefined

  if (!along) {
    along = inferAlongWall(input.doorPoint, segs)
    inferredAxis = true
  }

  if (!along) {
    along = [1, 0]
    inferredAxis = true
    warning =
      'WALL_MOUNT_ASSUMED_AXIS: no wall segment near the door — combination offset used world +X; ' +
        'pass stairDoors[].alongWall or wallObstacles/room edges for a wall-aligned mount'
  }

  const mcp: Point2D = [input.doorPoint[0], input.doorPoint[1]]
  const combination: Point2D = [
    input.doorPoint[0] + along[0] * input.combinationOffset,
    input.doorPoint[1] + along[1] * input.combinationOffset
  ]

  return {
    mcp,
    combination,
    alongWall: along,
    inferredAxis,
    ...(warning && { warning })
  }
}
