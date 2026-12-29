import type { EditorView } from "@codemirror/view";
import { ItemView, MarkdownView, Modal, Notice, Platform, setIcon } from "obsidian";
import type ArrowsPlugin from "./main";
import { analyzeDocumentSnapshot, DocumentAnalysisSnapshot } from "./arrowDocumentOps";
import { arrowsViewPlugin, getCachedLivePreviewScan } from "./arrowsViewPlugin";
import { applyAtomicTextChangesWithOutcome, captureAuthoritativeEditorRevision } from "./quickInsertModal";
import { BranchPoint, inspectorGroups, InspectorGroup, proposeBranchChange } from "./branchInspectorModel";
import { colorToEffectiveColor } from "./utils";
import type { DisplayOptions } from "./branchDisplay";

const TYPE = "more-arrows-branch-inspector";
const TITLE = "Branch Inspector";
const layerNames: Record<string, string> = {
	"#a855f7": "Reference",
	"#1e90ff": "Explanation",
	"#ef4444": "Problem",
	"#16a34a": "Action"
};

function button(parent: HTMLElement, icon: string, name: string, action: () => void, caption = "") {
	const b = parent.createEl("button", {
		cls: "ma-bi-button",
		attr: { type: "button", "aria-label": name, title: name }
	});
	if (icon) setIcon(b.createSpan({ cls: "ma-bi-icon" }), icon);
	if (caption) b.createSpan({ text: caption });
	b.onclick = action;
	return b;
}

function dot(el: HTMLElement, color: string) {
	const mark = el.createSpan({ cls: "ma-bi-dot" });
	if (CSS.supports("color", color)) mark.style.color = color;
	return mark;
}

function toggled(b: HTMLElement, value: boolean) {
	b.setAttribute("aria-pressed", String(value));
	return b;
}

export class BranchInspector {
	private pane?: HTMLElement;
	private sheet?: HTMLElement;
	private dialog?: Modal;
	private headers = new Map<MarkdownView, HTMLElement>();
	private md?: MarkdownView;
	private path?: string;
	private doc = "";
	private snapshot?: DocumentAnalysisSnapshot;
	private groups: InspectorGroup[] = [];
	private id = "";
	private branch: number | null = null;
	private history?: number;
	private focus = false;
	private hidden = new Set<string>();
	private stars = new Set<string>();
	private style: DisplayOptions["style"] = null;
	private side: DisplayOptions["side"] = null;
	private dash = false;
	private tab = 0;
	private frame = 0;
	private timer = 0;
	private observer?: MutationObserver;
	private dead = false;
	constructor(private plugin: ArrowsPlugin) {}

	register() {
		const owner = this;
		const plugin = this.plugin;
		const ws = plugin.app.workspace;
		plugin.registerView(
			TYPE,
			(leaf) =>
				new (class extends ItemView {
					getViewType() {
						return TYPE;
					}
					getDisplayText() {
						return TITLE;
					}
					getIcon() {
						return "git-branch";
					}
					async onOpen() {
						owner.pane = this.contentEl;
						this.contentEl.addClass("ma-bi-pane");
						owner.sync();
					}
					async onClose() {
						if (owner.pane === this.contentEl) {
							owner.pane = undefined;
							if (!owner.sheet) owner.reset();
						}
						this.contentEl.empty();
					}
				})(leaf)
		);
		plugin.addCommand({
			id: "open-branch-inspector",
			name: "Open Branch Inspector",
			callback: () => void this.open()
		});
		plugin.addRibbonIcon("git-branch", TITLE, () => void this.open());
		const schedule = () => {
			if (!this.pane && !this.sheet) return;
			window.clearTimeout(this.timer);
			this.timer = window.setTimeout(() => this.sync(), 100);
		};
		plugin.registerEvent(ws.on("file-open", schedule));
		plugin.registerEvent(ws.on("active-leaf-change", schedule));
		plugin.registerEvent(ws.on("layout-change", schedule));
		plugin.registerEvent(ws.on("editor-change", schedule));
		plugin.registerEvent(
			plugin.app.vault.on("modify", (file) => {
				if (file.path === this.path) schedule();
			})
		);
	}

