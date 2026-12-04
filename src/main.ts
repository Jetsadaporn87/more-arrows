import { Editor, Plugin } from 'obsidian';
import { Extension } from '@codemirror/state';
import { ArrowsSettingTab, ArrowsPluginSettings, DEFAULT_PRESETS, DEFAULT_SETTINGS } from "./settings";
import { arrowsViewPlugin, refreshAllArrows } from "./arrowsViewPlugin";
import { ArrowsDebugSnapshot } from "./arrowsManager";
import { getArrowsConfigExtension, reconfigureArrowsConfig } from './arrowsConfig';
import { iterateCM6 } from './utils';
import { ReadingViewArrowsManager } from "./readingViewArrows";
import {
	ArrowPickerModal,
	LastInsertedArrowInfo,
	QuickInsertArrowModal,
	executeDeleteArrow,
	insertMatchingArrowEnd
} from "./quickInsertModal";
import { findArrowIdAtOffset, getArrowEditInitialState } from "./arrowDocumentOps";

export default class ArrowsPlugin extends Plugin {
	settings: ArrowsPluginSettings;
	extensions: Extension[];
	userDefinedColorsDict: {[colorName: string]: string};
	readingViewManager: ReadingViewArrowsManager;
	lastInsertedArrow: LastInsertedArrowInfo | null = null;

	async onload() {
		await this.loadSettings();
		this.addSettingTab(new ArrowsSettingTab(this.app, this));

		this.extensions = [
			getArrowsConfigExtension(this.settings),
			arrowsViewPlugin.extension
		];
		this.registerEditorExtension(this.extensions);

		this.readingViewManager = new ReadingViewArrowsManager(
			this.app.workspace,
			() => this.settings
		);

		this.registerMarkdownPostProcessor((el, ctx) => {
			this.readingViewManager.postProcess(el, ctx);
		});

		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.readingViewManager.scheduleRefreshAll();
			})
		);

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				this.readingViewManager.scheduleRefreshAll();
			})
		);

		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.readingViewManager.invalidateCaches();
				this.readingViewManager.scheduleRefreshAll();
			})
		);

		this.registerEvent(
			this.app.workspace.on("editor-change", () => {
				this.readingViewManager.invalidateCaches();
			})
		);

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				const activeFile = this.app.workspace.getActiveFile();
				if (activeFile && file.path === activeFile.path) {
					this.readingViewManager.invalidateCaches();
				}
			})
		);

		this.app.workspace.onLayoutReady(() => {
			this.readingViewManager.scheduleRefreshAll();
		});

		this.addCommand({
			id: "insert-arrow-quick",
			name: "Insert arrow (Quick Insert)",
			editorCallback: (editor: Editor) => {
				new QuickInsertArrowModal(this.app, editor, this, "auto").open();
			}
		});

		this.addCommand({
			id: "insert-arrow-end",
			name: "Insert matching arrow end",
			editorCallback: (editor: Editor) => {
				insertMatchingArrowEnd(editor, this);
			}
		});

		this.addCommand({
			id: "wrap-arrow-box",
			name: "Wrap selection as arrow box",
			editorCallback: (editor: Editor) => {
				new QuickInsertArrowModal(this.app, editor, this, "box").open();
			}
		});

		this.addCommand({
			id: "edit-arrow",
			name: "Edit arrow (Update start & ends)",
			editorCallback: (editor: Editor) => {
				const docText = editor.getValue();
				const offset = editor.posToOffset(editor.getCursor());
				const targetId = findArrowIdAtOffset(docText, offset);
				if (targetId && getArrowEditInitialState(docText, targetId)) {
					new QuickInsertArrowModal(this.app, editor, this, "edit", targetId).open();
				} else {
					new ArrowPickerModal(this.app, editor, this, "edit", (pickedId) => {
						new QuickInsertArrowModal(this.app, editor, this, "edit", pickedId).open();
					}).open();
				}
			}
		});

		this.addCommand({
			id: "delete-arrow",
			name: "Delete arrow (Remove start & ends)",
			editorCallback: (editor: Editor) => {
				const docText = editor.getValue();
				const offset = editor.posToOffset(editor.getCursor());
				const targetId = findArrowIdAtOffset(docText, offset);
				if (targetId) {
					executeDeleteArrow(editor, targetId);
				} else {
					new ArrowPickerModal(this.app, editor, this, "delete", (pickedId) => {
						executeDeleteArrow(editor, pickedId);
					}).open();
				}
			}
		});

		(window as any).__moreArrowsDebug = () => {
			const livePreview: ArrowsDebugSnapshot[] = [];
			iterateCM6(this.app.workspace, (view) => {
				const snapshot = view.plugin(arrowsViewPlugin)?.arrowsManager.getDebugSnapshot();
				if (snapshot) {
					livePreview.push(snapshot);
				}
			});
			return {
				readingView: this.readingViewManager.getDebugSnapshots(),
				livePreview,
				settings: { ...this.settings }
			};
		};
	}

	onunload() {
		delete (window as any).__moreArrowsDebug;
		if (this.readingViewManager) {
			this.readingViewManager.destroyAll();
		}
	}

	async loadSettings() {
		const loadedData = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loadedData);
		if (!Array.isArray(this.settings.presets) || this.settings.presets.length === 0) {
			this.settings.presets = DEFAULT_PRESETS.map((p) => ({ ...p }));
		} else {
			this.settings.presets = this.settings.presets.map((p) => ({ ...p }));
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	reconfigureArrowsConfig() {
		iterateCM6(this.app.workspace, (view) => {
			view.dispatch({
				effects: reconfigureArrowsConfig(this.settings)
			});
		});
		if (this.readingViewManager) {
			this.readingViewManager.refreshAll();
		}
	}

	reloadArrowsViewPlugin() {
		iterateCM6(this.app.workspace, (view) => {
			view.dispatch({
				effects: refreshAllArrows.of(null)
			});
		});
		if (this.readingViewManager) {
			this.readingViewManager.refreshAll();
		}
	}
}
