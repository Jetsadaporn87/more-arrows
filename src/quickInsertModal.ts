import { App, Editor, Modal, Notice, Setting } from "obsidian";
import ArrowsPlugin from "./main";
import { LabelOrientation } from "./settings";
import {
	arrowSourceToArrowIdentifierData,
	serializeArrowEndTag,
	serializeArrowStartTag
} from "./utils";

export interface LastInsertedArrowInfo {
	id: string;
	isBox: boolean;
}

interface ScannedArrowIds {
	allIds: Set<string>;
	starts: Map<string, { isBox: boolean }>;
	pendingStartIds: string[];
	allStartIds: string[];
	nextAutoId: string;
}

const COLOR_PRESETS: Array<{ label: string; value: string; swatch: string }> = [
	{ label: "Blue", value: "#1e90ff", swatch: "#1e90ff" },
	{ label: "Red", value: "#ef4444", swatch: "#ef4444" },
	{ label: "Green", value: "#22c55e", swatch: "#22c55e" },
	{ label: "Orange", value: "#f59e0b", swatch: "#f59e0b" },
	{ label: "Purple", value: "#a855f7", swatch: "#a855f7" },
	{ label: "Pink", value: "#ec4899", swatch: "#ec4899" },
	{ label: "Cyan", value: "#06b6d4", swatch: "#06b6d4" },
	{ label: "Theme", value: "var(--text-normal)", swatch: "var(--text-normal)" }
];

const ARROW_SCAN_REGEX = /{([^{}]+)}/g;