	syncHeaders(views: Set<MarkdownView>) {
		for (const [view, b] of this.headers) {
			if (!views.has(view) || !b.isConnected) {
				b.remove();
				this.headers.delete(view);
			}
		}
		for (const view of views) {
			if (!this.headers.has(view)) {
				const b = view.addAction("list-tree", TITLE, () => void this.open(Platform.isMobile, view));
				if (b) this.headers.set(view, b);
			}
		}
	}

	async open(mobile = Platform.isMobile, view?: MarkdownView) {
		const ws = this.plugin.app.workspace;
		const target = view ?? ws.getActiveViewOfType(MarkdownView) ?? this.md;
		if (mobile) {
			if (!this.sheet) {
				const body = (target?.containerEl.ownerDocument ?? document).body;
				this.sheet = body.createDiv({
					cls: "ma-bi-sheet",
					attr: { role: "region", "aria-label": TITLE }
				});
				this.sheet.dataset.size = "half";
			}
		} else {
			const leaf = ws.getLeavesOfType(TYPE)[0] ?? ws.getRightLeaf(false);
			if (!leaf) return;
			if (leaf.view.getViewType() !== TYPE) await leaf.setViewState({ type: TYPE, active: true });
			await ws.revealLeaf(leaf);
		}
		this.sync(target);
		const selected = target && this.plugin.connectionController.getInspectorPick(target);
		if (selected && this.group && target) this.pick(target, selected.id, selected.ordinal);
	}

	private closeSheet() {
		this.sheet?.remove();
		this.sheet = undefined;
		if (!this.pane) this.reset();
	}

	destroy() {
		this.dead = true;
		this.closeSheet();
		this.reset();
		this.plugin.app.workspace.detachLeavesOfType(TYPE);
		for (const btn of this.headers.values()) btn.remove();
		this.headers.clear();
	}

	// Do not dispatch a full decoration refresh for a route-only change.
	private redraw() {
		if (!this.md || !this.md.containerEl.isConnected) return;
		if (this.md.getMode() === "preview") this.plugin.readingViewManager.redrawInspectorPreview(this.md);
		else {
			const cm = (this.md.editor as unknown as { cm?: EditorView }).cm;
			cm?.plugin(arrowsViewPlugin)?.scheduleDraw();
		}
	}

	private reset() {
		this.dialog?.close();
		this.dialog = undefined;
		this.observer?.disconnect();
		window.cancelAnimationFrame(this.frame);
		window.clearTimeout(this.timer);
		this.frame = 0;
		const root = this.md?.containerEl;
		if (root) {
			root.querySelectorAll("[data-ma-bi]").forEach((el) => el.removeAttribute("data-ma-bi"));
			const redraw = !!root.dataset.maPreview;
			delete root.dataset.maPreview;
			delete root.dataset.maSide;
			delete root.dataset.maDash;
			if (redraw && !this.dead) this.redraw();
		}
		this.md = undefined;
		this.path = undefined;
		this.doc = this.id = "";
		this.groups = [];
		this.snapshot = undefined;
		this.stars.clear();
		this.hidden.clear();
		this.branch = null;
		this.history = undefined;
		this.focus = this.dash = false;
		this.style = this.side = null;
		this.tab = 0;
	}

	private read(md: MarkdownView) {
		return md.getMode() === "source" ? md.editor.getValue() : md.getViewData();
	}

	private sync(target?: MarkdownView) {
		if (this.dead || (!this.pane && !this.sheet)) return;
		const ws = this.plugin.app.workspace;
		const recent = ws.getMostRecentLeaf()?.view;
		const md =
			target ??
			ws.getActiveViewOfType(MarkdownView) ??
			(recent instanceof MarkdownView ? recent : this.md);
		if (
			!md?.file ||
			md.leaf.view !== md ||
			!md.containerEl.getClientRects().length ||
			!ws.getLeavesOfType("markdown").includes(md.leaf)
		) {
			this.reset();
			this.render();
			return;
		}
		if (this.md !== md || this.path !== md.file.path) {
			this.reset();
			this.md = md;
			this.path = md.file.path;
			this.observer = new MutationObserver(() => this.paintSoon());
			this.observer.observe(md.containerEl, {
				subtree: true,
				childList: true,
				attributes: true,
				attributeFilter: ["data-arrow-id", "data-arrow-branch"]
			});
		}
		const doc = this.read(md);
		if (!this.snapshot || this.doc !== doc) {
			this.doc = doc;
			const cm =
				md.getMode() === "source"
					? (captureAuthoritativeEditorRevision(md.editor, md).cm as EditorView | null)
					: null;
			this.snapshot =
				(cm && getCachedLivePreviewScan(cm.state)?.snapshot) || analyzeDocumentSnapshot(doc);
			this.groups = inspectorGroups(doc, this.snapshot);
			this.stars.clear();
			this.branch = null;
			if (!this.group || this.hidden.has(this.color(this.group))) {
				this.id = this.groups.find((g) => !this.hidden.has(this.color(g)))?.id ?? "";
			}
			if (!this.group) this.focus = false;
		}
		this.render();
	}

