# เอกสารออกแบบทางเทคนิค: MoreArrows v2 (Technical Design)

เอกสารนี้อธิบายสถาปัตยกรรมและแผนการพัฒนา **MoreArrows v2** โดยแบ่งการทำงานเป็น **4 ระยะ (Phases)** ตามลำดับโครงสร้างโค้ด (จากแกนข้อมูล → การคำนวณตำแหน่ง → รูปแบบเส้นและ Preset → การโต้ตอบและจัดการคู่ลูกศร) เพื่อให้แต่ละส่วนต่อยอดกันได้สะอาด ไม่ต้องรื้อโค้ดซ้ำ และรองรับโน้ตเก่าแบบ 100% (Backward Compatible)

---

## 1. ภาพรวมและลำดับสถาปัตยกรรม (Overview & Layered Architecture)

การพัฒนาแบ่งออกเป็น 4 ระยะเรียงตามลำดับ Dependency จากชั้นในสุด (Core Data) ออกไปยังชั้นนอก (UI & Interactions):

1. **Phase 0 — Syntax Parser & Serializer Refactor (`src/utils.ts`, `src/quickInsertModal.ts`)**
   - แยกความแตกต่างระหว่าง "ไม่ระบุเลน (`track === undefined`)" กับ "ตั้งใจล็อกเลน 0 (`track === 0`)"
   - รองรับรูปแบบ `key=value` เป็นมาตรฐานหลัก (Key-Value First) โดยยังคงอ่าน Syntax เดิมได้ทั้งหมด
   - รวมศูนย์การสร้างแท็ก (`serializeArrowStartTag`, `serializeArrowEndTag`) ไว้ที่จุดเดียว (Single Source of Truth)
2. **Phase 1 — Auto-Track สำหรับ Margin Arrows (`src/svgPathGenerator.ts`, `src/arrowsManager.ts`, `src/readingViewArrows.ts`)**
   - คำนวณจัดเลนขอบซ้ายอัตโนมัติด้วย **Interval Graph Coloring** (Greedy Lane Allocation) เพื่อไม่ให้ลูกศรทับซ้อนกัน ทั้งใน **Live Preview** และ **Reading View**
3. **Phase 2 — Line Styles & Presets (`src/svgOverlayRenderer.ts`, `src/settings.ts`, `src/quickInsertModal.ts`)**
   - รองรับรูปแบบเส้น `solid`, `dashed`, `dotted` บน Native SVG
   - เพิ่มระบบ **Presets** ในหน้าตั้งค่าและแถบ **Preset Chips** ใน Quick Insert Modal เพื่อกดใส่ได้ใน 1 คลิก
4. **Phase 3 — Hover-to-Focus + Atomic Edit/Delete Arrow Pair (`src/arrowDocumentOps.ts`, `src/svgOverlayRenderer.ts`, `src/arrowsViewPlugin.ts`, `src/readingViewArrows.ts`, `src/main.ts`, `styles.css`)**
   - เพิ่มการชี้/แตะเส้นเพื่อโฟกัส (SVG Hitbox + `data-arrow-id`)
   - เพิ่มคำสั่งแก้ไขและลบลูกศรทั้งคู่ (Start + Ends + Box Closings) แบบ **Atomic Transaction** (`Cmd+Z` ย้อนกลับทีเดียวได้ครบ)

