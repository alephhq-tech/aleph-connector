---
name: pccc-design-orchestration
description: Master orchestration skill for Vietnamese Fire Protection Engineering (PCCC). Analyzes architectural floor plans, determines project sub-systems (báo cháy tự động, chữa cháy sprinkler, họng nước vách tường, chiếu sáng sự cố & EXIT, bình chữa cháy), selects proper equipment and codes per TCVN 7568-14:2025, TCVN 7336:2021, TCVN 13456:2022, TCVN 3890:2023, and QCVN 06:2022/BXD, and coordinates CAD drafting adhering to professional engineering standards.
---

# Fire Protection (PCCC) Engineering Orchestration

This skill guides AI agents through the complete end-to-end design, regulation compliance, and CAD drafting workflow for Vietnamese Fire Protection Systems (Phòng cháy chữa cháy - PCCC).

---

## 1. Project Subsystems & Regulatory Framework

PCCC projects in Vietnam are governed by national technical regulations and standards. Ensure strict compliance with current codes:

| Subsystem | Scope | Governing Standards | CAD Sheet Prefix |
|---|---|---|---|
| **Báo cháy tự động** (Fire Alarm) | Smoke/heat detectors, manual call points, alarm loops, sounders/strobes | **TCVN 7568-14:2025** (superseded TCVN 5738), TCVN 3890:2023 | `BC-xx` |
| **Chữa cháy Sprinkler** (Automatic Sprinklers) | Pendent/upright heads, pipe networks, alarm check valves | **TCVN 7336:2021**, QCVN 06:2022/BXD | `CC-xx` |
| **Họng nước vách tường** (Indoor Hydrants) | Cabinets, DN65/DN50 hose reels, standpipes, Siamese connections | **TCVN 3890:2023**, TCVN 7336:2021 | `CC-xx` / `HT-xx` |
| **Chiếu sáng sự cố & Thoát nạn** (Emergency & EXIT) | Emergency lights (1 lux min), illuminated EXIT signs along escape routes | **TCVN 13456:2022**, QCVN 06:2022/BXD | `CS-xx` / `EX-xx` |
| **Bình chữa cháy xách tay** (Extinguishers) | ABC powder (MFZL4/8) and CO2 (MT3/MT5) portable extinguishers | **TCVN 3890:2023**, TCVN 7435 (ISO 11602) | On Floor Plans |
| **Bảng danh mục & Thống kê vật tư** (Index & BoQ) | Drawing index sheet, project-wide material takeoffs | General CAD Standards (`cad-standards`) | `BIA`, `VT-xx` |

---

## 2. Engineering Design Workflow

### Step 1: Subsystem Identification & Isolation
Identify the user's requested scope:
- "báo cháy", "đầu báo", "chuông còi", "nút ấn": Activate **Automatic Fire Alarm** (`pccc-fire-alarm-design`).
- "sprinkler", "đầu phun", "chữa cháy tự động": Activate **Sprinkler System** (`pccc-sprinkler-design`, `pccc-pipe-routing`, `pccc-hydraulic-calculation`).
- "họng vách tường", "cuộn vòi", "tủ pccc vách tường": Activate **Hydrant Cabinet** (`pccc-hydrant-cabinet`).
- "đèn sự cố", "đèn exit", "thoát nạn": Activate **Emergency Lighting & Signage** (`pccc-emergency-exit`).
- "bình chữa cháy", "bình bột", "bình co2": Activate **Portable Fire Extinguishers** (`pccc-portable-extinguishers`).

*Rule*: If the user requests a specific subsystem (e.g. "bố trí báo cháy tầng hầm"), focus strictly on that subsystem. Do not place entities from unrelated subsystems on that sheet.

### Step 2: Architectural Spatial Analysis
Before placing any equipment:
1. Inspect existing geometry (`entity.list` / `drawing.summary`).
2. Identify room boundaries, clear heights, structural beams, and escape routes.
3. Classify occupancy hazards (Light, Ordinary Group 1/2, Extra Hazard) per TCVN 7336.

### Step 3: Equipment Placement & Network Routing
- **Fire Alarm**: Optical smoke detectors in offices/corridors (max 7.2m radius), rate-of-rise heat detectors in kitchens/parking (max 5.1m radius per TCVN 7568-14:2025). Manual call points at egress doors ($1.4\text{ m} \pm 0.2\text{ m}$ height).
- **Sprinklers**: Upright/pendent heads spaced $\le 4.0\text{ m}$ apart ($3.0\text{ m}$ in corridors), coverage per head $\le 12\text{ m}^2$. Sized per TCVN 7336 Table 4.
- **Hydrants**: Ensure every point on the floor is covered by at least 1 or 2 water jets (hose length $20\text{ m}$ + stream reach $6\text{ m}$).
- **Emergency Lighting & EXIT**: Place EXIT signs above all exit doors and directional turns. Emergency lights placed to maintain $\ge 1\text{ lux}$ along centerlines of escape paths.

### Step 4: CAD Drafting & Verification
- Use verified overlay tools where applicable:
  - `pccc_fire_alarm_overlay` (preview → apply) for fire alarms.
  - `pccc_overlay` (preview → apply) for sprinkler heads.
  - `pccc_sheet` (preview → apply) for the sheet index sheet.
  - `pccc_boq` (preview → apply) for the project material takeoff sheet.
- Apply standard layer conventions from `cad-standards`.
- Place embedded legends in the bottom-right corner.
- Verify zero entity overlap via `drawing.check`.