	private get group() {
		return this.groups.find((g) => g.id === this.id);
	}
	private color(g: InspectorGroup) {
		return colorToEffectiveColor(g.color, this.plugin.settings);
	}
	private key(g: InspectorGroup, p: BranchPoint) {
		return JSON.stringify([g.id, p.ordinal]);
	}

	pick(md: MarkdownView, id: string, ordinal: number | null) {
		if (!this.pane && !this.sheet) return;
		this.sync(md);
		const g = this.groups.find((g) => g.id === id);
		if (g) this.choose(g, ordinal);
	}

	private choose(g: InspectorGroup, ordinal: number | null, jump = false) {
		if (
			!this.groups.includes(g) ||
			!this.md ||
			this.md.leaf.view !== this.md ||
			this.md.file?.path !== this.path ||
			this.read(this.md) !== this.doc
		) {
			this.sync();
			new Notice("โน้ตเปลี่ยนแล้ว กรุณาเลือกอีกครั้ง");
			return;
		}
		const changedGroup = this.id !== g.id;
		this.hidden.delete(this.color(g));
		this.id = g.id;
		this.branch = ordinal !== null && g.ends[ordinal] ? ordinal : null;
		this.tab = 0;
		if (jump) {
			const mode = this.md.currentMode;
			this.history ??= mode.getScroll();
			const p = this.branch === null ? g.source : g.ends[this.branch];
			mode.applyScroll(Math.max(0, p.line - 2));
			if (this.sheet) this.sheet.dataset.size = "mini";
		}
		this.render();
		for (const root of [this.sheet, this.pane]) {
			const body = root?.querySelector<HTMLElement>(".ma-bi-body");
			if (!body) continue;
			if (changedGroup) body.scrollTop = 0;
			const active = body.querySelector<HTMLElement>(
				".ma-bi-arm button[aria-pressed=true]:first-child"
			);
			if (active) {
				const row = active.getBoundingClientRect();
				const bounds = body.getBoundingClientRect();
				if (row.top < bounds.top || row.bottom > bounds.bottom)
					body.scrollTop += row.top - bounds.top - bounds.height / 3;
			}
		}
	}

	private paintSoon() {
		if (this.frame || !this.md) return;
		this.frame = window.requestAnimationFrame(() => {
			this.frame = 0;
			if (!this.md) return;
			const off = new Set(this.groups.filter((g) => this.hidden.has(this.color(g))).map((g) => g.id));
			this.md.containerEl.querySelectorAll("[data-arrow-id]").forEach((el) => {
				const id = el.getAttribute("data-arrow-id")!;
				const arm = el.getAttribute("data-arrow-branch");
				const active =
					id === this.id &&
					(this.branch === null || !arm || arm === "start" || arm === String(this.branch));
				const state = off.has(id) ? "hidden" : active ? "chosen" : this.focus ? "dim" : "";
				if (state) el.setAttribute("data-ma-bi", state);
				else el.removeAttribute("data-ma-bi");
			});
		});
	}

	private preview() {
		const root = this.md?.containerEl;
		if (!root) return;
		if (this.style || this.side) root.dataset.maPreview = this.style ?? "native";
		else delete root.dataset.maPreview;
		if (this.side) root.dataset.maSide = this.side;
		else delete root.dataset.maSide;
		root.toggleAttribute("data-ma-dash", this.dash);
		this.redraw();
		this.render();
	}

	private render() {
		if (this.pane) this.panel(this.pane, false);
		if (this.sheet) this.panel(this.sheet, true);
		this.paintSoon();
	}

