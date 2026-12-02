# คู่มือการ Build และติดตั้งปลั๊กอิน MoreArrows (MacBook & iPhone via iCloud)

เอกสารนี้สรุปโครงสร้างซอร์สโค้ดสถาปัตยกรรม **Container-Scoped Native SVG Overlay** (ถอด `leaderline` และ `patch-package` ออกแล้ว) วิธีคอมไพล์ (Build) บน MacBook และขั้นตอนการนำปลั๊กอินไปใช้งานทั้งบน MacBook และ iPhone ผ่าน iCloud Drive

---

## 1. โครงสร้างโค้ด (Architecture Map — Native SVG)

ซอร์สโค้ดหลักอยู่ในโฟลเดอร์ `src/` โดยเขียนด้วย TypeScript และวาดเส้นผ่าน Native SVG (`<svg class="more-arrows-svg">`) ที่ฝังอยู่ภายใน `.cm-sizer` ของ CodeMirror 6:

| ไฟล์ / โฟลเดอร์ | หน้าที่ (Role) |
| :--- | :--- |
| `src/main.ts` | จุดเริ่มต้นของปลั๊กอิน (`ArrowsPlugin`) ทำหน้าที่โหลด Settings และลงทะเบียน Editor Extension |
| `src/arrowsViewPlugin.ts` | CodeMirror 6 `ViewPlugin` ที่สร้าง `<svg class="more-arrows-svg">` ใน `.cm-sizer`, จับขนาดจอด้วย `ResizeObserver` + `requestAnimationFrame`, ตรวจจับ `{...}` และแปลงเป็น Widget (`●` / กล่อง) |
| `src/matchDecoratorAll.ts` | ตัวช่วยสแกนข้อความทั้งไฟล์ (ดัดแปลงจาก `MatchDecorator`) เพื่อให้วาดลูกศรข้ามส่วนที่เลื่อนพ้นหน้าจอได้ |
| `src/arrowsManager.ts` | ตัวจัดการ `<defs>` (`<marker>` หัวลูกศร/จุดวงกลม), คำนวณพิกัดใน `svgHost`, รองรับตำแหน่ง offscreen ผ่าน `view.lineBlockAt`, และสร้าง/อัปเดต/ลบ `<path>` |
| `src/svgPathGenerator.ts` | ตัวคำนวณเรขาคณิต SVG path แบบ pure function (`buildMarginArrowPath` พร้อม Radius Clamping & Adaptive Gutter, `buildDiagonalArrowPath` พร้อม Gravity ตามระยะจริง, และ `buildStraightArrowPath`) |
| `src/arrowsConfig.ts` | จัดการ Configuration State ของ CodeMirror (`Facet` และ `Compartment`) |
| `src/settings.ts` | หน้าตั้งค่าปลั๊กอินใน Obsidian (`ArrowsSettingTab`) เช่น สีเริ่มต้น สไตล์ลูกศรแนวทแยง (`DiagonalArrowStyle`) และชุดสีที่กำหนดเอง |
| `src/utils.ts` | ฟังก์ชันช่วยเหลือ (แปลง syntax `{...}`, ตรวจบริบทที่ยกเว้น, คำนวณสี, เช็กตำแหน่ง offscreen) |
| `src/consts.ts` | ค่าคงที่ของ CSS classes, ขนาดเส้น (`ARROW_STROKE_WIDTH`) และชนิดของลูกศร (`diagonal`, `margin`, `straight`, `arrow`, `no-arrow`, `disc`, `box`) |

---

## 2. วิธี Build บน MacBook (Build Commands)

> **ข้อสำคัญ**: ใช้ **Node.js `v24.14.0`** จาก `nvm` (ตรงกับสภาพแวดล้อม CI) เพื่อความเข้ากันได้กับ `esbuild 0.14.47` และ `typescript 4.7.4`

### เตรียม Environment และติดตั้ง Dependencies (ทำครั้งแรกหรือเมื่อแก้แพ็กเกจ)
```bash
export PATH="/Users/apple/.nvm/versions/node/v24.14.0/bin:$PATH"
cd /Users/apple/.gemini/antigravity/scratch/more-arrows
node -v   # ควรแสดง v24.14.0
npm ci    # ติดตั้ง devDependencies ตาม package-lock.json
```

