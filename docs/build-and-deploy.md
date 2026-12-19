# คู่มือการ Build และติดตั้งปลั๊กอิน MoreArrows (MacBook & iPhone via iCloud)

เอกสารนี้สรุปโครงสร้างซอร์สโค้ดสถาปัตยกรรม **Container-Scoped Native SVG Overlay** (รองรับทั้ง **Live Preview**, **Reading View**, **Arrow Labels** และ **Quick Insert**) พร้อมคำสั่ง Build & Deploy ลง Vault ผ่าน iCloud Drive

---

## 1. โครงสร้างโค้ด (Architecture Map — Native SVG)

| ไฟล์ / โฟลเดอร์ | หน้าที่ (Role) |
| :--- | :--- |
| `src/main.ts` | จุดเริ่มต้นของปลั๊กอิน (`ArrowsPlugin`) ลงทะเบียน Live Preview Extension, Reading View Post-Processor และคำสั่ง Quick Insert |
| `src/arrowsViewPlugin.ts` | CodeMirror 6 `ViewPlugin` สำหรับ Live Preview สร้าง `<svg class="more-arrows-svg">` ใน `.cm-sizer` พร้อม `ResizeObserver` และ `requestAnimationFrame` |
| `src/arrowsManager.ts` | คำนวณตำแหน่ง Anchor ใน CodeMirror 6 (รวมถึง offscreen ผ่าน `view.lineBlockAt`) แล้วส่งสเปกไปวาดผ่าน `SvgOverlayRenderer` |
| `src/readingViewArrows.ts` | ตัวรองรับ **Reading View** ใช้ `MarkdownPostProcessor` แปลง `{...}` และกล่อง `box` แล้ววาดเส้นบน `<svg class="more-arrows-svg">` ใน `.markdown-preview-sizer` |
| `src/svgOverlayRenderer.ts` | ตัววาด SVG กลางที่ใช้ร่วมกันทั้ง Live Preview และ Reading View จัดการ `<defs>` (`<marker>`), `<path>` และป้ายกำกับ **Arrow Labels** (`<rect>` + `<text>`) |
| `src/svgPathGenerator.ts` | ตัวคำนวณเรขาคณิต SVG path แบบ pure function (`buildMarginArrowPath` พร้อม Radius Clamping & Adaptive Gutter, `buildDiagonalArrowPath` พร้อม Right-Edge Bypass, `buildStraightArrowPath`) และคืนพิกัด `labelPoint` |
| `src/quickInsertModal.ts` | หน้าต่าง Modal และคำสั่งลัด **Quick Insert** (รัน ID อัตโนมัติ, แถบเลือกสีสำหรับมือถือ, ใส่ป้ายกำกับ และวางปลายทางคู่กันใน 1 แตะ) |
| `src/matchDecoratorAll.ts` | ตัวช่วยสแกนข้อความทั้งไฟล์สำหรับ Live Preview เพื่อจับคู่ลูกศรระยะยาวข้ามหน้าจอ |
| `src/arrowsConfig.ts` | จัดการ Configuration State ของ CodeMirror (`Facet` และ `Compartment`) |
| `src/settings.ts` | หน้าตั้งค่าปลั๊กอินใน Obsidian (`ArrowsSettingTab`) |
| `src/utils.ts` | Syntax parser (`arrowSourceToArrowIdentifierData` รองรับ `|label=...` / `|label:...`), ตรวจบริบทที่ยกเว้น และคำนวณสี |
| `src/consts.ts` | ค่าคงที่ของ CSS classes, ขนาดเส้น (`ARROW_STROKE_WIDTH`) และชนิดลูกศร |
| `scripts/deploy.mjs` | สคริปต์คัดลอก `main.js`, `manifest.json`, `styles.css` ลง Vault เป้าหมายอัตโนมัติ |

---

## 2. ฟีเจอร์หลักเพิ่มเติมใน Fork นี้

