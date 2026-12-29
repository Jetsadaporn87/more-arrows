import { App, Notice, PluginSettingTab, Setting, debounce } from 'obsidian';
import ArrowsPlugin from './main';
import type { ArrowLineStyle } from './utils';

export type DiagonalArrowStyle = "straight" | "fluid" | "arc" | "magnet";
export type LabelOrientation = "horizontal" | "vertical";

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

export const DEFAULT_PRESETS: ArrowPreset[] = [
	{
		id: "main-flow",
		name: "Main Flow",
		color: "#1e90ff",
		boxColor: "#60a5fa",
		arrowType: "straight,box",
		lineStyle: "solid",
		arrowhead: "default"
	},
	{
		id: "fault-alarm",
		name: "Fault / Alarm",
		color: "#ef4444",
		arrowType: "margin",
		lineStyle: "dashed",
		arrowhead: "default",
		labelOrientation: "vertical"
	},
	{
		id: "reference",
		name: "Reference",
		color: "#a855f7",
		arrowType: "diagonal",
		lineStyle: "dotted",
		arrowhead: "default"
	}
];

export interface ArrowsPluginSettings {
	incrementalRouting?: boolean;
	sharedBranchRouting?: boolean;
	defaultArrowColor: string;
	diagonalArrowStyle: DiagonalArrowStyle;
	userDefinedColors: string;
	marginLabelOrientation: LabelOrientation;
	showHeaderManagerButton: boolean;
	presets: ArrowPreset[];
}


export const DEFAULT_SETTINGS: ArrowsPluginSettings = {
	defaultArrowColor: "var(--text-normal)",
	diagonalArrowStyle: "fluid",
	userDefinedColors: "",
	marginLabelOrientation: "vertical",
	showHeaderManagerButton: true,
	presets: DEFAULT_PRESETS.map(p => ({ ...p }))
}

