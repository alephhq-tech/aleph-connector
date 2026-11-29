---
name: cad-standards
description: Comprehensive CAD Drafting Standards for architectural, structural, MEP, and fire protection engineering. Covers standard layer hierarchies, AIA/ISO/TCVN naming conventions, color-to-lineweight mappings (ACI colors 1-9), annotative typography, dimensioning styles, standard title blocks (A0-A4), sheet indexing (GEN, KT/A, KC/S, MEP, PCCC), and automated Bill of Quantities (BoQ) schedules.
---

# Professional CAD Drafting Standards & Sheet Specifications

This document defines standardized conventions for creating professional, publication-quality AutoCAD drawings across architectural, structural, MEP, and engineering disciplines using Aleph Connector.

---

## 1. Sheet Numbering & Set Structure

A complete engineering drawing set is structured systematically by discipline and floor level. Never use arbitrary or single-drawing ad-hoc names.

### 1.1 Discipline Codes

| Discipline Code | Vietnamese Code | Description | Typical Drawing Content |
|---|---|---|---|
| `GEN-xx` / `BIA` | `BIA` | General & Project Information | Cover sheet, drawing index, general notes, abbreviations |
| `A-xx` | `KT-xx` | Architectural (Kiến trúc) | Site plan, floor plans, elevations, building sections, door/window schedules |
| `S-xx` | `KC-xx` | Structural (Kết cấu) | Foundation plans, column schedules, framing plans, slab rebar detailing |
| `M-xx` | `CD-xx` | Mechanical / HVAC (Cơ điện) | Ductwork layouts, equipment schedules, chilled water piping, diffusers |
| `P-xx` | `TN-xx` | Plumbing & Drainage (Thoát nước) | Water supply lines, drainage/vent piping, riser diagrams, fixture schedules |
| `E-xx` | `DIEN-xx` | Electrical (Điện) | Lighting layouts, power receptacles, single-line diagrams, cable trays |
| `FP-xx` / `BC-xx` / `CC-xx` | `PCCC-xx` | Fire Protection (PCCC) | Fire alarm (`BC`), sprinkler layouts (`CC`), hydrants, emergency exit (`CS`/`EX`) |
| `DT-xx` / `CT-xx` | `CT-xx` | Standard Details (Chi tiết) | Wall assemblies, door details, pipe penetrations, equipment mounting |

### 1.2 Automated Sheet Index Sheet (`pccc_sheet`)

The drawing set cover begins with an official **Danh mục bản vẽ (Drawing Index)**:
- Generated via the MCP tool **`pccc_sheet`** (preview → apply).
- Header banner: Project Name, Subtitle, Address, Project Code.
- Formatted tables partitioned by discipline/section with columns: `STT | Nội dung bản vẽ | Số lượng | Khổ giấy | Ký hiệu bản vẽ | Ghi chú`.
- Enforces consistent page counts ($\sum \text{qty}$) matching actual deliverables.

---

## 2. Standard Layer Architecture & Color-Lineweight Mapping

All entities must be placed on semantic, dedicated layers. **Never draw on layer `0` or `Defpoints`.**

### 2.1 Color-to-Lineweight Standards (ACI Color Map)

| ACI Color | Color Name | Standard Lineweight | Usage & Plotting Role |
|:---:|:---:|:---:|:---|
| **1** | Red | 0.25 – 0.35 mm | Fire alarm loops, fire equipment, thin accents, section cut indicators |
| **2** | Yellow | 0.30 – 0.35 mm | Walls, structural outlines, electrical power circuits, key boundaries |
| **3** | Green | 0.25 – 0.30 mm | Doors, windows, branch piping (DN25-DN32), architectural fixtures |
| **4** | Cyan | 0.35 – 0.40 mm | Openings, room text, distribution piping (DN40-DN50), equipment labels |
| **5** | Blue | 0.50 mm | Heavy structural cuts, column perimeters, major equipment contours |
| **6** | Magenta | 0.60 – 0.70 mm | Primary headers (DN125+), property boundaries, major title borders |
| **7** | White / Black | 0.18 – 0.25 mm | General drafting outlines, notes, standard text, title block geometry |
| **8 / 9** | Gray / Light Gray | 0.09 – 0.13 mm | Dimension strings, extension lines, centerlines, hatch patterns, grid axes |

### 2.2 Standard Layer Sets by Discipline

#### Architectural & General CAD Layers
| Layer Name | Color | Linetype | Lineweight | Purpose |
|---|:---:|---|:---:|---|
| `A-WALL` | 2 (Yellow) | Continuous | 0.35 mm | Primary exterior and interior walls |
| `A-WALL-PATT` | 8 (Gray) | Continuous | 0.13 mm | Wall hatching (ANSI31, SOLID) |
| `A-DOOR` | 3 (Green) | Continuous | 0.25 mm | Door leaves, frames, and swing arcs |
| `A-GLAZ` / `A-WIND` | 3 (Green) | Continuous | 0.25 mm | Windows, curtain walls, glass partitions |
| `A-FLOR` | 7 (White) | Continuous | 0.18 mm | Finished floor steps, ramps, tiles |
| `A-FURN` | 8 (Gray) | Continuous | 0.15 mm | Furniture, millwork, interior fittings |
| `A-GRID-LINE` | 8 (Gray) | CENTER | 0.13 mm | Structural grid centerlines |
| `A-GRID-TEXT` | 7 (White) | Continuous | 0.25 mm | Grid axis bubble letters & numbers |
| `A-ANNO-TEXT` | 7 (White) | Continuous | 0.20 mm | General notes, room names, area callouts |
| `A-ANNO-DIMS` | 8 (Gray) | Continuous | 0.13 mm | Linear, aligned, and angular dimensions |