	private panel(root: HTMLElement, mobile: boolean) {
		const old = root.querySelector(".ma-bi-body")?.scrollTop ?? 0;
		root.empty();
		if (mobile) {
			const sizes = ["mini", "half", "tall"];
			const grip = button(root, "", "ปรับความสูง", () => {});
			grip.addClass("ma-bi-grip");
			let y = 0;
			const resize = (dy: number) => {
				const i = sizes.indexOf(root.dataset.size!);
				root.dataset.size =
					sizes[Math.abs(dy) < 12 ? (i + 1) % 3 : Math.max(0, Math.min(2, i + (dy < 0 ? 1 : -1)))];
				this.render();
			};
			grip.onpointerdown = (e) => {
				y = e.clientY;
				grip.setPointerCapture(e.pointerId);
			};
			grip.onpointerup = (e) => resize(e.clientY - y);
			grip.onclick = (e) => {
				if (!e.detail) resize(0);
			};
		}
		const head = root.createDiv({ cls: "ma-bi-row ma-bi-head" });
		const title = button(
			head,
			"git-branch",
			TITLE,
			() => {
				if (mobile) {
					root.dataset.size = root.dataset.size === "mini" ? "half" : "mini";
					this.render();
				} else this.search();
			},
			mobile && root.dataset.size === "mini" && this.group
				? this.branch === null
					? this.group.source.text
					: (this.group.ends[this.branch]?.text ?? TITLE)
				: TITLE
		);
		title.addClass("ma-bi-title");
		if (this.history !== undefined)
			button(head, "undo-2", "กลับตำแหน่งเดิม", () => {
				this.md?.currentMode.applyScroll(this.history!);
				this.history = undefined;
				this.render();
			});
		button(head, "search", "ค้นหาทุกกิ่ง", () => this.search());
		if (mobile) button(head, "x", "ปิด", () => this.closeSheet());
		if (!this.md || !this.groups.length) {
			root.createDiv({
				cls: "ma-bi-hint",
				text: this.md ? "ยังไม่พบกลุ่มที่เชื่อมครบในโน้ตนี้" : "เปิดโน้ตที่มีลูกศรเพื่อเริ่มใช้งาน"
			});
			return;
		}
		if (mobile) {
			const row = root.createDiv({ cls: "ma-bi-row ma-bi-tabs" });
			["Branch", "Layers", "รูปแบบเส้น"].forEach((text, i) =>
				toggled(
					button(
						row,
						"",
						text,
						() => {
							this.tab = i;
							const oldBody = root.querySelector(".ma-bi-body");
							if (oldBody) oldBody.scrollTop = 0;
							if (root.dataset.size === "mini") root.dataset.size = "half";
							this.render();
						},
						text
					),
					this.tab === i
				)
			);
		}
		const body = root.createDiv({ cls: "ma-bi-body" });
		if (!mobile || this.tab === 0) this.tree(body);
		if (!mobile || this.tab === 1) this.layers(body);
		if (!mobile || this.tab === 2) this.styles(body);
		body.scrollTop = old;
	}