const VALID_LINE_STYLES: ReadonlySet<string> = new Set(["solid", "dashed", "dotted"]);
const VALID_ARROW_TYPES: ReadonlySet<string> = new Set([
	"margin",
	"diagonal",
	"straight",
	"box",
	"margin,box",
	"diagonal,box",
	"straight,box"
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePreset(raw: unknown): ArrowPreset | null {
	if (!isPlainRecord(raw)) return null;
	if (typeof raw.id !== "string" || !raw.id.trim()) return null;
	if (typeof raw.name !== "string" || !raw.name.trim()) return null;
	if (typeof raw.color !== "string" || !raw.color.trim()) return null;
	if (typeof raw.arrowType !== "string" || !raw.arrowType.trim()) return null;

	const arrowType = raw.arrowType
		.split(",")
		.map((part) => part.trim().toLowerCase())
		.filter(Boolean)
		.join(",");
	if (!VALID_ARROW_TYPES.has(arrowType)) return null;

	const rawLineStyle =
		typeof raw.lineStyle === "string" ? raw.lineStyle.trim().toLowerCase() : "solid";
	const lineStyle: ArrowLineStyle = VALID_LINE_STYLES.has(rawLineStyle)
		? (rawLineStyle as ArrowLineStyle)
		: "solid";

	const arrowhead: "default" | "double" = raw.arrowhead === "double" ? "double" : "default";

	const normalized: ArrowPreset = {
		id: raw.id.trim(),
		name: raw.name.trim(),
		color: raw.color.trim(),
		arrowType,
		lineStyle,
		arrowhead
	};

	if (typeof raw.boxColor === "string" && raw.boxColor.trim()) {
		normalized.boxColor = raw.boxColor.trim();
	}

	if (raw.labelOrientation === "horizontal" || raw.labelOrientation === "vertical") {
		normalized.labelOrientation = raw.labelOrientation;
	}

	return normalized;
}

export function migratePresets(rawPresets: unknown): ArrowPreset[] {
	if (!Array.isArray(rawPresets)) {
		return DEFAULT_PRESETS.map((p) => ({ ...p }));
	}
	if (rawPresets.length === 0) {
		return [];
	}

	const normalized: ArrowPreset[] = [];
	for (const entry of rawPresets) {
		const preset = normalizePreset(entry);
		if (!preset) {
			return DEFAULT_PRESETS.map((p) => ({ ...p }));
		}
		normalized.push(preset);
	}

	return normalized;
}

export function normalizeLoadedSettings(loadedData: unknown): ArrowsPluginSettings {
	const raw = isPlainRecord(loadedData) ? loadedData : {};
	const showHeaderManagerButton =
		typeof raw.showHeaderManagerButton === "boolean"
			? raw.showHeaderManagerButton
			: DEFAULT_SETTINGS.showHeaderManagerButton;
	return Object.assign({}, DEFAULT_SETTINGS, raw, {
		showHeaderManagerButton,
		presets: migratePresets(raw.presets)
	});
}


export class ArrowsSettingTab extends PluginSettingTab {
	plugin: ArrowsPlugin;
	private editingPresetId: string | null = null;
	private isAddingPreset = false;
	private draftPreset: ArrowPreset | null = null;

	constructor(app: App, plugin: ArrowsPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const {containerEl} = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('Default arrow color')
			.setDesc('The default arrow color, in any valid CSS notation. Use `var(--text-normal)` to default to black/white in light/dark mode.')
			.addText(text => text
				.setPlaceholder('var(--text-normal)')
				.setValue(this.plugin.settings.defaultArrowColor)
				.onChange(async (value) => {
					this.plugin.settings.defaultArrowColor = value;

					debounce(() => {
						this.plugin.reconfigureArrowsConfig();
						this.plugin.reloadArrowsViewPlugin();
					}, 1000);
					await this.plugin.saveSettings();
				}));


		new Setting(containerEl)
		.setName('Diagonal arrow style')
		.setDesc('The style of diagonal arrows.')
		.addDropdown(text => text
			.addOptions({straight: "straight", fluid: "fluid", arc: "arc", magnet: "magnet"})
			.setValue(this.plugin.settings.diagonalArrowStyle)
			.onChange(async (value) => {
				this.plugin.settings.diagonalArrowStyle = value as DiagonalArrowStyle;
				this.plugin.reconfigureArrowsConfig();
				this.plugin.reloadArrowsViewPlugin();
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('Margin label orientation')
			.setDesc('Default text orientation for labels on margin arrows.')
			.addDropdown(text => text
				.addOptions({
					vertical: "Vertical (แนวตั้ง -90°)",
					horizontal: "Horizontal (แนวนอน)"
				})
				.setValue(this.plugin.settings.marginLabelOrientation)
				.onChange(async (value) => {
					this.plugin.settings.marginLabelOrientation = value as LabelOrientation;
					this.plugin.reconfigureArrowsConfig();
					this.plugin.reloadArrowsViewPlugin();
					await this.plugin.saveSettings();
				}));


		const customColorsSetting = new Setting(containerEl)
		.setName('User-defined colors')
		.setDesc('A list of custom user-defined colors. Arrows whose color is set to a value in this list will have their color overridden by the specified value. Use the format custom-color-name: color, with each color separated by a new line. e.g. my-custom-color: #26edab')
		.addTextArea(text => text
		.setValue(this.plugin.settings.userDefinedColors)
		.setPlaceholder("my-custom-color: #26edab\nblue: rgb(0, 98, 255)\ngreen: limegreen")
		.onChange(async (value) => {
			this.plugin.settings.userDefinedColors = value;

			debounce(() => {
				this.plugin.reconfigureArrowsConfig();
				this.plugin.reloadArrowsViewPlugin();
			}, 1000);

			await this.plugin.saveSettings();
		}));

		customColorsSetting.controlEl.addClass("arrows-custom-colors-input");

		new Setting(containerEl)
			.setName('Show connection manager button in note header')
			.setDesc('Displays a header action button in each Markdown note to open Connection Management & Diagnostics in 1 tap (recommended for iPhone).')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showHeaderManagerButton)
				.onChange(async (value) => {
					this.plugin.settings.showHeaderManagerButton = value;
					await this.plugin.saveSettings();
					this.plugin.refreshHeaderManagerActions?.();
				}));

		new Setting(containerEl)
			.setName("Shared Branch Routing")
			.setDesc("รวมกิ่งที่มีต้นทางเดียวกันเมื่อมีพื้นที่พอ ปิดเพื่อเทียบกับเส้นแยก โดยไม่แก้ไขโน้ต")
			.addToggle(toggle => toggle.setValue(this.plugin.settings.sharedBranchRouting !== false)
				.onChange(async enabled => {
					this.plugin.settings.sharedBranchRouting = enabled;
					this.plugin.reconfigureArrowsConfig();
					await this.plugin.saveSettings();
					this.plugin.reloadArrowsViewPlugin();
				}));

		new Setting(containerEl)
			.setName("Native Incremental Router (ทดลอง)")
			.setDesc("จำเส้นกรอบและจัดเส้นจุดในบรรทัดเดียวกันให้หลบเส้นกรอบ ปิดเพื่อใช้ระบบเดิม")
			.addToggle(toggle => toggle.setValue(this.plugin.settings.incrementalRouting !== false)
				.onChange(async enabled => {
					this.plugin.settings.incrementalRouting = enabled;
					this.plugin.reconfigureArrowsConfig();
					await this.plugin.saveSettings();
					this.plugin.reloadArrowsViewPlugin();
				}));

		this.renderPresetsSection(containerEl);
	}

	private renderPresetsSection(containerEl: HTMLElement): void {
		containerEl.createEl('h3', { text: 'Arrow Presets' });

		new Setting(containerEl)
			.setName('Quick Insert presets')
			.setDesc('Save reusable arrow styles for 1-click selection in the Quick Insert modal.')
			.addButton((btn) =>
				btn
					.setButtonText('Add Preset')
					.setCta()
					.onClick(() => {
						this.editingPresetId = null;
						this.isAddingPreset = true;
						this.draftPreset = {
							id: `preset-${Date.now()}`,
							name: '',
							color: '#1e90ff',
							boxColor: '',
							arrowType: 'margin',
							lineStyle: 'solid',
							arrowhead: 'default'
						};
						this.display();
					})
			)
			.addButton((btn) =>
				btn
					.setButtonText('Reset Default Presets')
					.onClick(async () => {
						this.plugin.settings.presets = DEFAULT_PRESETS.map((p) => ({ ...p }));
						this.editingPresetId = null;
						this.isAddingPreset = false;
						this.draftPreset = null;
						await this.plugin.saveSettings();
						new Notice('Default arrow presets restored.');
						this.display();
					})
			);

		const presets = this.plugin.settings.presets ?? [];
		for (const preset of presets) {
			const summaryParts = [
				preset.arrowType,
				preset.lineStyle || 'solid',
				preset.arrowhead === 'double' ? 'double-headed' : 'default head'
			];
			if (preset.boxColor) {
				summaryParts.push(`box: ${preset.boxColor}`);
			}
			if (preset.labelOrientation) {
				summaryParts.push(`label: ${preset.labelOrientation}`);
			}

			const rowSetting = new Setting(containerEl)
				.setDesc(summaryParts.join(' · '))
				.addButton((btn) =>
					btn
						.setButtonText('Edit')
						.onClick(() => {
							this.isAddingPreset = false;
							this.editingPresetId = preset.id;
							this.draftPreset = { ...preset };
							this.display();
						})
				)
				.addButton((btn) =>
					btn
						.setButtonText('Delete')
						.setWarning()
						.onClick(async () => {
							this.plugin.settings.presets = this.plugin.settings.presets.filter(
								(p) => p.id !== preset.id
							);
							if (this.editingPresetId === preset.id) {
								this.editingPresetId = null;
								this.draftPreset = null;
							}
							await this.plugin.saveSettings();
							this.display();
						})
				);

			rowSetting.nameEl.empty();
			const titleRow = rowSetting.nameEl.createDiv({ cls: 'more-arrows-preset-row' });
			const dot = titleRow.createSpan({ cls: 'more-arrows-preset-chip-dot' });
			dot.style.backgroundColor = preset.color;
			titleRow.createSpan({ text: preset.name });

			if (this.editingPresetId === preset.id && this.draftPreset) {
				this.renderPresetEditor(containerEl, this.draftPreset, false);
			}
		}

		if (this.isAddingPreset && this.draftPreset) {
			this.renderPresetEditor(containerEl, this.draftPreset, true);
		}
	}

	private renderPresetEditor(
		containerEl: HTMLElement,
		draft: ArrowPreset,
		isNew: boolean
	): void {
		const editorEl = containerEl.createDiv({ cls: 'more-arrows-preset-editor' });
		editorEl.createEl('h4', {
			text: isNew ? 'New Arrow Preset' : `Edit Preset — ${draft.name || draft.id}`
		});

		new Setting(editorEl)
			.setName('Name')
			.addText((text) =>
				text
					.setPlaceholder('e.g. Main Flow')
					.setValue(draft.name)
					.onChange((val) => {
						draft.name = val;
					})
			);

		new Setting(editorEl)
			.setName('Arrow Type')
			.addDropdown((dd) =>
				dd
					.addOption('margin', 'margin (ขอบซ้าย)')
					.addOption('diagonal', 'diagonal (เส้นโค้งทแยง)')
					.addOption('straight', 'straight (เส้นตรง)')
					.addOption('straight,box', 'straight,box (กล่อง + เส้นตรง)')
					.addOption('diagonal,box', 'diagonal,box (กล่อง + เส้นโค้ง)')
					.addOption('box', 'margin,box (กล่อง + ขอบซ้าย)')
					.setValue(draft.arrowType)
					.onChange((val) => {
						draft.arrowType = val;
						this.display();
					})
			);

		new Setting(editorEl)
			.setName('Color')
			.setDesc('Any valid CSS color or user-defined color name.')
			.addText((text) =>
				text
					.setPlaceholder('#1e90ff')
					.setValue(draft.color)
					.onChange((val) => {
						draft.color = val.replace(/[{}|]/g, '').trim();
					})
			);

		if (draft.arrowType.includes('box')) {
			new Setting(editorEl)
				.setName('Box Border Color (Optional)')
				.setDesc('Leave empty to reuse the arrow color.')
				.addText((text) =>
					text
						.setPlaceholder('#60a5fa')
						.setValue(draft.boxColor ?? '')
						.onChange((val) => {
							draft.boxColor = val.replace(/[{}|]/g, '').trim() || undefined;
						})
				);
		}

		new Setting(editorEl)
			.setName('Line Style')
			.addDropdown((dd) =>
				dd
					.addOption('solid', 'Solid')
					.addOption('dashed', 'Dashed')
					.addOption('dotted', 'Dotted')
					.setValue(draft.lineStyle)
					.onChange((val) => {
						draft.lineStyle = val as ArrowLineStyle;
					})
			);

		new Setting(editorEl)
			.setName('Start Arrowhead')
			.addDropdown((dd) =>
				dd
					.addOption('default', 'Default (no head at start)')
					.addOption('double', 'Double-headed (arrow at start)')
					.setValue(draft.arrowhead)
					.onChange((val) => {
						draft.arrowhead = val === 'double' ? 'double' : 'default';
					})
			);

		new Setting(editorEl)
			.setName('Label Orientation (Optional)')
			.addDropdown((dd) =>
				dd
					.addOption('', 'Auto (follow arrow type / settings)')
					.addOption('horizontal', 'Horizontal (แนวนอน)')
					.addOption('vertical', 'Vertical (แนวตั้ง)')
					.setValue(draft.labelOrientation ?? '')
					.onChange((val) => {
						draft.labelOrientation =
							val === 'horizontal' || val === 'vertical' ? val : undefined;
					})
			);

		new Setting(editorEl)
			.addButton((btn) =>
				btn
					.setButtonText('Save Preset')
					.setCta()
					.onClick(async () => {
						const trimmedName = draft.name.trim();
						if (!trimmedName) {
							new Notice('Preset name cannot be empty.');
							return;
						}

						const effectiveColor =
							draft.color.trim() ||
							this.plugin.settings.defaultArrowColor ||
							'#1e90ff';
						const isBox = draft.arrowType.includes('box');
						const trimmedBoxColor = isBox ? draft.boxColor?.trim() : undefined;

						const savedPreset: ArrowPreset = {
							id: draft.id || `preset-${Date.now()}`,
							name: trimmedName,
							color: effectiveColor,
							...(trimmedBoxColor ? { boxColor: trimmedBoxColor } : {}),
							arrowType: draft.arrowType || 'margin',
							lineStyle: draft.lineStyle || 'solid',
							arrowhead: draft.arrowhead === 'double' ? 'double' : 'default',
							...(draft.labelOrientation
								? { labelOrientation: draft.labelOrientation }
								: {})
						};

						if (!Array.isArray(this.plugin.settings.presets)) {
							this.plugin.settings.presets = [];
						}

						if (isNew) {
							this.plugin.settings.presets.push(savedPreset);
						} else {
							const idx = this.plugin.settings.presets.findIndex(
								(p) => p.id === this.editingPresetId
							);
							if (idx >= 0) {
								this.plugin.settings.presets[idx] = savedPreset;
							} else {
								this.plugin.settings.presets.push(savedPreset);
							}
						}

						this.editingPresetId = null;
						this.isAddingPreset = false;
						this.draftPreset = null;
						await this.plugin.saveSettings();
						this.display();
					})
			)
			.addButton((btn) =>
				btn.setButtonText('Cancel').onClick(() => {
					this.editingPresetId = null;
					this.isAddingPreset = false;
					this.draftPreset = null;
					this.display();
				})
			);
	}
}