```mermaid
flowchart TD
    P0["Phase 0: Syntax Core (utils.ts: key=value, track?: number, Serializer)"]
    P1["Phase 1: Auto-Track Engine (svgPathGenerator.ts: assignMarginTracks)"]
    P2["Phase 2: Line Styles & Presets (svgOverlayRenderer.ts, settings.ts, quickInsertModal.ts)"]
    P3A["Phase 3A: Hover-to-Focus (Hitbox SVG, data-arrow-id, styles.css)"]
    P3B["Phase 3B: Edit/Delete Pair (arrowDocumentOps.ts, main.ts, quickInsertModal.ts)"]

    P0 --> P1
    P0 --> P2
    P1 --> P3A
    P2 --> P3B
    P0 --> P3B

    subgraph Runtime ["Rendering & Editing Hosts"]
        AM["arrowsManager.ts (Live Preview)"]
        AVP["arrowsViewPlugin.ts (CM6 Decorations)"]
        RV["readingViewArrows.ts (Reading View)"]
    end

    P1 --> AM
    P1 --> RV
    P2 --> AM
    P2 --> RV
    P3A --> AVP
    P3A --> RV
```

---

## 2. Phase 0 — Syntax Parser & Serializer Specification

### 2.1 Data Model (`src/utils.ts`)

```ts
export type ArrowLineStyle = "solid" | "dashed" | "dotted";

export interface ArrowIdentifierData {
    identifier: string;
    arrowSource: string;
    isStart: boolean;
    opacity: number;
    color?: string;
    boxColor?: string;
    type?: string;
    track?: number; // เปลี่ยนจาก default 0 เป็น undefined เพื่อแยก "Auto-Track" vs "ล็อกเลน 0"
    arrowArrowhead?: string;
    isBox?: boolean;
    isBoxClosing?: boolean;
    label?: string;
    labelOrientation?: LabelOrientation;
    lineStyle?: ArrowLineStyle; // default omitted / "solid" ตอนเรนเดอร์
}
```

> **เหตุผลสำคัญ:** เดิม `track` ถูกตั้งเริ่มต้นเป็น `0` เสมอ ทำให้ Phase 1 แยกไม่ออกระหว่าง `{a1|blue}` (ไม่ได้ระบุเลน → ควรจัดอัตโนมัติ) กับ `{a1|blue|0}` (ตั้งใจล็อกไว้ที่เลน 0) การเปลี่ยนเป็น `track?: number` จึงต้องทำตั้งแต่ Phase 0

### 2.2 กติกาการ Parse แบบ Key-Value First (Backward Compatible 100%)

ใน `arrowSourceToArrowIdentifierData(arrowSource: string)` สำหรับ **Start Tag**:

1. **ตรวจจับ `key=value` (และ `key:` สำหรับ `label:` เพื่อรองรับของเดิม) ก่อนเสมอ:**
   - `label=<text>` หรือ `label:<text>` → `result.label`
   - `style=solid|dashed|dotted` → `result.lineStyle`
   - `orient=vertical|horizontal` → `result.labelOrientation` *(และยังรองรับคำเดี่ยว `vertical` / `horizontal` แบบเดิม)*
   - `track=<0..30>` → `result.track` (ตรวจช่วง `0..30` เป็นจำนวนเต็ม) *(และยังรองรับเลขจำนวนเต็มแบบเดิม)*
   - `opacity=<0..1>` → `result.opacity` *(และยังรองรับทศนิยม `(0, 1)` แบบเดิม)*
   - `type=<margin|diagonal|straight[,box]|box>` → `result.type` และ `result.isBox` *(และยังรองรับ keyword เดิม)*
   - `color=<css[,boxCss]>` → `result.color` และ `result.boxColor` *(และยังรองรับ positional color แบบเดิม)*
   - `head=arrow|no-arrow` → `result.arrowArrowhead` *(และยังรองรับ `arrow` / `no-arrow` เดิม)*
2. **การป้องกัน Option แปลกปลอมชนกับชื่อสี:**
   - หากพบ token ที่มี `=` เช่น `foo=bar` แต่ไม่อยู่ในรายการ key ที่รู้จัก ให้ **ข้ามอย่างปลอดภัย (ignore)** ห้ามตกไปเป็น `result.color`
3. **การคงพฤติกรรม End Tag และ Closing Tag เดิม:**
   - `{id}`, `{id|no-arrow}`, `{id|box}`, `{id|box|no-arrow}`, `{id|box|#color}`, และ `{/id}` ต้องทำงานเหมือนเดิมทุกประการ