	private tree(body: HTMLElement) {
		const g = this.group;
		const row = body.createDiv({ cls: "ma-bi-row" });
		const picker = button(row, "", "เลือกกลุ่ม", () => this.search(true));
		picker.addClass("ma-bi-picker");
		if (g) dot(picker, this.color(g));
		picker.createSpan({ text: g?.source.text ?? "เลือกกลุ่มที่จะแสดง" });
		setIcon(picker.createSpan({ cls: "ma-bi-icon" }), "chevrons-up-down");
		if (!g) return;
		const list = body.createDiv({ cls: "ma-bi-tree" });
		list.style.setProperty("--ma-tree", dotColor(this.color(g)));
		g.ends.forEach((p, i) => {
			const line = list.createDiv({ cls: "ma-bi-row ma-bi-arm" });
			const pick = toggled(
				button(line, "", p.text, () => this.choose(g, i)),
				this.branch === i
			);
			dot(pick, this.color(g));
			pick.createSpan({ text: p.text });
			const k = this.key(g, p);
			toggled(
				button(line, "star", "ติดดาวชั่วคราว", () => {
					if (this.stars.has(k)) this.stars.delete(k);
					else this.stars.add(k);
					this.render();
				}),
				this.stars.has(k)
			).addClass("ma-bi-star");
			button(line, "arrow-up-right", "ไปที่กิ่งนี้", () => this.choose(g, i, true));
		});
		const nav = body.createDiv({ cls: "ma-bi-row ma-bi-nav" });
		button(nav, "chevron-left", "กิ่งก่อนหน้า", () =>
			this.choose(g, ((this.branch ?? 0) - 1 + g.ends.length) % g.ends.length)
		);
		button(
			nav,
			"",
			"เลือกทั้งกลุ่ม",
			() => this.choose(g, null),
			this.branch === null ? "ทั้งกลุ่ม · " + g.ends.length : this.branch + 1 + " / " + g.ends.length
		);
		button(nav, "chevron-right", "กิ่งถัดไป", () =>
			this.choose(g, ((this.branch ?? -1) + 1) % g.ends.length)
		);
		const actions = body.createDiv({ cls: "ma-bi-row ma-bi-actions" });
		toggled(
			button(
				actions,
				"focus",
				"ลดความเด่นของเส้นอื่น",
				() => {
					this.focus = !this.focus;
					this.render();
				},
				"โฟกัส"
			),
			this.focus
		);
		button(actions, "locate", "ไปที่ข้อความ", () => this.choose(g, this.branch, true), "ไปที่ข้อความ");
		const edits = body.createDiv({ cls: "ma-bi-row ma-bi-actions" });
		if (g.canAppend) button(edits, "plus", "เพิ่มไอเดีย", () => this.change(g, null), "เพิ่มไอเดีย");
		if (g.ends.length > 1 && this.branch !== null)
			button(edits, "unlink", "ถอดเฉพาะกิ่ง", () => this.change(g, this.branch), "ถอดกิ่ง");
		if (g.reverse) body.createDiv({ cls: "ma-bi-hint", text: "กลุ่มนี้มีหัวลูกศรชี้กลับหาจุดร่วม" });
	}

	private layers(body: HTMLElement) {
		const row = body.createDiv({ cls: "ma-bi-row ma-bi-section" });
		setIcon(row.createSpan(), "layers");
		row.createEl("strong", { text: "Layers" });
		button(
			row,
			"",
			"แสดงทั้งหมด",
			() => {
				this.hidden.clear();
				this.id ||= this.groups[0].id;
				this.render();
			},
			"ทั้งหมด"
		);
		const colors = new Map<string, number>();
		for (const g of this.groups)
			colors.set(this.color(g), (colors.get(this.color(g)) ?? 0) + g.ends.length);
		for (const [color, count] of colors) {
			const visible = !this.hidden.has(color);
			const name =
				layerNames[color.toLowerCase()] ??
				this.plugin.settings.presets.find((p) => p.color === color)?.name ??
				color;
			const b = button(body, "", (visible ? "ซ่อน " : "แสดง ") + name, () => {
				if (visible) this.hidden.add(color);
				else this.hidden.delete(color);
				if (!this.group || this.hidden.has(this.color(this.group))) {
					this.id = this.groups.find((group) => !this.hidden.has(this.color(group)))?.id ?? "";
					this.branch = null;
					this.focus = false;
				}
				this.render();
			});
			b.addClass("ma-bi-layer");
			b.setAttribute("aria-pressed", String(visible));
			dot(b, color);
			b.createSpan({ text: name });
			b.createSpan({ text: String(count) });
			setIcon(b.createSpan({ cls: "ma-bi-icon" }), visible ? "eye" : "eye-off");
		}
	}

