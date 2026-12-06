import { Editor, Modal, Notice, Plugin, Setting } from 'obsidian';
import { Extension } from '@codemirror/state';
import {
	ArrowsSettingTab,
	ArrowsPluginSettings,
	normalizeLoadedSettings
} from "./settings";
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
import { ConnectionController, formatConnectDiagnostics } from "./connectionController";

class ConnectDiagnosticsModal extends Modal {
	private reportText: string;

	constructor(app: Plugin["app"], reportText: string) {
		super(app);
		this.reportText = reportText;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("more-arrows-diagnostics-modal");
		contentEl.createEl("h3", { text: "MoreArrows — Connect Mode Diagnostics" });
		contentEl.createEl("p", {
			text: "Includes live state plus the last non-empty selection snapshot and bounded event timeline (offsets/lengths/metadata only — no note content)."
		});
		contentEl.createEl("pre", {
			text: this.reportText,
			cls: "more-arrows-diagnostics-pre"
		});
		new Setting(contentEl)
			.addButton((btn) =>
				btn
					.setButtonText("Copy Report")
					.setCta()
					.onClick(async () => {
						if (navigator.clipboard?.writeText) {
							await navigator.clipboard.writeText(this.reportText);
							new Notice("Diagnostics copied to clipboard.");
						}
					})
			)
			.addButton((btn) =>
				btn.setButtonText("Close").onClick(() => this.close())
			);
	}

	onClose() {
		this.contentEl.empty();
	}
}

export default class ArrowsPlugin extends Plugin {
	settings: ArrowsPluginSettings;
	extensions: Extension[];
	userDefinedColorsDict: {[colorName: string]: string};
	readingViewManager: ReadingViewArrowsManager;
	connectionController: ConnectionController;
	lastInsertedArrow: LastInsertedArrowInfo | null = null;

	async onload() {
		await this.loadSettings();
		this.addSettingTab(new ArrowsSettingTab(this.app, this));

		this.connectionController = new ConnectionController(
			this.app,
			() => this.settings,
			(info) => {
				this.lastInsertedArrow = info;
			}
		);

		this.extensions = [
			getArrowsConfigExtension(this.settings),
			arrowsViewPlugin.extension,
			...this.connectionController.getEditorExtensions()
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
				this.connectionController.handleWorkspaceChange("layout-change");
			})
		);

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				this.readingViewManager.scheduleRefreshAll();
				this.connectionController.handleWorkspaceChange("active-leaf-change");
			})
		);

		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.readingViewManager.handleFileOpen();
				this.connectionController.handleWorkspaceChange("file-open");
			})
		);

		this.registerEvent(
			this.app.workspace.on("editor-change", () => {
				this.readingViewManager.invalidateCaches(this.app.workspace.getActiveFile()?.path);
			})
		);

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				this.readingViewManager.invalidateCaches(file.path);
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

		this.addCommand({
			id: "connect-mode-action",
			name: "Connect selection (Connect Mode)",
			editorCallback: (editor: Editor) => {
				this.connectionController.handleConnectCommand(editor);
			}
		});

		this.addCommand({
			id: "cancel-connect-mode",
			name: "Cancel Connect Mode",
			callback: () => {
				this.connectionController.cancel("command", true);
			}
		});

		this.addCommand({
			id: "show-connect-diagnostics",
			name: "Show Connect Mode diagnostics",
			callback: () => {
				const snapshot = this.connectionController.getDiagnosticsSnapshot();
				new ConnectDiagnosticsModal(this.app, formatConnectDiagnostics(snapshot)).open();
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
				connection: this.connectionController?.getDebugSnapshot() ?? null,
				connectionDiagnostics: this.connectionController?.getDiagnosticsSnapshot() ?? null,
				settings: { ...this.settings }
			};
		};
	}

	onunload() {
		delete (window as any).__moreArrowsDebug;
		if (this.connectionController) {
			this.connectionController.destroy();
		}
		if (this.readingViewManager) {
			this.readingViewManager.destroyAll();
		}
	}

	async loadSettings() {
		const loadedData = await this.loadData();
		this.settings = normalizeLoadedSettings(loadedData);
	}

	async saveSettings() {
		await this.saveData(this.settings);
		if (this.connectionController) {
			this.connectionController.handleSettingsChanged();
		}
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
		if (this.connectionController) {
			this.connectionController.handleSettingsChanged();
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