### 2.3 Central Serializer (`src/utils.ts`)

เพิ่มฟังก์ชันกลางเพื่อเป็น **Single Source of Truth** ร่วมกันระหว่าง `QuickInsertArrowModal` (Phase 0/2) และ `Edit Arrow` (Phase 3):

- `serializeArrowStartTag(data: ArrowStartTagInput, defaultLabelOrientation?: LabelOrientation): string`
  - สร้างรูปแบบที่กระชับและอ่านง่าย: `{id|color[, boxColor]|[type]|[track]|[arrow]|[style=dashed|dotted]|[label=...]|[vertical|horizontal]}`
  - ละเว้นค่าที่เป็น Default เพื่อไม่ให้แท็กรก เช่น `margin` (default type), `solid` (default lineStyle), `opacity = 1`, `no-arrow` บน start tag, `track === undefined`, และ `labelOrientation === defaultLabelOrientation`
- `serializeArrowEndTag(data: ArrowEndTagInput): string`
  - สร้าง `{id}`, `{id|box}`, `{id|no-arrow}`, `{id|box|no-arrow}`, หรือ `{id|box|boxColor}`
- ปรับ `QuickInsertArrowModal.submit()` ใน `src/quickInsertModal.ts` ให้เรียกใช้ `serializeArrowStartTag` และ `serializeArrowEndTag` แทนการต่อสตริงเอง

---

## 3. Phase 1 — Auto-Track สำหรับ Margin Arrows (Layout Math Engine)

### 3.1 Pure Function (`src/svgPathGenerator.ts`)

เพิ่มฟังก์ชันบริสุทธิ์ (Pure Function) สำหรับจัดเลนลูกศร Margin:

```ts
export interface MarginTrackItem {
    key: string;
    minY: number;
    maxY: number;
    explicitTrack?: number;
}

export function assignMarginTracks(
    items: MarginTrackItem[],
    availableGutter: number
): Map<string, number>
```

**อัลกอริทึม (Interval Graph Coloring):**
1. **จองเลนที่ผู้ใช้ระบุเองก่อน (`explicitTrack !== undefined`):**
   - Clamp ค่าให้อยู่ในช่วง `0..30` และบันทึกช่วง `[minY - pad, maxY + pad]` (เช่น `pad = 8px`) ลงในตารางของเลนนั้น
2. **จัดเรียงรายการ Auto (`explicitTrack === undefined`):**
   - เรียงตาม `minY` จากน้อยไปมาก (บนลงล่าง)
   - กรณี `minY` ใกล้กัน/เท่ากัน ให้เรียงตามความสูงช่วง `(maxY - minY)` จากน้อยไปมาก เพื่อให้ **ลูกศรช่วงสั้นอยู่เลนในใกล้ข้อความ** และ **ลูกศรช่วงยาวอยู่เลนนอก** ลดโอกาสเส้นตัดกัน
3. **กำหนดระยะห่างเลนแบบ Adaptive ตาม `availableGutter`:**
   - Desktop (`availableGutter >= 60`): ใช้ `step = 3` (ระยะห่าง ~10.5px ต่อเลน เพราะ `desiredDepth = 18 + track * 3.5`)
   - Mobile / จอแคบ: ใช้ `step = 5` (หรือปรับให้กระจายภายในช่วง `0..30` พอดีกับพื้นที่ gutter)
4. **เลือกเลนว่างต่ำสุด:**
   - ไล่ตรวจ `t` ใน `[0, step, 2 * step, ... <= 30]` เพื่อหาเลนที่ไม่มีช่วงทับซ้อนกับ `[minY - pad, maxY + pad]`
   - หากทุกเลนเต็ม (กรณีซ้อนหนาแน่นมาก) ให้เลือกเลนที่ซ้อนทับน้อยที่สุดเป็น fallback