	private styles(body: HTMLElement) {
		const row = body.createDiv({ cls: "ma-bi-row ma-bi-section" });
		setIcon(row.createSpan(), "route");
		row.createEl("strong", { text: "รูปแบบเส้น" });
		button(row, "rotate-ccw", "คืนค่าจากโน้ต", () => {
			this.side = this.style = null;
			this.dash = false;
			this.preview();
		});
		const buttons = body.createDiv({ cls: "ma-bi-row ma-bi-styles" });
		(["shared", "separate", "arc"] as const).forEach((s, i) => {
			const label = ["ร่วม", "แยก", "โค้ง"][i];
			const choice = toggled(
				button(
					buttons,
					"",
					label,
					() => {
						this.style = this.style === s ? null : s;
						if (s === "arc") this.side = null;
						this.preview();
					},
					label
				),
				this.style === s
			);
			const svgElement = (tag: string, attr: Record<string, string | number>) => {
				const node = choice.ownerDocument.createElementNS("http://www.w3.org/2000/svg", tag);
				for (const [key, value] of Object.entries(attr)) node.setAttribute(key, String(value));
				return node;
			};
			const svg = svgElement("svg", {
				viewBox: "0 0 52 30",
				fill: "none",
				stroke: "currentColor",
				"stroke-width": 2.4,
				"stroke-linecap": "round",
				"stroke-linejoin": "round",
				"aria-hidden": "true"
			});
			svg.append(
				svgElement("path", {
					d: [
						"M6 15H15C23 15 20 6 30 6H46M15 15C23 15 20 24 30 24H46M42 2L46 6L42 10M42 20L46 24L42 28",
						"M6 6H46M6 24H46M42 2L46 6L42 10M42 20L46 24L42 28",
						"M6 26V19Q6 6 20 6H46M42 2L46 6L42 10"
					][i]
				})
			);
			if (!i) svg.append(svgElement("circle", { cx: 6, cy: 15, r: 3, fill: "currentColor" }));
			choice.prepend(svg);
		});
		const sides = body.createDiv({ cls: "ma-bi-row ma-bi-actions" });
		(["left", "right"] as const).forEach((s, i) => {
			const label = i ? "ขวา" : "ซ้าย";
			toggled(
				button(
					sides,
					"",
					label,
					() => {
						this.side = this.side === s ? null : s;
						if (this.style === "arc") this.style = null;
						this.preview();
					},
					label
				),
				this.side === s
			);
		});
		toggled(
			button(
				sides,
				"",
				"เส้นประ",
				() => {
					this.dash = !this.dash;
					this.preview();
				},
				"เส้นประ"
			),
			this.dash
		);
		body.createDiv({
			cls: "ma-bi-hint",
			text: "ดูตัวอย่างในหน้านี้ชั่วคราว · ซ้ายและขวาใช้กับกลุ่มจุดหลายกิ่ง"
		});
	}

	private modal(title: string) {
		this.dialog?.close();
		const modal = new Modal(this.plugin.app);
		this.dialog = modal;
		modal.titleEl.setText(title);
		modal.contentEl.addClass("ma-bi-dialog");
		modal.onClose = () => {
			modal.contentEl.empty();
			if (this.dialog === modal) this.dialog = undefined;
		};
		return modal;
	}

	private search(groupsOnly = false) {
		if (!this.groups.length) return;
		const modal = this.modal(groupsOnly ? "เลือกกลุ่ม" : "ค้นหาทุกกิ่ง");
		const bar = modal.contentEl.createDiv({ cls: "ma-bi-row" });
		const input = bar.createEl("input", { type: "search", placeholder: "ค้นหาข้อความหรือชื่อกลุ่ม" });
		let starred = false;
		const filter = button(bar, "star", "เฉพาะกิ่งติดดาว", () => {
			starred = !starred;
			draw();
		});
		filter.hidden = groupsOnly;
		const results = modal.contentEl.createDiv({ cls: "ma-bi-results" });
		const rows: Array<{ el: HTMLElement; keywords: string; star: boolean }> = [];
		for (const g of this.groups) {
			const groupText = [g.id, g.source.text, g.label].join(" ");
			for (const p of groupsOnly ? [g.source] : [g.source, ...g.ends]) {
				const star = this.stars.has(this.key(g, p));

				const b = button(results, "", p.text, () => {
					modal.close();
					if (this.sheet?.dataset.size === "mini") this.sheet.dataset.size = "half";
					this.choose(g, p.ordinal, !groupsOnly && p.ordinal !== null);
				});
				rows.push({ el: b, keywords: (groupText + " " + p.text).toLowerCase(), star });
				dot(b, this.color(g));
				b.createSpan({
					text: p.ordinal === null ? p.text + " · " + g.ends.length : (star ? "★ " : "") + p.text
				});
				if (p.ordinal !== null) b.createEl("small", { text: g.source.text });
			}
		}
		const empty = results.createDiv({ cls: "ma-bi-hint", text: "ไม่พบรายการ" });
		const draw = () => {
			toggled(filter, starred);
			const query = input.value.trim().toLowerCase();
			let count = 0;
			for (const row of rows) {
				row.el.hidden = (starred && !row.star) || !row.keywords.includes(query);
				if (!row.el.hidden) count++;
			}
			empty.hidden = count > 0;
			results.scrollTop = 0;
		};
		input.oninput = draw;
		draw();
		modal.open();
		input.focus();
	}

