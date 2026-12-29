import { Editor, MarkdownView, Modal, Notice, Platform, Plugin, Setting } from 'obsidian';
import { Extension } from '@codemirror/state';
import {
	ArrowsSettingTab,
	ArrowsPluginSettings,
	normalizeLoadedSettings
} from "./settings";
import { arrowsViewPlugin, getCachedLivePreviewScan, refreshAllArrows } from "./arrowsViewPlugin";
import { ArrowsDebugSnapshot } from "./arrowsManager";
import { getArrowsConfigExtension, reconfigureArrowsConfig } from './arrowsConfig';
import { planAnnotation, prepareBraceLabel, ownBraceLine, BraceAlign } from "./standaloneAnnotations";
import { iterateCM6, rangeWithinExcludedContext } from './utils';
import { ReadingViewArrowsManager } from "./readingViewArrows";
import {
	AmbiguousDollarQuickFixModal,
	ArrowPickerModal,
	ConnectionManagerModal,
	LastInsertedArrowInfo,
	QuickInsertArrowModal,
	applyAtomicTextChangesWithOutcome,
	captureAuthoritativeEditorRevision,
	executeDeleteArrow,
	insertMatchingArrowEnd
} from "./quickInsertModal";
import {
	StructuralDiagnostic,
	analyzeDocumentSnapshot,
	findArrowIdAtOffset,
	getArrowEditInitialState
} from "./arrowDocumentOps";
import { ConnectionController, formatConnectDiagnostics } from "./connectionController";
import { BranchInspector } from "./branchInspector";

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
	private branchInspector: BranchInspector;
	lastInsertedArrow: LastInsertedArrowInfo | null = null;
	private statusBarEl: HTMLElement | null = null;
	private modeToggleButtons: Map<MarkdownView, HTMLElement> = new Map();
	private headerActionButtons: Map<MarkdownView, HTMLElement> = new Map();
	private latestVisibleDiagnostics: StructuralDiagnostic[] = [];
	private handleStatusBarClick = () => {
		const tab = this.latestVisibleDiagnostics.length > 0 ? "diagnostics" : "connections";
		this.openConnectionManager(tab);
	};

	async onload() {
		await this.loadSettings();
		const onBrace = (event: Event) => {
			const { view, at } = (event as CustomEvent<{view: import("@codemirror/view").EditorView; at:number}>).detail;
			const active = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (!active || view.dom !== event.target || view.composing || view.state.readOnly ||
				view.state.selection.ranges.length !== 1) return;
			const editor = active.editor;
			const rev = captureAuthoritativeEditorRevision(editor,active);
			if (rev.cm !== view || rev.docRef !== view.state.doc) return;
			const prepared = prepareBraceLabel(rev.docText, at);
			if (!prepared) return;
			const { item } = prepared;
			const {from,to} = view.state.selection.main;
			const modal = new Modal(this.app);
			modal.titleEl.setText("Brace Label");
			const root = modal.contentEl;
			const field = root.createEl("textarea");
			field.style.width = "100%";
			field.rows = 3;
			field.maxLength = 160;
			field.placeholder = "พิมพ์ข้อความกำกับ";
			field.value = item.label?.value ?? "";
			let align: BraceAlign = item.align;
			if (ownBraceLine(rev.docText,item)) {
				const setting = new Setting(root).setName("จัดแนวทั้งกลุ่ม");
				const options = [["left","ซ้าย"],["center","กลาง"],["right","ขวา"]] as const;
				const buttons = new Map<BraceAlign,HTMLButtonElement>();
				for (const [side,name] of options) setting.addButton(b=>{
					buttons.set(side,b.buttonEl);
					b.setButtonText(name).onClick(()=>{align=side; refresh();});
				});
				function refresh() {
					buttons.forEach((el,side)=>{
						el.classList.toggle("mod-cta",side===align);
						el.setAttribute("aria-pressed",String(side===align));
					});
				}
				refresh();
			}
			const save = (input: string | {from:number;to:number} | null) => {
				if (this.app.workspace.getActiveViewOfType(MarkdownView) !== active ||
					active.editor !== editor || view.state.doc !== rev.docRef || view.state.readOnly || view.composing) {
					modal.close();
					new Notice("โน้ตเปลี่ยนแล้ว กรุณาเลือกใหม่");
					return;
				}
				const changes = prepared.plan(input,align);
				if (!changes) return new Notice("ใช้ข้อความธรรมดาไม่เกิน 160 ตัวอักษร");
				if (!changes.length) { modal.close(); return; }
				const outcome = applyAtomicTextChangesWithOutcome(editor,changes,{
					expectedCm:view,expectedDocumentId:rev.documentId,getDocumentId:rev.getDocumentId,
					expectedDocRef:rev.docRef,expectedDocText:rev.docText,requireNotComposing:true
				});
				modal.close();
				if (outcome.status !== "COMMITTED") new Notice("ตรวจสอบโน้ตก่อนลองอีกครั้ง");
			};
			if (!item.label) {
				if (from < to && !rangeWithinExcludedContext(from,to,view.state) &&
					prepared.plan({from,to})) {
					new Setting(root).setName(rev.docText.slice(from,to)).setDesc("ข้อความจะถูกย้ายออกจากตำแหน่งเดิม")
						.addButton(b=>b.setButtonText("ย้ายมาเป็น Label").onClick(()=>{save({from,to});}));
				} else root.createEl("p",{text:"หากต้องการย้ายข้อความ ให้เลือกข้อความธรรมดาในบรรทัดอื่นก่อน แล้วแตะ ⊕"});
			}
			const actions = new Setting(root);
			if (item.label) actions.addButton(b=>b.setButtonText("ลบป้าย").onClick(()=>{save("");}));
			actions.addButton(b=>b.setButtonText("ยกเลิก").onClick(()=>modal.close()))
				.addButton(b=>b.setButtonText("บันทึก").setCta().onClick(()=>{save(field.value.trim() && field.value !== item.label?.value ? field.value : null);}));
			modal.open();
			if (from === to || item.label) field.focus();
		};
		document.addEventListener("ma-brace-edit",onBrace);
		this.register(()=>document.removeEventListener("ma-brace-edit",onBrace));
		this.addSettingTab(new ArrowsSettingTab(this.app, this));

		this.connectionController = new ConnectionController(
			this.app,
			() => this.settings,
			(info) => {
				this.lastInsertedArrow = info;
			},
			{
				onDiagnosticsChanged: (visible) => {
					this.latestVisibleDiagnostics = visible;
					this.updatePassiveDiagnosticsIndicators();
				},
				onAnnotate: (editor, view, kind) => {
					const rev = captureAuthoritativeEditorRevision(editor, this.app.workspace.getActiveViewOfType(MarkdownView));
					const { from, to } = view.state.selection.main;
					if (rev.cm !== view || view.state.doc !== rev.docRef || view.composing ||
						view.state.readOnly || view.state.selection.ranges.length !== 1) return;
					const change = rangeWithinExcludedContext(from, to, view.state) ? null :
						planAnnotation(rev.docText, from, to, kind);
					if (!change) {
						new Notice("เลือกเฉพาะข้อความธรรมดานอก Properties และเครื่องหมาย Markdown โดย Box ใช้ได้ทีละบรรทัด");
						return;
					}
					const outcome = applyAtomicTextChangesWithOutcome(editor, [change], {
						expectedCm: view, expectedDocumentId: rev.documentId, getDocumentId: rev.getDocumentId,
						expectedDocRef: rev.docRef, expectedDocText: rev.docText, requireNotComposing: true
					});
					if (outcome.status !== "COMMITTED") new Notice(outcome.status === "INDETERMINATE"
						? "Check the note before retrying." : "Annotation cancelled. Select the text again.");
				},
				onOpenManager: (tab) => {
					this.openConnectionManager(tab);
				},
				onEditArrow: (arrowId, editor) => {
					const rev = captureAuthoritativeEditorRevision(editor);
					const cm = rev.cm as import("@codemirror/view").EditorView | null;
					const cachedSnap =
						cm?.state && cm.state.doc === rev.docRef
							? getCachedLivePreviewScan(cm.state)?.snapshot
							: undefined;
					const snap = cachedSnap ?? analyzeDocumentSnapshot(rev.docText);
					if (getArrowEditInitialState(rev.docText, arrowId, snap)) {
						new QuickInsertArrowModal(this.app, editor, this, "edit", arrowId, rev).open();
					} else {
						new Notice(`Cannot edit "${arrowId}": missing start tag.`);
					}
				},
				onInspectorPick: (view,id,ordinal) => this.branchInspector?.pick(view,id,ordinal),
				onSetExternalSelection: (arrowId) => {
					this.readingViewManager?.setExternalSelection(arrowId);
				},
				onInteractionModeChanged: () => {
					this.refreshHeaderModeToggles();
				}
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

		this.branchInspector = new BranchInspector(this);
		this.branchInspector.register();

		if (!Platform.isMobile && typeof this.addStatusBarItem === "function") {
			this.statusBarEl = this.addStatusBarItem();
			this.statusBarEl.classList.add("more-arrows-status-bar", "is-hidden");
			this.statusBarEl.addEventListener("click", this.handleStatusBarClick);
		}

		this.registerMarkdownPostProcessor((el, ctx) => {
			this.readingViewManager.postProcess(el, ctx);
		});

		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.readingViewManager.scheduleRefreshAll();
				this.connectionController.handleWorkspaceChange("layout-change");
				this.refreshHeaderModeToggles();
				this.refreshHeaderManagerActions();
			})
		);

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				this.readingViewManager.scheduleRefreshAll();
				this.connectionController.handleWorkspaceChange("active-leaf-change");
				this.refreshHeaderModeToggles();
				this.refreshHeaderManagerActions();
			})
		);

		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.readingViewManager.handleFileOpen();
				this.connectionController.handleWorkspaceChange("file-open");
				this.refreshHeaderModeToggles();
				this.refreshHeaderManagerActions();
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
				this.connectionController.handleExternalFileModify(file.path);
			})
		);

		this.app.workspace.onLayoutReady(() => {
			this.readingViewManager.scheduleRefreshAll();
			this.refreshHeaderModeToggles();
			this.refreshHeaderManagerActions();
			this.connectionController.refreshActiveDiagnosticsNow();
		});

		this.addCommand({
			id: "insert-arrow-quick",
			name: "Insert arrow (Quick Insert)",
			editorCallback: (editor: Editor) => {
				const rev = captureAuthoritativeEditorRevision(editor);
				new QuickInsertArrowModal(this.app, editor, this, "auto", undefined, rev).open();
			}
		});

		this.addCommand({
			id: "insert-arrow-end",
			name: "Insert matching arrow end",
			editorCallback: (editor: Editor) => {
				const rev = captureAuthoritativeEditorRevision(editor);
				insertMatchingArrowEnd(editor, this, rev);
			}
		});

		this.addCommand({
			id: "wrap-arrow-box",
			name: "Wrap selection as arrow box",
			editorCallback: (editor: Editor) => {
				const rev = captureAuthoritativeEditorRevision(editor);
				new QuickInsertArrowModal(this.app, editor, this, "box", undefined, rev).open();
			}
		});

		this.addCommand({
			id: "edit-arrow",
			name: "Edit arrow (Update start & ends)",
			editorCallback: (editor: Editor) => {
				const rev = captureAuthoritativeEditorRevision(editor);
				const cm = rev.cm as import("@codemirror/view").EditorView | null;
				const cachedSnap =
					cm?.state && cm.state.doc === rev.docRef
						? getCachedLivePreviewScan(cm.state)?.snapshot
						: undefined;
				const snap = cachedSnap ?? analyzeDocumentSnapshot(rev.docText);
				const targetId = findArrowIdAtOffset(rev.docText, rev.selectionFrom, snap);
				if (targetId && getArrowEditInitialState(rev.docText, targetId, snap)) {
					new QuickInsertArrowModal(this.app, editor, this, "edit", targetId, rev).open();
				} else {
					new ArrowPickerModal(this.app, editor, this, "edit", (pickedId, pickedRev) => {
						new QuickInsertArrowModal(this.app, editor, this, "edit", pickedId, pickedRev).open();
					}).open();
				}
			}
		});

		this.addCommand({
			id: "delete-arrow",
			name: "Delete arrow (Remove start & ends)",
			editorCallback: (editor: Editor) => {
				const rev = captureAuthoritativeEditorRevision(editor);
				const cm = rev.cm as import("@codemirror/view").EditorView | null;
				const cachedSnap =
					cm?.state && cm.state.doc === rev.docRef
						? getCachedLivePreviewScan(cm.state)?.snapshot
						: undefined;
				const snap = cachedSnap ?? analyzeDocumentSnapshot(rev.docText);
				const targetId = findArrowIdAtOffset(rev.docText, rev.selectionFrom, snap);
				if (targetId) {
					executeDeleteArrow(editor, targetId, rev, snap);
				} else {
					new ArrowPickerModal(this.app, editor, this, "delete", (pickedId, pickedRev) => {
						executeDeleteArrow(editor, pickedId, pickedRev);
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

		this.addCommand({
			id: "manage-connections-diagnostics",
			name: "Manage connections & diagnostics",
			checkCallback: (checking: boolean) => {
				const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (!mdView) return false;
				if (!checking) {
					const tab = this.latestVisibleDiagnostics.length > 0 ? "diagnostics" : "connections";
					this.openConnectionManager(tab, mdView);
				}
				return true;
			}
		});

		this.addCommand({
			id: "select-connection-at-cursor",
			name: "Select connection at cursor",
			editorCallback: (editor: Editor) => {
				this.connectionController.handleSelectAtCursorCommand(editor);
			}
		});

		this.addCommand({
			id: "reconnect-arrow-source",
			name: "Reconnect arrow source",
			editorCallback: (editor: Editor) => {
				this.connectionController.handleReconnectCommand(editor, "source");
			}
		});

		this.addCommand({
			id: "resolve-ambiguous-dollar-quick-fix",
			name: "Resolve ambiguous $ delimiter (Quick Fix)",
			editorCallback: (editor: Editor) => {
				new AmbiguousDollarQuickFixModal(this.app, editor, this).open();
			}
		});

		this.addCommand({
			id: "toggle-connection-mode",
			name: "Toggle Connection Mode",
			checkCallback: (checking: boolean) => {
				const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (!mdView) return false;
				if (!checking) {
					this.connectionController.toggleConnectionMode(mdView);
				}
				return true;
			}
		});

		this.addCommand({
			id: "reconnect-arrow-target",
			name: "Reconnect arrow target",
			editorCallback: (editor: Editor) => {
				this.connectionController.handleReconnectCommand(editor, "target");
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
		this.branchInspector?.destroy();
		if (typeof window !== "undefined") {
			delete (window as any).__moreArrowsDebug;
		}
		this.removeAllHeaderModeToggles();
		this.removeAllHeaderManagerActions();
		if (this.statusBarEl) {
			this.statusBarEl.removeEventListener("click", this.handleStatusBarClick);
			this.statusBarEl.remove();
			this.statusBarEl = null;
		}
		if (this.connectionController) {
			this.connectionController.destroy();
		}
		if (this.readingViewManager) {
			this.readingViewManager.destroyAll();
		}
	}

	openConnectionManager(
		tab?: "connections" | "diagnostics",
		viewOverride?: MarkdownView | null
	): void {
		const mdView = viewOverride ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!mdView) {
			new Notice("Open a Markdown note first.");
			return;
		}
		const initialTab =
			tab ?? (this.latestVisibleDiagnostics.length > 0 ? "diagnostics" : "connections");
		new ConnectionManagerModal(this.app, mdView, this, initialTab).open();
	}

	private removeAllHeaderModeToggles(): void {
		for (const btn of this.modeToggleButtons.values()) {
			btn.remove();
		}
		this.modeToggleButtons.clear();
	}

	refreshHeaderModeToggles(): void {
		const openMarkdownViews = new Set<MarkdownView>();
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf?.view instanceof MarkdownView) {
				openMarkdownViews.add(leaf.view);
			}
		});

		this.branchInspector?.syncHeaders(openMarkdownViews);
		for (const [view, btn] of Array.from(this.modeToggleButtons.entries())) {
			if (!openMarkdownViews.has(view) || !btn.isConnected) {
				btn.remove();
				this.modeToggleButtons.delete(view);
			}
		}

		for (const view of openMarkdownViews) {
			const toggleState =
				typeof this.connectionController?.getHeaderModeToggleState === "function"
					? this.connectionController.getHeaderModeToggleState(view)
					: null;
			const isConn =
				toggleState?.mode === "connection" ||
				(!toggleState && this.connectionController?.getInteractionMode(view) === "connection");
			const isActive = toggleState ? toggleState.isActive : isConn;
			const isReleasePending = toggleState ? toggleState.isReleasePending : false;
			const ariaPressed = toggleState ? toggleState.ariaPressed : String(isConn);
			const label =
				toggleState?.label ??
				(isConn
					? "MoreArrows: Connection Mode ON (tap to exit)"
					: "MoreArrows: Enter Connection Mode");

			let btn = this.modeToggleButtons.get(view) ?? null;
			if (!btn || !btn.isConnected) {
				if (typeof view.addAction === "function") {
					btn = view.addAction("waypoints", label, () => {
						this.connectionController.toggleConnectionMode(view);
					});
					if (btn) {
						btn.classList.add("more-arrows-mode-toggle");
						this.modeToggleButtons.set(view, btn);
					}
				}
			}
			if (btn) {
				btn.setAttribute("aria-label", label);
				btn.setAttribute("title", label);
				btn.setAttribute("aria-pressed", ariaPressed);
				btn.classList.toggle("is-active", isActive);
				btn.classList.toggle("more-arrows-mode-release-pending", isReleasePending);
			}
		}
	}

	private removeAllHeaderManagerActions(): void {
		for (const btn of this.headerActionButtons.values()) {
			btn.remove();
		}
		this.headerActionButtons.clear();
	}

	refreshHeaderManagerActions(): void {
		if (!this.settings?.showHeaderManagerButton) {
			this.removeAllHeaderManagerActions();
			return;
		}

		const openMarkdownViews = new Set<MarkdownView>();
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf?.view instanceof MarkdownView) {
				openMarkdownViews.add(leaf.view);
			}
		});

		// Prune closed views or disconnected DOM elements (Guardrail #6)
		for (const [view, btn] of Array.from(this.headerActionButtons.entries())) {
			if (!openMarkdownViews.has(view) || !btn.isConnected) {
				btn.remove();
				this.headerActionButtons.delete(view);
			}
		}

		const issueCount = this.latestVisibleDiagnostics.length;
		const tooltip =
			issueCount > 0
				? `MoreArrows: ${issueCount} diagnostic issue${issueCount === 1 ? "" : "s"}`
				: "MoreArrows: Manage connections & diagnostics";

		for (const view of openMarkdownViews) {
			let btn = this.headerActionButtons.get(view) ?? null;
			if (!btn || !btn.isConnected) {
				if (typeof view.addAction === "function") {
					btn = view.addAction("git-fork", tooltip, () => {
						const tab =
							this.latestVisibleDiagnostics.length > 0 ? "diagnostics" : "connections";
						this.openConnectionManager(tab, view);
					});
					if (btn) {
						btn.classList.add("more-arrows-header-action");
						this.headerActionButtons.set(view, btn);
					}
				}
			}
			if (btn) {
				btn.setAttribute("aria-label", tooltip);
				btn.setAttribute("title", tooltip);
				btn.classList.toggle("is-warning", issueCount > 0);
				if (issueCount > 0) {
					btn.setAttribute("data-issue-count", String(issueCount));
				} else {
					btn.removeAttribute("data-issue-count");
				}
			}
		}
	}

	private updatePassiveDiagnosticsIndicators(): void {
		const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
		const issueCount = this.latestVisibleDiagnostics.length;
		if (this.statusBarEl) {
			if (!mdView || issueCount === 0) {
				this.statusBarEl.classList.add("is-hidden");
				this.statusBarEl.textContent = "";
			} else {
				this.statusBarEl.classList.remove("is-hidden");
				this.statusBarEl.textContent = `Arrows: ${issueCount} issue${issueCount === 1 ? "" : "s"}`;
				this.statusBarEl.setAttribute(
					"aria-label",
					`MoreArrows: ${issueCount} diagnostic issue(s) — click to inspect`
				);
			}
		}
		this.refreshHeaderManagerActions();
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
