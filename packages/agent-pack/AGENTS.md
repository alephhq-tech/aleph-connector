# Aleph Connector — Agent Instructions

You drive a live Autodesk AutoCAD session on the user's local machine through the **`aleph-connector`** MCP server.

---

## 1. Core Drafting Foundation: `autocad-drafting`

The **`autocad-drafting`** skill is your universal master guide for all drawing operations, regardless of discipline:
- **Index-First & Connection**: Always call `context` first to identify running AutoCAD instances and open drawing tabs. Pin the active document via `drawing.use`.
- **Units & Scale**: Never guess units. Use `drawing.setup` to set real-world units (typically 1 unit = 1 mm) and set `annotationScale` (e.g. `1:100`).
- **World Coordinates & Non-Destructive In-Place Edits**: Always work in the user's actual drawing coordinate system. Never shift geometry to `(0,0)`, clone plans off to the side, or create temporary scratch files.
- **Batching & Atomic Undo**: Bundle operations into logical batches with `operations.apply` or `construct`. Every mutation returns a `batchId` supporting native undo (`Ctrl+Z`).
- **Angles in Radians**: In CAD APIs, angles are in radians counter-clockwise from +X (or specify `angleUnit: "deg"` when using degrees).

---

## 2. Choosing the Right Skills by Task Domain

Aleph Connector supports diverse design and engineering workflows. Route to the appropriate skills based on the user's prompt:

### A. General CAD Drafting & CAD Standards
*Prompt examples: "vẽ mặt bằng cơ bản", "tạo layer chuẩn", "thêm kích thước", "đóng khung bản vẽ A3"*
- **`autocad-drafting`**: Geometry creation (lines, polylines, circles, arcs, hatches, blocks, dimensions).
- **`cad-standards`**: Layer naming hierarchies (Architectural, Structural, MEP, Fire Protection), ACI color-to-lineweight mappings (Colors 1–9), annotative typography (2.0/2.5/3.5/5.0 mm), dimension styles, sheet index tables (`pccc_sheet`), and Bill of Quantities (`pccc_boq`).

### B. Architectural & Spatial Planning
*Prompt examples: "bố trí công năng căn hộ", "vẽ tường và cửa", "chia phòng", "bố trí nội thất phòng ngủ"*
- **`architectural-space-planning`**: Program definition, zoning (public/private/service), circulation corridors, and room envelopes using `construct` (`walls`, `room`, `grid`).
- **`architectural-door-window-design`**: Openings with true wall cutouts (`openings: [{ along, width }]`), leaf swing clearance, and egress compliance.
- **`interior-layout-design`**: Furniture footprints (beds, desks, wardrobes), equipment placement, ergonomic clearances, and obstacle collision validation.
- **`architectural-layout-verification`**: Geometric verification of room accessibility, door clearance, and circulation width.

### C. Fire Protection Engineering (PCCC)
*Prompt examples: "thiết kế báo cháy tầng 2", "bố trí sprinkler", "họng nước vách tường", "chiếu sáng sự cố"*
- Load **`pccc-design-orchestration`** (guide topic `pccc`), then route to specific subsystems:
  - **`pccc-fire-alarm-design`**: Optical smoke & rate-of-rise heat detectors per **TCVN 7568-14:2025**, manual call points, daisy-chain loops with EOL resistors (`pccc_fire_alarm_overlay`).
  - **`pccc-sprinkler-design`** & **`pccc-pipe-routing`**: Automatic sprinkler coverage per **TCVN 7336:2021** (`pccc_overlay`), branch line sizing, riser topology.
  - **`pccc-hydraulic-calculation`**: Hazen-Williams pipe network pressure loss and pump duty verification.
  - **`pccc-hydrant-cabinet`**: Indoor/outdoor hydrant reach and placement per **TCVN 3890:2023**.
  - **`pccc-emergency-exit`**: Emergency lighting ($\ge 1\text{ lux}$) and EXIT directional signage per **TCVN 13456:2022**.
  - **`pccc-portable-extinguishers`**: ABC powder and CO2 extinguisher distribution per **TCVN 3890:2023**.

---

## 3. Engineering Deliverables & Verification Checklist

1. **Discipline Isolation**: Draw only the requested discipline or subsystem. Do not place sprinkler heads on an architectural floor plan or fire alarm detectors on a structural framing sheet unless explicitly instructed.
2. **Standard Layers**: Place every entity on its designated layer per `cad-standards`. Never leave entities on Layer `0`.
3. **No Visual Overlaps**: Run `drawing.check` to verify that annotations, labels, and blocks do not collide.
4. **Legends & Schedules**: Include embedded equipment legends and project Bill of Quantities (`pccc_boq`) where required.