### 3.2 การเชื่อมต่อกับ Live Preview & Reading View

- **`src/arrowsManager.ts` (`drawArrows`)** และ **`src/readingViewArrows.ts` (`render`)**:
  - เปลี่ยนการวาด Margin Arrows เป็น **2-Pass Lightweight Loop**:
    - **Pass 1:** คำนวณ `startPoint.y`, `endPoint.y` ของลูกศร Margin ทั้งหมดที่มองเห็น แล้วรวบรวมเป็น `MarginTrackItem[]`
    - **Pass 2:** เรียก `assignMarginTracks(marginItems, availableGutter)` เพื่อรับ `trackMap` แล้วส่งค่า `resolvedTrack` เข้า `buildMarginArrowPath()`
  - ใน Reading View ใช้พิกัด `startPoint.y` / `endPoint.y` ที่คำนวณจาก DOM หรือ Cache/Offscreen เพื่อให้ตำแหน่งเลนนิ่งขณะเลื่อนหน้าจอที่มี Virtualization

---

## 4. Phase 2 — Line Styles (`solid` / `dashed` / `dotted`) + Presets

### 4.1 Native SVG Line Styles (`src/svgOverlayRenderer.ts`)

- เพิ่ม `lineStyle?: ArrowLineStyle` ใน `ArrowRenderSpec` และรวมเข้าใน `signature` เพื่อให้อนุญาตอัปเดต DOM เฉพาะเมื่อรูปแบบเส้นเปลี่ยน
- ใน `applyPathAttributes()`:
  - `"dashed"` → `pathEl.setAttribute("stroke-dasharray", "7 5")`
  - `"dotted"` → `pathEl.setAttribute("stroke-dasharray", "2 5")` (ทำงานร่วมกับ `stroke-linecap="round"` เพื่อได้จุดกลมคมชัด)
  - `"solid"` หรือไม่ระบุ → `pathEl.removeAttribute("stroke-dasharray")`
- ส่ง `lineStyle` จากทั้ง `ArrowsManager` และ `ReadingViewArrowsManager` เข้า `specs`

### 4.2 Settings & Presets (`src/settings.ts`)

```ts
export interface ArrowPreset {
    id: string;
    name: string;
    color: string;
    boxColor?: string;
    arrowType: string;
    lineStyle: ArrowLineStyle;
    arrowhead: "default" | "double";
    labelOrientation?: LabelOrientation;
}
```

- เพิ่ม `presets: ArrowPreset[]` ใน `ArrowsPluginSettings` พร้อมชุดเริ่มต้นที่ใช้งานบ่อย เช่น:
  1. **Main Flow**: น้ำเงิน `#1e90ff`, `straight,box`, `solid`, `default`
  2. **Fault / Alarm**: แดง `#ef4444`, `margin`, `dashed`, `default`, `vertical`
  3. **Reference**: ม่วง `#a855f7`, `diagonal`, `dotted`, `default`
- **Safe Migration ใน `loadSettings()`:** หากไฟล์ `data.json` เดิมยังไม่มีฟิลด์ `presets` ให้เติมชุดเริ่มต้นให้อัตโนมัติโดยไม่ทับค่าตั้งเดิมอื่น
- เพิ่มส่วนจัดการ Presets ใน `ArrowsSettingTab`: แสดงรายการ Preset, ปุ่มเพิ่ม/แก้ไข/ลบ Preset, และปุ่ม Reset Default Presets

### 4.3 Quick Insert Modal (`src/quickInsertModal.ts`)

- เพิ่มแถบ **Preset Chips** ด้านบนของโหมด Start (กดปุ่มเดียวกรอกค่า `arrowType`, `color`, `boxColor`, `lineStyle`, `arrowhead`, `labelOrientation` ให้อัตโนมัติ)
- เพิ่ม **Line Style** Segmented Control (`Solid` / `Dashed` / `Dotted`)

---