### 2.1 ป้ายกำกับบนเส้นลูกศร (Arrow Labels)
เพิ่ม `|label=ข้อความ` หรือ `|label:ข้อความ` ในแท็กต้นทางได้กับลูกศรทุกแบบ เช่น:
* `{a1|#ef4444|diagonal|label=ถ้าไฟดับ}` → `{a1}`
* `{a2|#3b82f6, #60a5fa|straight,box|label=24V DC}Control Relay{/a2}` → `{a2|box}Solenoid Valve{/a2}`
* `{a3|#22c55e|margin|label=เชื่อมข้ามย่อหน้า}` → `{a3}`

### 2.2 คำสั่ง Quick Insert (เหมาะสำหรับ MacBook & iPhone Mobile Toolbar)
เรียกได้จาก **Command Palette** (`Cmd + P`) หรือปักหมุดไว้บน **Mobile Toolbar** ของ Obsidian iPhone (**Settings → Mobile → Manage toolbar options**):
1. **MoreArrows Studio: Insert arrow (Quick Insert)** — เปิดหน้าต่างเลือกชนิดเส้น, สี (ปุ่มวงกลมแตะง่าย), ป้ายกำกับ และรัน ID (`a1`, `a2`...) ให้อัตโนมัติ (ถ้าคลุมข้อความไว้จะตั้งเป็นโหมด `box` ให้ทันที)
2. **MoreArrows Studio: Insert matching arrow end** — แตะครั้งเดียวเพื่อวางแท็กปลายทาง `{id}` (หรือครอบ `{id|box}...{/id}`) ให้ตรงกับต้นทางล่าสุดในโน้ตโดยไม่ต้องเปิดหน้าต่าง
3. **MoreArrows Studio: Wrap selection as arrow box** — เปิด Quick Insert ในโหมดสร้างกล่องทันที

### 2.3 รองรับ Reading View
สลับระหว่าง **Live Preview** และ **Reading View** ได้ทั้งบน MacBook และ iPhone โดยลูกศร, กล่อง `box`, ป้ายกำกับ `label` และฟีเจอร์แตะจุด `●` เพื่อเลื่อนไปหาอีกปลายหนึ่งทำงานเหมือนกันทั้งสองโหมด

---

## 3. วิธี Build และ Deploy บน MacBook

> **ข้อสำคัญ**: ใช้ **Node.js `v24.14.0`** จาก `nvm`

### Build + Deploy ลง Vault `Engineering Work library` ในคำสั่งเดียว
```bash
export PATH="/Users/apple/.nvm/versions/node/v24.14.0/bin:$PATH"
cd /Users/apple/Code/obsidian-custom/more-arrows
npm run deploy
```
*(หากต้องการ Deploy ไปยัง Vault อื่น สามารถกำหนดตัวแปรได้ เช่น `OBSIDIAN_VAULT="/path/to/vault" npm run deploy`)*

### คำสั่ง Build / Dev แยก
```bash
export PATH="/Users/apple/.nvm/versions/node/v24.14.0/bin:$PATH"
cd /Users/apple/Code/obsidian-custom/more-arrows
npm ci         # ติดตั้ง devDependencies
npm run build  # ตรวจ TypeScript และสร้าง main.js
npm run dev    # Watch mode (Build อัตโนมัติเมื่อแก้โค้ด)
```

---

## 4. ขั้นตอนอัปเดตบน MacBook และ iPhone ผ่าน iCloud Drive

1. หลังรัน `npm run deploy` ไฟล์ `main.js`, `manifest.json`, `styles.css` จะถูกคัดลอกไปที่:
   `~/Library/Mobile Documents/iCloud~md~obsidian/Documents/Engineering Work library/.obsidian/plugins/more-arrows-studio/`
2. **บน MacBook**: ไปที่ **Settings → Community plugins** → ปิด–เปิดสวิตช์ **MoreArrows Studio** ใหม่ (หรือ `Reload app without saving`)
3. **บน iPhone**: รอ iCloud Drive ซิงก์ไฟล์เสร็จ → ปิด–เปิดสวิตช์ **MoreArrows Studio** ใหม่ → ทดสอบทั้ง **Live Preview** และ **Reading View** บนโน้ต `MoreArrows-Baseline-Test.md`

---

## 5. วิธีดึงอัปเดตจากต้นฉบับ (Sync with Upstream)

```bash
cd /Users/apple/Code/obsidian-custom/more-arrows
git fetch upstream
git merge upstream/main
```