### สั่ง Build สำหรับใช้งานจริง (Production Build)
```bash
export PATH="/Users/apple/.nvm/versions/node/v24.14.0/bin:$PATH"
cd /Users/apple/.gemini/antigravity/scratch/more-arrows
npm run build
```
คำสั่งนี้จะรัน `tsc -noEmit -skipLibCheck` เพื่อตรวจ TypeScript จากนั้นใช้ `esbuild` มัดรวมโค้ดออกมาเป็นไฟล์ `main.js`

### โหมดพัฒนา (Watch Mode)
ระหว่างกำลังแก้ไขโค้ด สามารถรันคำสั่งนี้ค้างไว้เพื่อให้ Build ใหม่อัตโนมัติทุกครั้งที่บันทึกไฟล์:
```bash
export PATH="/Users/apple/.nvm/versions/node/v24.14.0/bin:$PATH"
cd /Users/apple/.gemini/antigravity/scratch/more-arrows
npm run dev
```

---

## 3. วิธีติดตั้งและ Sync ไป iPhone ผ่าน iCloud Drive

Obsidian ต้องการไฟล์ผลลัพธ์ (Build Artifacts) เพียง **3 ไฟล์** จากโฟลเดอร์โปรเจกต์:
1. `main.js`
2. `manifest.json`
3. `styles.css`

### ขั้นตอนที่ 1: คัดลอกไฟล์ไปที่ iCloud Vault บน MacBook
โฟลเดอร์ปลั๊กอินของ Obsidian บน iCloud สำหรับ Vault **`Engineering Work library`** อยู่ที่:
`~/Library/Mobile Documents/iCloud~md~obsidian/Documents/Engineering Work library/.obsidian/plugins/more-arrows/`

รันคำสั่งต่อไปนี้:
```bash
VAULT_PLUGIN_DIR="$HOME/Library/Mobile Documents/iCloud~md~obsidian/Documents/Engineering Work library/.obsidian/plugins/more-arrows"
mkdir -p "$VAULT_PLUGIN_DIR"
cp /Users/apple/.gemini/antigravity/scratch/more-arrows/{main.js,manifest.json,styles.css} "$VAULT_PLUGIN_DIR/"
```

### ขั้นตอนที่ 2: เปิดใช้งานบน MacBook
1. เปิด Obsidian บน MacBook
2. ไปที่ **Settings → Community plugins** → เปิดสวิตช์ **MoreArrows**
   * หากเป็นการ Build ทับเวอร์ชันเดิม ให้ปิดแล้วเปิดสวิตช์ **MoreArrows** ใหม่ หรือใช้คำสั่ง `Reload app without saving` เพื่อโหลด `main.js` และ `styles.css` ใหม่

### ขั้นตอนที่ 3: เปิดใช้งานบน iPhone
1. รอให้ iCloud Drive ซิงก์ไฟล์ทั้ง 3 ไฟล์ลง iPhone (หากยังไม่มา สามารถเปิดแอป **Files** บน iPhone เข้าไปที่ `iCloud Drive → Obsidian → Engineering Work library` เพื่อกระตุ้นการดาวน์โหลด)
2. เปิดแอป Obsidian บน iPhone → **Settings → Community plugins** → ปิด-เปิดสวิตช์ **MoreArrows** ใหม่หลังอัปเดตไฟล์
3. ทดสอบเปิดโน้ต `MoreArrows-Baseline-Test.md` ในโหมด **Live Preview**

---

## 4. วิธีดึงอัปเดตจากต้นฉบับ (Sync with Upstream)

โปรเจกต์นี้ตั้งค่า Remote ไว้ 2 ทาง คือ `origin` (Fork ของคุณที่ `Jetsadaporn87/more-arrows`) และ `upstream` (ต้นฉบับ `Atelier-Recherche/more-arrows`)

หากต้องการดึงโค้ดอัปเดตจากต้นฉบับ:
```bash
cd /Users/apple/.gemini/antigravity/scratch/more-arrows
git fetch upstream
git merge upstream/main
```
หมายเหตุ: เนื่องจาก Fork นี้ได้รื้อ `leaderline` และเปลี่ยนระบบวาดเส้นเป็น Native SVG แล้ว หาก merge จาก upstream ในอนาคตควรตรวจ conflict ใน `package.json`, `src/arrowsManager.ts`, `src/arrowsViewPlugin.ts`, และ `styles.css` ก่อน Build ใหม่