## 5. Phase 3 — Hover-to-Focus + Atomic Edit/Delete Arrow Pair

### 5.1 Hover-to-Focus (`src/svgOverlayRenderer.ts`, `src/arrowsViewPlugin.ts`, `src/readingViewArrows.ts`, `styles.css`)

- เพิ่ม `arrowId: string` ใน `ArrowRenderSpec`
- **Hitbox & Attributes ใน SVG (`SvgOverlayRenderer`):**
  - คง `.more-arrows-svg { pointer-events: none; }` ไว้เหมือนเดิมเพื่อไม่ขวางการลากคลุมข้อความในโน้ต
  - สำหรับลูกศรแต่ละเส้น ให้สร้าง `<path class="more-arrows-hitbox">` โปร่งใส (`stroke="transparent"`, `stroke-width="14"`, `pointer-events="stroke"`) ซ้อนทับเส้นจริง พร้อมใส่ `data-arrow-id="<id>"` ทั้งบน `<path>`, `<path class="more-arrows-hitbox">` และ `<g class="more-arrows-label">`
  - ติด `data-arrow-id="<id>"` บน `PrettifiedCircle` / `.arrow-box` ใน Live Preview (`src/arrowsViewPlugin.ts`) และ `.more-arrows-rv-token` / `.more-arrows-rv-box` ใน Reading View (`src/readingViewArrows.ts`) ด้วย
- **Focus State & Styling (`styles.css`):**
  - Desktop: เมื่อ `pointerenter` บน hitbox, label, dot, หรือ box ให้ตั้งค่าสถานะโฟกัสให้กับ `arrowId` นั้น (เพิ่ม class `has-active-focus` บน container/SVG และ `is-focused` ให้ element ที่มี `data-arrow-id` ตรงกัน) และล้างเมื่อ `pointerleave`
  - Mobile: รองรับการแตะ (tap) บน hitbox หรือ label เพื่อสลับเปิด/ปิดโฟกัส (และล้างเมื่อแตะพื้นที่ว่าง)
  - CSS: เมื่อมี `has-active-focus` ให้ลูกศรที่ไม่ได้เลือกจางลง (`opacity: 0.18`) ส่วนเส้นที่ `is-focused` ชัดเต็มที่และเส้นหนาขึ้นเล็กน้อย

### 5.2 Edit & Delete Arrow Pair (`src/arrowDocumentOps.ts`, `src/quickInsertModal.ts`, `src/main.ts`)

สร้างโมดูลใหม่ `src/arrowDocumentOps.ts` แยก logic การจัดการข้อความในเอกสารออกจาก UI:

- `scanDocumentArrowTokens(docText: string)`:
  - สแกนหาทุก `{...}` พร้อมตำแหน่ง `{ from, to, raw, data }` โดยข้าม fenced code blocks (` ``` `), inline code (`` ` ``), และ math blocks (`$$`)
- `findArrowIdAtOffset(docText: string, offset: number)`:
  - หา `identifier` ที่เคอร์เซอร์กำลังวางอยู่ (ทั้งกรณีอยู่บนแท็ก `{...}` หรืออยู่ข้างในข้อความของกล่อง `{id|...}...{/id}`)
- `buildEditArrowChanges(docText: string, oldId: string, updatedStart: ArrowStartTagInput, newId: string, defaultOrientation)`:
  - สร้างชุดการแก้ไขข้อความ (เรียง offset) สำหรับ:
    1. แท็กต้นทาง `{oldId|...}` → แปลงเป็นแท็กใหม่ผ่าน `serializeArrowStartTag`
    2. แท็กปลายทางทั้งหมดของ `oldId` → อัปเดต ID ใหม่ (และปรับ `{newId|box}` / `{/newId}` กรณีเปลี่ยนชนิด Box หรือ Rename ID)
    3. แท็กปิดกล่อง `{/oldId}` → `{/newId}` (หรือลบออกถ้าเปลี่ยนจาก Box เป็นลูกศรปกติ)