#### Fire Protection & MEP Layers
| Layer Name | Color | Linetype | Lineweight | Purpose |
|---|:---:|---|:---:|---|
| `FA-Equipment` | 1 (Red) | Continuous | 0.35 mm | Smoke/heat detectors, manual call points, horn/strobes |
| `FA-Loop-2x1.0` | 1 (Red) | Continuous | 0.30 mm | Addressable alarm loop wiring (2x1.0 mm² PVC D20) |
| `FA-Power-2x1.5`| 2 (Yellow) | Continuous | 0.30 mm | Bell/horn strobe 24V power circuits |
| `FP-Pipe-DN25` | 3 (Green) | Continuous | 0.25 mm | Sprinkler branch line (1-2 heads) |
| `FP-Pipe-DN32` | 3 (Green) | Continuous | 0.30 mm | Sprinkler branch line (3 heads) |
| `FP-Pipe-DN40` | 4 (Cyan) | Continuous | 0.35 mm | Sprinkler branch line (4-5 heads) |
| `FP-Pipe-DN50` | 4 (Cyan) | Continuous | 0.40 mm | Sprinkler branch line (6-8 heads) |
| `FP-Pipe-DN70` | 1 (Red) | Continuous | 0.50 mm | Sprinkler cross main / floor branch |
| `FP-Pipe-DN100`| 1 (Red) | Continuous | 0.60 mm | Fire hydrant main riser / pump discharge |
| `FP-Pipe-DN150`| 6 (Magenta) | Continuous | 0.70 mm | Fire pump manifold header |
| `FP-Equipment` | 1 (Red) | Continuous | 0.35 mm | Sprinkler heads, alarm valves, Siamese connections |
| `EM-Light-EXIT`| 4 (Cyan) | Continuous | 0.25 mm | Emergency lighting and EXIT directional signs |

---

## 3. Typography & Annotation Styles

### 3.1 Text Heights (Model Space vs Annotative)
Use **Annotative Text** whenever possible so text scales automatically with the viewport annotation scale (`CANNOSCALE`).

| Role | Paper Height | Height at 1:100 (Non-Annotative) | Font Style | Justification |
|---|:---:|:---:|---|:---:|
| **Dimension values** | 2.0 – 2.5 mm | 200 – 250 mm | RomanS / Arial | Above dimension line |
| **Technical notes & legends**| 2.5 mm | 250 mm | RomanS / Arial | Top-Left / Middle-Left |
| **Room names & equipment** | 3.5 mm | 350 mm | RomanS / Arial | Middle-Center |
| **Drawing titles & subtitles**| 5.0 mm | 500 mm | Arial / RomanS Bold | Middle-Left |
| **Sheet title in title block**| 7.0 mm | 700 mm | Arial Bold | Middle-Center |

### 3.2 Dimension Style Parameters
- Dimension line / Extension line color: Color 8 (Gray) or ByLayer.
- Extension line offset from origin: 1.25 mm (in paper space).
- Extension line extension beyond dimension line: 1.25 – 1.5 mm.
- Arrowhead: `Architectural Tick` (1.5 mm) for architectural plans; `Closed Filled` (2.5 mm) for engineering/MEP.
- Units: Decimal (mm), precision 0 decimals (`0` mm).

---

## 4. Title Blocks & Drawing Frames (Khung Tên Bản Vẽ)

Standard paper formats:
- **A1**: $841 \times 594\text{ mm}$
- **A2**: $594 \times 420\text{ mm}$
- **A3**: $420 \times 297\text{ mm}$ (Most common standard for submission drawings)
- **A4**: $297 \times 210\text{ mm}$ (Details and calculation reports)

### Title Block Fields
Standard title blocks placed at the right or lower-right contain:
1. **Logo & Organization**: Project owner / Engineering consultant.
2. **Project Name (Tên dự án)**: e.g. TÒA NHÀ TRUNG TÂM THƯƠNG MẠI & VĂN PHÒNG.
3. **Item / Discipline (Hạng mục)**: e.g. BẢN VẼ MẶT BẰNG KIẾN TRÚC TẦNG 1.
4. **Drawing Title (Tên bản vẽ)**: Descriptive title.
5. **Sheet Code (Ký hiệu bản vẽ)**: Formatted per §1.1 (e.g. `KT-01`, `BC-02`).
6. **Scale & Date (Tỷ lệ & Ngày)**: e.g. `1:100`, `2026-11-29`.
7. **Signatures (Chữ ký)**: Designer, Checker, Approver.

---

## 5. Bill of Quantities (BoQ) & Material Schedules

### 5.1 Embedded Legend (Bảng Ký Hiệu & Ghi Chú Mặt Bằng)
Placed in the lower-right corner of individual floor plans (never overlapping architecture):
- 6 columns: `STT (1000mm) | KÝ HIỆU (1800mm) | TÊN THIẾT BỊ - QUY CÁCH (8000mm) | ĐVT (1200mm) | SỐ LƯỢNG (1500mm) | GHI CHÚ (3500mm)`.
- Row height: $600 - 700\text{ mm}$ (at scale 1:100).

### 5.2 Multi-Floor Material Schedule (`pccc_boq`)
Dedicated standalone A3 sheet summarizing quantities across all levels:
- Generated via MCP tool **`pccc_boq`** (preview → apply).
- Formatted with section bands, per-floor columns (Hầm, T1..Tn, Tum), and automated horizontal row summation.