function stripCodeFromMarkdown(docText: string): string {
	return docText
		.replace(/```[\s\S]*?```/g, "")
		.replace(/`[^`\n]*`/g, "");
}

export function scanNoteArrowIds(docText: string): ScannedArrowIds {
	const cleaned = stripCodeFromMarkdown(docText);
	const allIds = new Set<string>();
	const starts = new Map<string, { isBox: boolean }>();
	const endedIds = new Set<string>();

	ARROW_SCAN_REGEX.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = ARROW_SCAN_REGEX.exec(cleaned)) !== null) {
		const data = arrowSourceToArrowIdentifierData(match[1]);
		if (!data.identifier) continue;
		allIds.add(data.identifier);

		if (data.isBoxClosing) continue;

		if (data.isStart) {
			if (starts.has(data.identifier) && data.isBox) {
				endedIds.add(data.identifier);
			} else {
				starts.set(data.identifier, { isBox: Boolean(data.isBox) });
			}
		} else {
			endedIds.add(data.identifier);
		}
	}

	const allStartIds = Array.from(starts.keys());
	const pendingStartIds = allStartIds.filter((id) => !endedIds.has(id));

	let n = 1;
	while (allIds.has(`a${n}`)) {
		n++;
	}

	return {
		allIds,
		starts,
		pendingStartIds,
		allStartIds,
		nextAutoId: `a${n}`
	};
}

export function insertMatchingArrowEnd(editor: Editor, plugin: ArrowsPlugin) {
	const scanned = scanNoteArrowIds(editor.getValue());
	const last = plugin.lastInsertedArrow;

	let targetId: string | null = null;
	let isBox = false;

	if (last && scanned.pendingStartIds.includes(last.id)) {
		targetId = last.id;
		isBox = last.isBox;
	} else if (scanned.pendingStartIds.length > 0) {
		targetId = scanned.pendingStartIds[scanned.pendingStartIds.length - 1];
		isBox = scanned.starts.get(targetId)?.isBox ?? false;
	} else if (last && scanned.starts.has(last.id)) {
		targetId = last.id;
		isBox = last.isBox;
	} else if (scanned.allStartIds.length > 0) {
		targetId = scanned.allStartIds[scanned.allStartIds.length - 1];
		isBox = scanned.starts.get(targetId)?.isBox ?? false;
	}

	if (!targetId) {
		new Notice("No arrow start found in this note. Run 'Insert arrow (Quick Insert)' first.");
		return;
	}

	const selection = editor.getSelection();
	if (isBox) {
		const openTag = serializeArrowEndTag({ identifier: targetId, isBox: true });
		const closeTag = `{/${targetId}}`;
		if (selection) {
			editor.replaceSelection(`${openTag}${selection}${closeTag}`);
		} else {
			const cursor = editor.getCursor();
			editor.replaceSelection(`${openTag}${closeTag}`);
			editor.setCursor({ line: cursor.line, ch: cursor.ch + openTag.length });
		}
	} else {
		const endTag = serializeArrowEndTag({ identifier: targetId, isBox: false });
		editor.replaceSelection(selection ? `${selection} ${endTag}` : endTag);
	}

	plugin.lastInsertedArrow = { id: targetId, isBox };
	new Notice(`Inserted arrow end: ${targetId}`);
}

export class QuickInsertArrowModal extends Modal {
	private editor: Editor;
	private plugin: ArrowsPlugin;
	private scanned: ScannedArrowIds;

	private role: "start" | "end";
	private arrowId: string;
	private arrowType: string;
	private color: string;
	private boxColor: string;
	private label: string;
	private labelOrientation: LabelOrientation;
	private labelOrientationTouched = false;
	private track: string;
	private arrowhead: "default" | "double" | "no-arrow";
	private endIsBox: boolean;

	constructor(
		app: App,
		editor: Editor,
		plugin: ArrowsPlugin,
		presetMode: "auto" | "box" = "auto"
	) {
		super(app);
		this.editor = editor;
		this.plugin = plugin;
		this.scanned = scanNoteArrowIds(editor.getValue());

		const hasSelection = editor.getSelection().length > 0;
		this.role = "start";
		this.arrowId = this.scanned.nextAutoId;
		this.arrowType = presetMode === "box" || hasSelection ? "straight,box" : "margin";
		this.color = "#1e90ff";
		this.boxColor = "";
		this.label = "";
		this.labelOrientation = this.getDefaultLabelOrientationForType(this.arrowType);
		this.labelOrientationTouched = false;
		this.track = "";
		this.arrowhead = "default";
		this.endIsBox = presetMode === "box" || hasSelection;
	}

	private getDefaultLabelOrientationForType(arrowType: string): LabelOrientation {
		if (arrowType === "margin" || arrowType === "box") {
			return this.plugin.settings.marginLabelOrientation ?? "vertical";
		}
		return "horizontal";
	}

	onOpen() {
		this.renderForm();
	}

	onClose() {
		this.contentEl.empty();
	}

	private renderForm() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("more-arrows-quick-modal");

		contentEl.createEl("h3", { text: "MoreArrows — Quick Insert" });

		new Setting(contentEl)
			.setName("Role")
			.setDesc("Insert an arrow start tag or a matching end tag.")
			.addDropdown((dd) =>
				dd
					.addOption("start", "Start (ต้นทาง)")
					.addOption("end", "End (ปลายทาง)")
					.setValue(this.role)
					.onChange((val) => {
						this.role = val === "end" ? "end" : "start";
						if (this.role === "end") {
							const preferred =
								this.scanned.pendingStartIds[this.scanned.pendingStartIds.length - 1] ||
								this.plugin.lastInsertedArrow?.id ||
								this.scanned.allStartIds[this.scanned.allStartIds.length - 1];
							if (preferred) {
								this.arrowId = preferred;
								this.endIsBox = this.scanned.starts.get(preferred)?.isBox ?? this.endIsBox;
							}
						} else if (this.scanned.starts.has(this.arrowId)) {
							this.arrowId = this.scanned.nextAutoId;
						}
						this.renderForm();
					})
			);

		if (this.role === "end" && this.scanned.allStartIds.length > 0) {
			new Setting(contentEl)
				.setName("Existing Arrow ID")
				.setDesc("Quickly pick a start ID already in this note.")
				.addDropdown((dd) => {
					for (const id of this.scanned.allStartIds) {
						const isPending = this.scanned.pendingStartIds.includes(id);
						const isBox = this.scanned.starts.get(id)?.isBox;
						const suffix = [isPending ? "pending" : "", isBox ? "box" : ""]
							.filter(Boolean)
							.join(", ");
						dd.addOption(id, suffix ? `${id} (${suffix})` : id);
					}
					if (this.scanned.allStartIds.includes(this.arrowId)) {
						dd.setValue(this.arrowId);
					}
					dd.onChange((val) => {
						this.arrowId = val;
						this.endIsBox = this.scanned.starts.get(val)?.isBox ?? false;
						this.renderForm();
					});
				});
		}

		new Setting(contentEl)
			.setName("Arrow ID")
			.setDesc("Unique name linking start and end (e.g. a1, flow1).")
			.addText((text) =>
				text
					.setPlaceholder("a1")
					.setValue(this.arrowId)
					.onChange((val) => {
						this.arrowId = val.replace(/[{}|]/g, "").trim();
					})
			);

		if (this.role === "start") {
			new Setting(contentEl)
				.setName("Arrow Type")
				.addDropdown((dd) =>
					dd
						.addOption("margin", "margin (ขอบซ้าย)")
						.addOption("diagonal", "diagonal (เส้นโค้งทแยง)")
						.addOption("straight", "straight (เส้นตรง)")
						.addOption("straight,box", "straight,box (กล่อง + เส้นตรง)")
						.addOption("diagonal,box", "diagonal,box (กล่อง + เส้นโค้ง)")
						.addOption("box", "margin,box (กล่อง + ขอบซ้าย)")
						.setValue(this.arrowType)
						.onChange((val) => {
							this.arrowType = val;
							if (!this.labelOrientationTouched) {
								this.labelOrientation = this.getDefaultLabelOrientationForType(val);
							}
							this.renderForm();
						})
				);

			// Touch-friendly color swatches
			const colorSetting = new Setting(contentEl)
				.setName("Color")
				.setDesc("Pick a preset swatch or type any CSS color.");

			const swatchBar = colorSetting.controlEl.createDiv({
				cls: "more-arrows-color-swatches"
			});

			for (const preset of COLOR_PRESETS) {
				const btn = swatchBar.createEl("button", {
					cls: "more-arrows-color-swatch",
					attr: {
						type: "button",
						title: preset.label,
						"aria-label": preset.label
					}
				});
				btn.style.backgroundColor = preset.swatch;
				if (this.color === preset.value) {
					btn.addClass("is-active");
				}
				btn.onclick = () => {
					this.color = preset.value;
					this.renderForm();
				};
			}

			new Setting(contentEl)
				.setName("Custom Color")
				.addText((text) =>
					text
						.setPlaceholder("#1e90ff")
						.setValue(this.color)
						.onChange((val) => {
							this.color = val.replace(/[{}|]/g, "").trim();
						})
				);

			if (this.arrowType.includes("box")) {
				new Setting(contentEl)
					.setName("Box Border Color (Optional)")
					.setDesc("Leave empty to reuse the arrow color.")
					.addText((text) =>
						text
							.setPlaceholder("#60a5fa")
							.setValue(this.boxColor)
							.onChange((val) => {
								this.boxColor = val.replace(/[{}|]/g, "").trim();
							})
					);
			}

			let orientationSettingEl: HTMLElement | null = null;

			new Setting(contentEl)
				.setName("Label (Optional)")
				.setDesc("Short text shown on the arrow line (e.g. ถ้าไฟดับ, 24V DC).")
				.addText((text) =>
					text
						.setPlaceholder("เช่น ถ้าไฟดับ หรือ 24V DC")
						.setValue(this.label)
						.onChange((val) => {
							this.label = val.replace(/[{}|]/g, "");
							if (orientationSettingEl) {
								orientationSettingEl.toggleClass("is-hidden", this.label.trim().length === 0);
							}
						})
				);

			const orientationSetting = new Setting(contentEl)
				.setName("Label Orientation")
				.setDesc("แนวข้อความของป้ายกำกับบนเส้นลูกศร");
			orientationSettingEl = orientationSetting.settingEl;
			orientationSettingEl.toggleClass("is-hidden", this.label.trim().length === 0);

			const segmentedGroup = orientationSetting.controlEl.createDiv({
				cls: "more-arrows-segmented",
				attr: {
					role: "group",
					"aria-label": "Label Orientation"
				}
			});

			const horizontalBtn = segmentedGroup.createEl("button", {
				text: "แนวนอน",
				cls: "more-arrows-segmented-btn",
				attr: { type: "button" }
			});
			const verticalBtn = segmentedGroup.createEl("button", {
				text: "แนวตั้ง",
				cls: "more-arrows-segmented-btn",
				attr: { type: "button" }
			});

			const syncSegmentedActive = () => {
				const isHoriz = this.labelOrientation === "horizontal";
				horizontalBtn.toggleClass("is-active", isHoriz);
				horizontalBtn.setAttribute("aria-pressed", String(isHoriz));
				verticalBtn.toggleClass("is-active", !isHoriz);
				verticalBtn.setAttribute("aria-pressed", String(!isHoriz));
			};
			syncSegmentedActive();

			horizontalBtn.onclick = () => {
				this.labelOrientation = "horizontal";
				this.labelOrientationTouched = true;
				syncSegmentedActive();
			};
			verticalBtn.onclick = () => {
				this.labelOrientation = "vertical";
				this.labelOrientationTouched = true;
				syncSegmentedActive();
			};

			if (this.arrowType === "margin" || this.arrowType === "box") {
				new Setting(contentEl)
					.setName("Margin Track (0–30, Optional)")
					.setDesc("Horizontal lane offset for parallel margin arrows.")
					.addText((text) =>
						text
							.setPlaceholder("0")
							.setValue(this.track)
							.onChange((val) => {
								this.track = val.replace(/[^0-9]/g, "");
							})
					);
			}

			new Setting(contentEl)
				.setName("Start Arrowhead")
				.addDropdown((dd) =>
					dd
						.addOption("default", "Default (no head at start)")
						.addOption("double", "Arrow at start (double-headed)")
						.setValue(this.arrowhead === "double" ? "double" : "default")
						.onChange((val) => {
							this.arrowhead = val === "double" ? "double" : "default";
						})
				);
		} else {
			new Setting(contentEl)
				.setName("Box Target")
				.setDesc("Wrap target text in a box ({id|box}...{/id}).")
				.addToggle((toggle) =>
					toggle.setValue(this.endIsBox).onChange((val) => {
						this.endIsBox = val;
					})
				);

			new Setting(contentEl)
				.setName("End Arrowhead")
				.addDropdown((dd) =>
					dd
						.addOption("default", "Default (with arrowhead)")
						.addOption("no-arrow", "No arrowhead (no-arrow)")
						.setValue(this.arrowhead === "no-arrow" ? "no-arrow" : "default")
						.onChange((val) => {
							this.arrowhead = val === "no-arrow" ? "no-arrow" : "default";
						})
				);
		}

		new Setting(contentEl)
			.addButton((btn) =>
				btn
					.setButtonText("Insert")
					.setCta()
					.onClick(() => this.submit())
			)
			.addButton((btn) =>
				btn.setButtonText("Cancel").onClick(() => this.close())
			);
	}

	private submit() {
		const id = this.arrowId.trim() || this.scanned.nextAutoId;
		const selection = this.editor.getSelection();

		if (this.role === "start") {
			const effectiveColor = this.color.trim() || this.plugin.settings.defaultArrowColor || "#1e90ff";
			const isBox = this.arrowType.includes("box");
			let parsedTrack: number | undefined;

			if ((this.arrowType === "margin" || this.arrowType === "box") && this.track.trim()) {
				const candidate = parseInt(this.track.trim(), 10);
				if (!isNaN(candidate) && candidate >= 0 && candidate <= 30) {
					parsedTrack = candidate;
				}
			}

			const trimmedLabel = this.label.trim();
			const openTag = serializeArrowStartTag(
				{
					identifier: id,
					color: effectiveColor,
					boxColor: isBox ? this.boxColor.trim() || undefined : undefined,
					type: this.arrowType,
					isBox,
					track: parsedTrack,
					arrowArrowhead: this.arrowhead === "double" ? "arrow" : undefined,
					label: trimmedLabel || undefined,
					labelOrientation: trimmedLabel ? this.labelOrientation : undefined
				},
				this.getDefaultLabelOrientationForType(this.arrowType)
			);
			if (isBox) {
				const closeTag = `{/${id}}`;
				if (selection) {
					this.editor.replaceSelection(`${openTag}${selection}${closeTag}`);
				} else {
					const cursor = this.editor.getCursor();
					this.editor.replaceSelection(`${openTag}${closeTag}`);
					this.editor.setCursor({ line: cursor.line, ch: cursor.ch + openTag.length });
				}
			} else {
				this.editor.replaceSelection(selection ? `${selection} ${openTag}` : openTag);
			}

			this.plugin.lastInsertedArrow = { id, isBox };
			new Notice(`Inserted arrow start: ${id}`);
		} else {
			const isBox = this.endIsBox;
			const endTag = serializeArrowEndTag({
				identifier: id,
				isBox,
				arrowArrowhead: this.arrowhead === "no-arrow" ? "no-arrow" : undefined
			});

			if (isBox) {
				const closeTag = `{/${id}}`;
				if (selection) {
					this.editor.replaceSelection(`${endTag}${selection}${closeTag}`);
				} else {
					const cursor = this.editor.getCursor();
					this.editor.replaceSelection(`${endTag}${closeTag}`);
					this.editor.setCursor({ line: cursor.line, ch: cursor.ch + endTag.length });
				}
			} else {
				this.editor.replaceSelection(selection ? `${selection} ${endTag}` : endTag);
			}

			this.plugin.lastInsertedArrow = { id, isBox };
			new Notice(`Inserted arrow end: ${id}`);
		}

		this.close();
	}
}