	private change(g: InspectorGroup, ordinal: number | null) {
		const md = this.md;
		const snap = this.snapshot;
		if (!md || !snap || this.group !== g) return;
		const editable = () =>
			this.md === md &&
			this.path === md.file?.path &&
			md.leaf.view === md &&
			md.containerEl.getClientRects().length > 0 &&
			md.getMode() === "source" &&
			this.plugin.connectionController.getInteractionMode(md) === "normal";
		if (!editable()) {
			new Notice("เปิด Live Preview และออกจาก Connection Mode ก่อนแก้กิ่ง");
			return;
		}
		const rev = captureAuthoritativeEditorRevision(md.editor, md);
		const cm = rev.cm as EditorView | null;
		if (!cm || !rev.docRef || cm.state.readOnly || rev.composing || this.doc !== rev.docText) {
			new Notice("ยังแก้ไขไม่ได้ กรุณาตรวจโน้ตแล้วเลือกใหม่");
			return;
		}
		const add = ordinal === null;
		const modal = this.modal(add ? "เพิ่มไอเดีย" : "ถอดเฉพาะกิ่ง");
		const body = modal.contentEl;
		body.createEl("strong", { text: g.source.text });
		const input = add
			? body.createEl("input", {
					type: "text",
					placeholder: "ข้อความธรรมดาหนึ่งบรรทัด",
					attr: { maxlength: "120" }
				})
			: null;
		if (ordinal !== null) body.createEl("p", { text: g.ends[ordinal].text });
		const review = body.createEl("pre");
		const actions = body.createDiv({ cls: "ma-bi-row ma-bi-actions" });
		button(actions, "", "ยกเลิก", () => modal.close(), "ยกเลิก");
		const proposal = () => proposeBranchChange(rev.docText, snap, g.id, ordinal, input?.value);
		const ok = button(
			actions,
			"",
			"ยืนยัน",
			() => {
				const changes = proposal();
				if (
					!changes ||
					this.dead ||
					this.dialog !== modal ||
					!editable() ||
					cm.state.readOnly ||
					cm.composing ||
					cm.state.doc !== rev.docRef ||
					this.snapshot !== snap
				) {
					modal.close();
					new Notice("โน้ตหรือโหมดเปลี่ยนแล้ว ยกเลิกการแก้ไข");
					return;
				}
				const result = applyAtomicTextChangesWithOutcome(md.editor, changes, {
					expectedCm: cm,
					expectedDocRef: rev.docRef,
					expectedDocText: rev.docText,
					expectedDocumentId: rev.documentId,
					getDocumentId: rev.getDocumentId,
					requireNotComposing: true
				});
				modal.close();
				this.sync(md);
				if (result.status === "COMMITTED") {
					if (add && this.group?.id === g.id)
						this.choose(this.group, this.group.ends.length - 1, true);
					new Notice("แก้ไขแล้ว · ใช้ Undo เพื่อย้อนกลับ");
				} else
					new Notice(
						result.status === "INDETERMINATE" ? "กรุณาตรวจโน้ตก่อนลองอีกครั้ง" : "ยกเลิกการแก้ไข"
					);
			},
			"ยืนยัน"
		);
		ok.addClass("ma-bi-confirm");
		const update = () => {
			const changes = proposal();
			ok.disabled = !changes;
			review.setText(
				changes
					? add
						? "เพิ่มท้ายรายการ\n" + changes[0].insert.trim()
						: "เก็บข้อความไว้ ถอดเฉพาะ\n" +
							changes.map((c) => rev.docText.slice(c.from, c.to)).join(" ")
					: add
						? "ใช้ข้อความธรรมดากับรายการหัวข้อย่อยชั้นแรกที่รองรับเท่านั้น"
						: "ไม่สามารถถอดกิ่งนี้ได้อย่างปลอดภัย"
			);
		};
		// Debounce the post-edit document analysis. Never enable a stale proposal.
		if (input) {
			let pending = 0;
			input.oninput = () => {
				ok.disabled = true;
				window.clearTimeout(pending);
				pending = window.setTimeout(() => {
					if (this.dialog === modal) update();
				}, 150);
			};
		}
		update();
		modal.open();
		input?.focus();
	}
}

function dotColor(color: string) {
	return CSS.supports("color", color) ? color : "var(--interactive-accent)";
}
