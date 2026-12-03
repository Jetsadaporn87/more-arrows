import { Editor, Plugin } from 'obsidian';
import { Extension } from '@codemirror/state';
import { ArrowsSettingTab, ArrowsPluginSettings, DEFAULT_SETTINGS } from "./settings";
import { arrowsViewPlugin, refreshAllArrows } from "./arrowsViewPlugin";
import { getArrowsConfigExtension, reconfigureArrowsConfig } from './arrowsConfig';
import { iterateCM6 } from './utils';
import { ReadingViewArrowsManager } from "./readingViewArrows";
import {
	LastInsertedArrowInfo,
	QuickInsertArrowModal,
	insertMatchingArrowEnd
} from "./quickInsertModal";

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
	}

	onunload() {
		if (this.readingViewManager) {
			this.readingViewManager.destroyAll();
		}
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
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