- `buildDeleteArrowChanges(docText: string, targetId: string)`:
  - ลบแท็ก `{targetId|...}`, `{targetId...}`, และ `{/targetId}` ทุกตัวในเอกสาร โดย **คงข้อความที่อยู่ภายใน Box ไว้ครบถ้วน** และเก็บช่องว่างรอบจุดที่ลบให้สะอาด
- **Atomic Transaction:**
  - ใช้ `editor.cm.dispatch({ changes })` (หรือเรียงลำดับแก้จาก offset มากไปน้อยใน transaction เดียว) เพื่อให้ผู้ใช้กด `Cmd+Z` (Undo) ครั้งเดียวแล้วคืนค่ากลับครบทุกจุด
- **Modal & Commands (`src/quickInsertModal.ts`, `src/main.ts`):**
  - ขยาย `QuickInsertArrowModal` ให้รองรับโหมด `"edit"` (โหลดค่าปัจจุบันของลูกศรมาแสดงในฟอร์มเพื่อแก้)
  - หากเรียก Edit/Delete ตอนเคอร์เซอร์ไม่ได้วางบนลูกศร ให้เปิดรายการเลือก ID ที่มีอยู่ในโน้ต (Arrow Picker Modal)
  - ลงทะเบียนคำสั่งใน `src/main.ts`:
    - `edit-arrow`: `"Edit arrow (Update start & ends)"`
    - `delete-arrow`: `"Delete arrow (Remove start & ends)"`

---

## 6. แผนการตรวจสอบและ Deploy (Verification & Deployment Checklist)

ทุก Phase หลังแก้ไขเสร็จต้องผ่านขั้นตอนต่อไปนี้ก่อนเริ่ม Phase ถัดไป:

```bash
export PATH="/Users/apple/.nvm/versions/node/v24.14.0/bin:$PATH"
cd /Users/apple/code/obsidian-custom/more-arrows
npm run build && npm run deploy
```

| Phase | เกณฑ์การตรวจรับ (Verification Criteria) |
| :--- | :--- |
| **Phase 0** | 1. Build ผ่าน 0 errors<br>2. Round-trip parse + serialize ผ่านทั้งแท็กแบบเดิมและ `key=value`<br>3. `{a1\|blue}` ให้ `track === undefined` ส่วน `{a1\|blue\|0}` ให้ `track === 0`<br>4. Option แปลกปลอม `foo=bar` ไม่ถูกตีความเป็นสี<br>5. โน้ตทดสอบเดิมแสดงผลเหมือนเดิม 100% |
| **Phase 1** | 1. ลูกศร Margin 3–5 เส้นที่ช่วงบรรทัดทับกันแยกเลนอัตโนมัติทั้ง Live Preview และ Reading View<br>2. ลูกศรที่ระบุ `\|0` หรือ `\|15` เองยังคงอยู่เลนตามที่กำหนด<br>3. จอแคบ (Mobile) ไม่ล้นขอบซ้าย |
| **Phase 2** | 1. เส้น `solid`, `dashed`, `dotted` แสดงผลเหมือนกันทั้ง Live Preview และ Reading View<br>2. เพิ่ม/แก้/ลบ Preset ใน Settings แล้วจำค่าได้<br>3. กด Preset Chip ใน Quick Insert แล้วกรอกฟอร์มให้อัตโนมัติ |
| **Phase 3** | 1. ชี้เมาส์/แตะเส้น, Label, Dot, Box แล้วไฮไลต์ ID นั้นและหรี่เส้นอื่นลง โดยยังคลุมข้อความได้ปกติ<br>2. Edit Arrow แก้สี/Label/ชนิด/Rename ID ได้ทั้ง Start & Ends พร้อมกัน และ Undo ทีเดียวกลับหมด<br>3. Delete Arrow ลบแท็กครบทุกจุดโดยข้อความใน Box ไม่หาย |
