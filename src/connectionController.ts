import { App, Editor, MarkdownView, Notice, Platform, editorLivePreviewField } from "obsidian";
import { ChangeDesc, Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewUpdate, keymap } from "@codemirror/view";
import { BOX } from "./consts";
import { ArrowPreset, ArrowsPluginSettings, LabelOrientation } from "./settings";
import { ArrowLineStyle, rangeWithinExcludedContext } from "./utils";
import {
	ConnectTextRange,
	ConnectValidationReason,
	TextChangeSpec,
	buildConnectArrowChanges,
	getExcludedMarkdownRanges,
	isRangeInExcludedMarkdown,
	scanDocumentArrowTokens,
	validateConnectRange
} from "./arrowDocumentOps";
import { LastInsertedArrowInfo, applyAtomicTextChanges } from "./quickInsertModal";

export interface ConnectStyleSelection {
	presetId: string | null;
	presetName?: string;
	arrowType: string;
	color: string;
	boxColor?: string;
	lineStyle: ArrowLineStyle;
	arrowhead: "default" | "double";
	labelOrientation?: LabelOrientation;
}

export type ConnectCancelReason =
	| "user-cancel"
	| "escape-key"
	| "document-switch"
	| "left-live-preview"
	| "source-modified"
	| "source-stale"
	| "source-invalidated"
	| "command"
	| "unload";

export interface ActiveConnectSession {
	status: "source_selected";
	sessionId: number;
	documentId: string;
	docRevision: number;
	sourceFrom: number;
	sourceTo: number;
	sourceText: string;
	sourcePreview: string;
	targetFrom: number | null;
	targetTo: number | null;
	targetPreview: string | null;
	targetValid: boolean;
	targetReason: ConnectValidationReason | null;
	targetMessage: string | null;
	style: ConnectStyleSelection;
}

export type ConnectionState = { status: "idle" } | ActiveConnectSession;

export type StartConnectResult =
	| { ok: true; session: ActiveConnectSession }
	| { ok: false; reason: ConnectValidationReason | "not-live-preview" | "no-document"; message: string };

export type SelectStyleResult =
	| { ok: true; session: ActiveConnectSession }
	| { ok: false; reason: ConnectValidationReason | "not-active"; message: string };

export type MapChangeResult =
	| { ok: true; changed: boolean; session: ConnectionState }
	| { ok: false; cancelled: true; reason: ConnectCancelReason; message: string };

export type TargetUpdateResult =
	| { ok: true; session: ConnectionState }
	| { ok: false; cancelled: true; reason: ConnectCancelReason; message: string };

export type PrepareCommitResult =
	| { ok: true; arrowId: string; isBox: boolean; changes: TextChangeSpec[] }
	| {
			ok: false;
			cancelled: boolean;
			reason:
				| ConnectValidationReason
				| ConnectCancelReason
				| "not-active"
				| "not-live-preview"
				| "revision-mismatch";
			message: string;
	  };

export type ExecuteCommitResult =
	| { ok: true; arrowId: string; isBox: boolean }
	| {
			ok: false;
			cancelled: boolean;
			reason:
				| ConnectValidationReason
				| ConnectCancelReason
				| "not-active"
				| "not-live-preview"
				| "revision-mismatch"
				| "atomic-unavailable";
			message: string;
	  };

export interface ConnectionDebugSnapshot {
	status: ConnectionState["status"];
	documentId: string | null;
	docRevision: number | null;
	sourceRange: ConnectTextRange | null;
	targetRange: ConnectTextRange | null;
	targetValid: boolean;
	style: ConnectStyleSelection | null;
}

export interface MarginBoxRecommendation {
	recommended: boolean;
	interveningLines: number;
	targetPresetId: string | null;
	targetPresetName: string | null;
}

export interface ConnectDiagnosticEventEntry {
	timestamp: string;
	event: string;
	pointerType: string | null;
	domRangeCount: number;
	domCollapsed: boolean;
	domTextLength: number;
	domInActiveEditor: boolean | null;
	cmFrom: number | null;
	cmTo: number | null;
	cmTextLength: number | null;
	hasFocus: boolean;
	isDragging: boolean;
	idleEligible: boolean;
	pillHidden: boolean | null;
	dockHidden: boolean | null;
	pillInVisualViewport: boolean | null;
	validationReason: string | null;
	sessionStatus: ConnectionState["status"];
}

export interface ConnectDiagnosticsPointSnapshot {
	timestamp: string;
	stage1NativeSelection: {
		domHasSelection: boolean;
		domRangeCount: number;
		domCollapsed: boolean;
		domTextLength: number;
		domInActiveEditor: boolean | null;
	};
	stage2Cm6Sync: {
		hasEditorView: boolean;
		cmFrom: number | null;
		cmTo: number | null;
		cmEmpty: boolean | null;
		cmTextLength: number | null;
		cmMatchesDomLength: boolean | null;
	};
	stage3ToolbarEligibility: {
		platformIsMobile: boolean;
		documentId: string | null;
		viewMode: string | null;
		isLivePreview: boolean;
		isActiveLeaf: boolean;
		hasFocus: boolean;
		isDragging: boolean;
		idleEligible: boolean;
		validationOk: boolean | null;
		validationReason: string | null;
		validationMessage: string | null;
		pillHidden: boolean | null;
		dockHidden: boolean | null;
		pillRect: {
			left: number;
			top: number;
			right: number;
			bottom: number;
			width: number;
			height: number;
		} | null;
		visualViewport: {
			width: number;
			height: number;
			offsetTop: number;
			offsetLeft: number;
		} | null;
		pillInVisualViewport: boolean | null;
	};
	stage4InteractionCounters: {
		sessionStatus: ConnectionState["status"];
		activeSessionDocId: string | null;
		pointerDownCount: number;
		pointerUpCount: number;
		pointerCancelCount: number;
		lastPointerType: string | null;
		selectionUpdateCount: number;
		focusCount: number;
		blurCount: number;
		toolbarTapCount: number;
		commandCount: number;
		lastEvent: string | null;
	};
}

export interface ConnectDiagnosticsSnapshot extends ConnectDiagnosticsPointSnapshot {
	lastActiveSelection: ConnectDiagnosticsPointSnapshot | null;
	recentEvents: ConnectDiagnosticEventEntry[];
}

const MAX_DIAGNOSTIC_EVENTS = 12;

export function formatConnectDiagnostics(snapshot: ConnectDiagnosticsSnapshot): string {
	const formatPoint = (point: ConnectDiagnosticsPointSnapshot, prefix = ""): string[] => {
		const s1 = point.stage1NativeSelection;
		const s2 = point.stage2Cm6Sync;
		const s3 = point.stage3ToolbarEligibility;
		const s4 = point.stage4InteractionCounters;
		return [
			`${prefix}[Stage 1: Native DOM Selection]`,
			`domHasSelection=${s1.domHasSelection}, rangeCount=${s1.domRangeCount}, collapsed=${s1.domCollapsed}, textLen=${s1.domTextLength}, inActiveEditor=${String(s1.domInActiveEditor)}`,
			"",
			`${prefix}[Stage 2: CM6 Selection Sync]`,
			`hasEditorView=${s2.hasEditorView}, from=${String(s2.cmFrom)}, to=${String(s2.cmTo)}, empty=${String(s2.cmEmpty)}, cmLen=${String(s2.cmTextLength)}, matchesDomLen=${String(s2.cmMatchesDomLength)}`,
			"",
			`${prefix}[Stage 3: Toolbar Eligibility & Viewport]`,
			`platformIsMobile=${s3.platformIsMobile}, doc=${String(s3.documentId)}, mode=${String(s3.viewMode)}, livePreview=${s3.isLivePreview}`,
			`activeLeaf=${s3.isActiveLeaf}, hasFocus=${s3.hasFocus}, isDragging=${s3.isDragging}, idleEligible=${s3.idleEligible}`,
			`validationOk=${String(s3.validationOk)}, reason=${String(s3.validationReason)}, pillHidden=${String(s3.pillHidden)}, dockHidden=${String(s3.dockHidden)}`,
			`pillRect=${s3.pillRect ? `${Math.round(s3.pillRect.left)},${Math.round(s3.pillRect.top)} ${Math.round(s3.pillRect.width)}x${Math.round(s3.pillRect.height)}` : "null"}, visualViewport=${s3.visualViewport ? `${Math.round(s3.visualViewport.width)}x${Math.round(s3.visualViewport.height)}@${Math.round(s3.visualViewport.offsetTop)}` : "null"}, inViewport=${String(s3.pillInVisualViewport)}`,
			"",
			`${prefix}[Stage 4: Interaction Counters & Session]`,
			`status=${s4.sessionStatus}, activeDoc=${String(s4.activeSessionDocId)}, lastPointerType=${String(s4.lastPointerType)}, lastEvent=${String(s4.lastEvent)}`,
			`pointerDown=${s4.pointerDownCount}, pointerUp=${s4.pointerUpCount}, pointerCancel=${s4.pointerCancelCount}, selectionUpdate=${s4.selectionUpdateCount}, focus=${s4.focusCount}, blur=${s4.blurCount}, toolbarTap=${s4.toolbarTapCount}, command=${s4.commandCount}`
		];
	};

	const lines: string[] = [
		`MoreArrows Connect Diagnostics (${snapshot.timestamp})`,
		"",
		...formatPoint(snapshot),
		"",
		"[Last Non-Empty Selection Snapshot (Pre-Command-Palette)]"
	];

	if (snapshot.lastActiveSelection) {
		lines.push(`capturedAt=${snapshot.lastActiveSelection.timestamp}`);
		lines.push(...formatPoint(snapshot.lastActiveSelection, "lastActive."));
	} else {
		lines.push("none captured yet");
	}

	lines.push("", `[Recent Event Timeline (last ${snapshot.recentEvents.length}, metadata only)]`);
	if (snapshot.recentEvents.length === 0) {
		lines.push("no events recorded");
	} else {
		for (const ev of snapshot.recentEvents) {
			lines.push(
				`${ev.timestamp} ${ev.event} ptr=${String(ev.pointerType)} domLen=${ev.domTextLength} cm=${String(ev.cmFrom)}:${String(ev.cmTo)}(${String(ev.cmTextLength)}) focus=${ev.hasFocus} drag=${ev.isDragging} elig=${ev.idleEligible} pillHidden=${String(ev.pillHidden)} dockHidden=${String(ev.dockHidden)} inVP=${String(ev.pillInVisualViewport)} reason=${String(ev.validationReason)} status=${ev.sessionStatus}`
			);
		}
	}

	return lines.join("\n");
}

function summarizeSelectionPreview(text: string): string {
	const collapsed = text.replace(/\s+/g, " ").trim();
	if (collapsed.length <= 28) {
		return collapsed;
	}
	return `${collapsed.slice(0, 27)}…`;
}

export function buildPresetsSignature(presets: ArrowPreset[]): string {
	if (!Array.isArray(presets) || presets.length === 0) {
		return "";
	}
	return presets
		.map((p) =>
			[
				p.id,
				p.name,
				p.color,
				p.boxColor ?? "",
				p.arrowType,
				p.lineStyle,
				p.arrowhead,
				p.labelOrientation ?? ""
			].join("\u001f")
		)
		.join("\u001e");
}

export function shouldShowIdleToolbar(params: {
	hasDocument: boolean;
	isLivePreview: boolean;
	isActiveLeaf: boolean;
	hasFocus: boolean;
	isDragging: boolean;
	selectionEmpty: boolean;
}): boolean {
	return (
		params.hasDocument &&
		params.isLivePreview &&
		params.isActiveLeaf &&
		params.hasFocus &&
		!params.isDragging &&
		!params.selectionEmpty
	);
}

/**
 * Evaluates whether a valid `straight,box` connection spans across one or more
 * intervening non-empty lines/paragraphs and would benefit from `margin,box`.
 * Purely advisory — callers must never mutate or override presets automatically.
 */
export function evaluateMarginBoxRecommendation(
	docText: string,
	source: ConnectTextRange,
	target: ConnectTextRange,
	style: ConnectStyleSelection,
	presets: ArrowPreset[] = []
): MarginBoxRecommendation {
	const empty: MarginBoxRecommendation = {
		recommended: false,
		interveningLines: 0,
		targetPresetId: null,
		targetPresetName: null
	};
	const arrowType = (style.arrowType || "").toLowerCase();
	if (!arrowType.includes("straight") || !arrowType.includes(BOX)) {
		return empty;
	}

	const firstEnd = Math.min(source.to, target.to);
	const secondStart = Math.max(source.from, target.from);
	if (secondStart <= firstEnd || secondStart > docText.length || firstEnd < 0) {
		return empty;
	}

	const between = docText.slice(firstEnd, secondStart);
	if (!between.includes("\n") && !between.includes("\r")) {
		return empty;
	}

	const betweenLines = between.split(/\r?\n/);
	if (betweenLines.length <= 2) {
		return empty;
	}

	const interveningLines = betweenLines
		.slice(1, -1)
		.filter((line) => line.trim().length > 0).length;
	if (interveningLines < 1) {
		return empty;
	}

	const matchingPreset = Array.isArray(presets)
		? presets.find((p) => {
				const t = (p.arrowType || "").toLowerCase();
				return t.includes("margin") && t.includes(BOX);
			})
		: undefined;

	return {
		recommended: true,
		interveningLines,
		targetPresetId: matchingPreset?.id ?? null,
		targetPresetName: matchingPreset?.name ?? null
	};
}

/**
 * Computes mobile dock bottom offset relative to the editor host so the Connect UI
 * stays visible above the iOS software keyboard (`visualViewport`) without interfering
 * with native selection handles.
 */
export function computeMobileDockBottomOffset(params: {
	hostTop: number;
	hostBottom: number;
	visualViewportHeight: number;
	visualViewportOffsetTop: number;
	baseGap?: number;
}): { bottomPx: number; keyboardOccluded: boolean } {
	const baseGap = params.baseGap ?? 12;
	const hostHeight = Math.max(0, params.hostBottom - params.hostTop);
	const visibleBottom = params.visualViewportOffsetTop + params.visualViewportHeight;
	const occludedBottom = Math.max(0, params.hostBottom - visibleBottom);
	const keyboardOccluded = occludedBottom > 20;
	const rawBottom = keyboardOccluded ? occludedBottom + baseGap : baseGap;
	const maxBottom = Math.max(baseGap, hostHeight - 48);
	const bottomPx = Math.round(Math.max(baseGap, Math.min(rawBottom, maxBottom)));
	return { bottomPx, keyboardOccluded };
}

export function presetToConnectStyle(preset: ArrowPreset): ConnectStyleSelection {
	return {
		presetId: preset.id,
		presetName: preset.name,
		arrowType: preset.arrowType,
		color: preset.color,
		...(preset.boxColor ? { boxColor: preset.boxColor } : {}),
		lineStyle: preset.lineStyle ?? "solid",
		arrowhead: preset.arrowhead === "double" ? "double" : "default",
		...(preset.labelOrientation ? { labelOrientation: preset.labelOrientation } : {})
	};
}

/**
 * Resolves the initial Connect Mode style from plugin settings without repopulating
 * `DEFAULT_PRESETS` when `settings.presets` is intentionally `[]`.
 */
export function resolveDefaultConnectStyle(settings: ArrowsPluginSettings): ConnectStyleSelection {
	if (Array.isArray(settings.presets) && settings.presets.length > 0) {
		return presetToConnectStyle(settings.presets[0]);
	}
	const fallbackColor =
		typeof settings.defaultArrowColor === "string" && settings.defaultArrowColor.trim().length > 0
			? settings.defaultArrowColor.trim()
			: "#1e90ff";
	return {
		presetId: null,
		arrowType: "straight,box",
		color: fallbackColor,
		lineStyle: "solid",
		arrowhead: "default"
	};
}

function isBoxStyle(style: ConnectStyleSelection): boolean {
	return Boolean(style.arrowType && style.arrowType.toLowerCase().includes(BOX));
}

function getDefaultOrientationForStyle(
	style: ConnectStyleSelection,
	settings?: ArrowsPluginSettings
): LabelOrientation {
	if (style.arrowType === "margin" || style.arrowType === BOX) {
		return settings?.marginLabelOrientation ?? "vertical";
	}
	return "horizontal";
}

export class ConnectionStateMachine {
	private state: ConnectionState = { status: "idle" };
	private nextSessionId = 1;

	getState(): ConnectionState {
		return this.state;
	}

	start(params: {
		documentId: string | null;
		docText: string;
		from: number;
		to: number;
		isLivePreview: boolean;
		style: ConnectStyleSelection;
		sourceExcluded?: boolean;
	}): StartConnectResult {
		if (!params.isLivePreview) {
			return {
				ok: false,
				reason: "not-live-preview",
				message: "Connect Mode only works in Live Preview mode."
			};
		}
		if (!params.documentId) {
			return {
				ok: false,
				reason: "no-document",
				message: "Open a note in Live Preview before starting Connect Mode."
			};
		}

		const isBox = isBoxStyle(params.style);
		const validation = validateConnectRange(
			params.docText,
			{ from: params.from, to: params.to },
			{ isBox, extraExcluded: params.sourceExcluded }
		);
		if (!validation.ok) {
			return {
				ok: false,
				reason: validation.reason ?? "invalid-range",
				message: validation.message ?? "Invalid source selection."
			};
		}

		const sourceText = params.docText.slice(params.from, params.to);
		const session: ActiveConnectSession = {
			status: "source_selected",
			sessionId: this.nextSessionId++,
			documentId: params.documentId,
			docRevision: 0,
			sourceFrom: params.from,
			sourceTo: params.to,
			sourceText,
			sourcePreview: summarizeSelectionPreview(sourceText),
			targetFrom: null,
			targetTo: null,
			targetPreview: null,
			targetValid: false,
			targetReason: "empty-selection",
			targetMessage: "Select destination text, then choose Connect Here.",
			style: { ...params.style }
		};

		this.state = session;
		return { ok: true, session };
	}

	selectStyle(
		style: ConnectStyleSelection,
		docText: string,
		isRangeExcluded?: (from: number, to: number) => boolean
	): SelectStyleResult {
		if (this.state.status !== "source_selected") {
			return {
				ok: false,
				reason: "not-active",
				message: "Connect Mode is not active."
			};
		}

		const nextIsBox = isBoxStyle(style);
		const excludedRanges = getExcludedMarkdownRanges(docText);
		const tokens = scanDocumentArrowTokens(docText);

		const sourceCheck = validateConnectRange(
			docText,
			{ from: this.state.sourceFrom, to: this.state.sourceTo },
			{
				isBox: nextIsBox,
				extraExcluded: isRangeExcluded?.(this.state.sourceFrom, this.state.sourceTo),
				tokens,
				excludedRanges
			}
		);
		if (!sourceCheck.ok) {
			return {
				ok: false,
				reason: sourceCheck.reason ?? "invalid-range",
				message: sourceCheck.message ?? "Selected style is incompatible with anchored source text."
			};
		}

		this.state.style = { ...style };

		if (this.state.targetFrom !== null && this.state.targetTo !== null) {
			this.applyTargetValidation(
				docText,
				this.state.targetFrom,
				this.state.targetTo,
				isRangeExcluded?.(this.state.targetFrom, this.state.targetTo)
			);
		}

		return { ok: true, session: this.state };
	}

	applyMarginBoxRecommendation(
		docText: string,
		presets: ArrowPreset[] = [],
		isRangeExcluded?: (from: number, to: number) => boolean
	): SelectStyleResult {
		if (this.state.status !== "source_selected") {
			return {
				ok: false,
				reason: "not-active",
				message: "Connect Mode is not active."
			};
		}

		const matchingPreset = Array.isArray(presets)
			? presets.find((p) => {
					const t = (p.arrowType || "").toLowerCase();
					return t.includes("margin") && t.includes(BOX);
				})
			: undefined;

		const nextStyle: ConnectStyleSelection = matchingPreset
			? presetToConnectStyle(matchingPreset)
			: {
					...this.state.style,
					presetId: null,
					presetName: undefined,
					arrowType: "margin,box"
				};

		return this.selectStyle(nextStyle, docText, isRangeExcluded);
	}

	handleDocumentChange(
		changeDesc: ChangeDesc,
		nextDocText: string,
		isRangeExcluded?: (from: number, to: number) => boolean
	): MapChangeResult {
		if (this.state.status !== "source_selected") {
			return { ok: true, changed: false, session: this.state };
		}

		const prevFrom = this.state.sourceFrom;
		const prevTo = this.state.sourceTo;

		let interiorModified = false;
		changeDesc.iterChangedRanges((fromA, toA) => {
			// Strict overlap means an insertion strictly inside (fromA === toA inside (prevFrom, prevTo))
			// or any replacement/deletion touching [prevFrom, prevTo].
			if (fromA < prevTo && toA > prevFrom) {
				interiorModified = true;
			}
		});

		if (interiorModified) {
			this.cancel("source-modified");
			return {
				ok: false,
				cancelled: true,
				reason: "source-modified",
				message: "Connect Mode cancelled because the source selection was modified or deleted."
			};
		}

		const nextFrom = changeDesc.mapPos(prevFrom, 1);
		const nextTo = changeDesc.mapPos(prevTo, -1);

		if (
			nextFrom < 0 ||
			nextTo > nextDocText.length ||
			nextFrom >= nextTo ||
			nextDocText.slice(nextFrom, nextTo) !== this.state.sourceText
		) {
			this.cancel("source-stale");
			return {
				ok: false,
				cancelled: true,
				reason: "source-stale",
				message: "Connect Mode cancelled because the source anchor is no longer valid."
			};
		}

		const recheck = validateConnectRange(
			nextDocText,
			{ from: nextFrom, to: nextTo },
			{
				isBox: isBoxStyle(this.state.style),
				extraExcluded: isRangeExcluded?.(nextFrom, nextTo)
			}
		);
		if (!recheck.ok) {
			this.cancel("source-invalidated");
			return {
				ok: false,
				cancelled: true,
				reason: "source-invalidated",
				message: `Connect Mode cancelled: ${recheck.message ?? "source anchor became invalid."}`
			};
		}

		this.state.docRevision += 1;
		this.state.sourceFrom = nextFrom;
		this.state.sourceTo = nextTo;
		this.state.targetFrom = null;
		this.state.targetTo = null;
		this.state.targetPreview = null;
		this.state.targetValid = false;
		this.state.targetReason = "empty-selection";
		this.state.targetMessage = "Select destination text, then choose Connect Here.";

		return { ok: true, changed: true, session: this.state };
	}

	updateTargetSelection(params: {
		documentId: string | null;
		docText: string;
		from: number;
		to: number;
		isLivePreview: boolean;
		targetExcluded?: boolean;
	}): TargetUpdateResult {
		if (this.state.status !== "source_selected") {
			return { ok: true, session: this.state };
		}

		if (!params.isLivePreview) {
			this.cancel("left-live-preview");
			return {
				ok: false,
				cancelled: true,
				reason: "left-live-preview",
				message: "Connect Mode cancelled after leaving Live Preview."
			};
		}

		if (params.documentId !== this.state.documentId) {
			this.cancel("document-switch");
			return {
				ok: false,
				cancelled: true,
				reason: "document-switch",
				message: "Connect Mode cancelled after switching notes."
			};
		}

		this.applyTargetValidation(params.docText, params.from, params.to, params.targetExcluded);
		return { ok: true, session: this.state };
	}

	private applyTargetValidation(
		docText: string,
		from: number,
		to: number,
		targetExcluded?: boolean
	): void {
		if (this.state.status !== "source_selected") return;

		if (from === to) {
			this.state.targetFrom = null;
			this.state.targetTo = null;
			this.state.targetPreview = null;
			this.state.targetValid = false;
			this.state.targetReason = "empty-selection";
			this.state.targetMessage = "Select destination text, then choose Connect Here.";
			return;
		}

		this.state.targetFrom = from;
		this.state.targetTo = to;
		this.state.targetPreview = summarizeSelectionPreview(docText.slice(from, to));

		if (this.state.sourceFrom < to && from < this.state.sourceTo) {
			this.state.targetValid = false;
			this.state.targetReason = "source-target-overlap";
			this.state.targetMessage = "Select text outside the anchored source.";
			return;
		}

		const check = validateConnectRange(
			docText,
			{ from, to },
			{
				isBox: isBoxStyle(this.state.style),
				extraExcluded: targetExcluded
			}
		);

		if (!check.ok) {
			this.state.targetValid = false;
			this.state.targetReason = check.reason ?? "invalid-range";
			this.state.targetMessage = check.message ?? "Invalid destination selection.";
			return;
		}

		this.state.targetValid = true;
		this.state.targetReason = null;
		this.state.targetMessage = `Ready → "${this.state.targetPreview}"`;
	}

	prepareCommit(params: {
		documentId: string | null;
		docText: string;
		isLivePreview: boolean;
		targetFrom?: number;
		targetTo?: number;
		expectedRevision?: number;
		sourceExcluded?: boolean;
		targetExcluded?: boolean;
		defaultLabelOrientation?: LabelOrientation;
	}): PrepareCommitResult {
		if (this.state.status !== "source_selected") {
			return {
				ok: false,
				cancelled: false,
				reason: "not-active",
				message: "Connect Mode is not active."
			};
		}

		if (!params.isLivePreview) {
			this.cancel("left-live-preview");
			return {
				ok: false,
				cancelled: true,
				reason: "left-live-preview",
				message: "Connect Mode cancelled because the editor is not in Live Preview."
			};
		}

		if (params.documentId !== this.state.documentId) {
			this.cancel("document-switch");
			return {
				ok: false,
				cancelled: true,
				reason: "document-switch",
				message: "Connect Mode cancelled because the active note changed."
			};
		}

		if (
			params.expectedRevision !== undefined &&
			params.expectedRevision !== this.state.docRevision
		) {
			return {
				ok: false,
				cancelled: false,
				reason: "revision-mismatch",
				message: "Document changed before Connect Here completed; re-select destination."
			};
		}

		const { sourceFrom, sourceTo, sourceText } = this.state;
		if (
			sourceFrom < 0 ||
			sourceTo > params.docText.length ||
			sourceFrom >= sourceTo ||
			params.docText.slice(sourceFrom, sourceTo) !== sourceText
		) {
			this.cancel("source-stale");
			return {
				ok: false,
				cancelled: true,
				reason: "source-stale",
				message: "Connect Mode cancelled because the anchored source text is no longer intact."
			};
		}

		const targetFrom = params.targetFrom ?? this.state.targetFrom;
		const targetTo = params.targetTo ?? this.state.targetTo;
		if (targetFrom === null || targetTo === null) {
			return {
				ok: false,
				cancelled: false,
				reason: "empty-selection",
				message: "Select destination text before choosing Connect Here."
			};
		}

		const sourceExcluded =
			Boolean(params.sourceExcluded) ||
			isRangeInExcludedMarkdown(params.docText, sourceFrom, sourceTo);
		const targetExcluded =
			Boolean(params.targetExcluded) ||
			isRangeInExcludedMarkdown(params.docText, targetFrom, targetTo);

		if (sourceExcluded) {
			this.cancel("source-invalidated");
			return {
				ok: false,
				cancelled: true,
				reason: "source-invalidated",
				message: "Connect Mode cancelled because the source moved into code or math."
			};
		}

		const built = buildConnectArrowChanges(params.docText, {
			source: { from: sourceFrom, to: sourceTo },
			target: { from: targetFrom, to: targetTo },
			style: {
				arrowType: this.state.style.arrowType,
				color: this.state.style.color,
				boxColor: this.state.style.boxColor,
				lineStyle: this.state.style.lineStyle,
				arrowhead: this.state.style.arrowhead,
				labelOrientation: this.state.style.labelOrientation,
				defaultLabelOrientation: params.defaultLabelOrientation
			},
			sourceExcluded,
			targetExcluded
		});

		if (!built.ok) {
			return {
				ok: false,
				cancelled: false,
				reason: built.reason,
				message: built.message
			};
		}

		return {
			ok: true,
			arrowId: built.arrowId,
			isBox: built.isBox,
			changes: built.changes
		};
	}

	completeCommit(): void {
		this.state = { status: "idle" };
	}

	cancel(_reason: ConnectCancelReason = "user-cancel"): boolean {
		if (this.state.status === "idle") {
			return false;
		}
		this.state = { status: "idle" };
		return true;
	}
}

export function executeConnectCommit(
	machine: ConnectionStateMachine,
	editor: Editor,
	params: {
		documentId: string | null;
		docText: string;
		isLivePreview: boolean;
		targetFrom?: number;
		targetTo?: number;
		expectedRevision?: number;
		sourceExcluded?: boolean;
		targetExcluded?: boolean;
		defaultLabelOrientation?: LabelOrientation;
	}
): ExecuteCommitResult {
	const prepared = machine.prepareCommit(params);
	if (!prepared.ok) {
		return prepared;
	}

	const applied = applyAtomicTextChanges(editor, prepared.changes);
	if (!applied) {
		return {
			ok: false,
			cancelled: false,
			reason: "atomic-unavailable",
			message: "Cannot create arrow: atomic editor transaction is unavailable."
		};
	}

	machine.completeCommit();
	return {
		ok: true,
		arrowId: prepared.arrowId,
		isBox: prepared.isBox
	};
}

/**
 * Synchronizes destination state against the live editor selection right before commit so a
 * fast UI click/tap can never commit stale debounced target offsets after selection moved.
 */
export function commitWithLiveSelection(
	machine: ConnectionStateMachine,
	editor: Editor,
	params: {
		documentId: string | null;
		docText: string;
		from: number;
		to: number;
		isLivePreview: boolean;
		sourceExcluded?: boolean;
		targetExcluded?: boolean;
		defaultLabelOrientation?: LabelOrientation;
	}
): ExecuteCommitResult {
	const currentState = machine.getState();
	if (currentState.status !== "source_selected") {
		return {
			ok: false,
			cancelled: false,
			reason: "not-active",
			message: "Connect Mode is not active."
		};
	}

	const expectedRevision = currentState.docRevision;
	const targetSync = machine.updateTargetSelection({
		documentId: params.documentId,
		docText: params.docText,
		from: params.from,
		to: params.to,
		isLivePreview: params.isLivePreview,
		targetExcluded: params.targetExcluded
	});

	if (!targetSync.ok) {
		return {
			ok: false,
			cancelled: true,
			reason: targetSync.reason,
			message: targetSync.message
		};
	}

	return executeConnectCommit(machine, editor, {
		documentId: params.documentId,
		docText: params.docText,
		isLivePreview: params.isLivePreview,
		targetFrom: params.from,
		targetTo: params.to,
		expectedRevision,
		sourceExcluded: params.sourceExcluded,
		targetExcluded: params.targetExcluded,
		defaultLabelOrientation: params.defaultLabelOrientation
	});
}

const setConnectHighlightEffect = StateEffect.define<{ from: number; to: number } | null>();

const connectHighlightField = StateField.define<DecorationSet>({
	create() {
		return Decoration.none;
	},
	update(decos, tr) {
		let next = decos.map(tr.changes);
		for (const effect of tr.effects) {
			if (effect.is(setConnectHighlightEffect)) {
				const val = effect.value;
				if (val && val.from >= 0 && val.to > val.from && val.to <= tr.state.doc.length) {
					next = Decoration.set([
						Decoration.mark({
							class: "more-arrows-connect-source"
						}).range(val.from, val.to)
					]);
				} else {
					next = Decoration.none;
				}
			}
		}
		return next;
	},
	provide: (field) => EditorView.decorations.from(field)
});

interface ToolbarCallbacks {
	onStartConnect: (view: EditorView) => void;
	onSelectPreset: (preset: ArrowPreset) => void;
	onUseMarginBox: () => void;
	onCommitConnect: () => void;
	onCancelConnect: () => void;
	onToolbarPointerDown?: () => void;
}

class FloatingConnectToolbar {
	private hostEl: HTMLElement;
	private currentView: EditorView;
	private callbacks: ToolbarCallbacks;
	private pillEl: HTMLDivElement;
	private pillBtn: HTMLButtonElement;
	private dockEl: HTMLDivElement;
	private statusEl: HTMLDivElement;
	private sourceEl: HTMLSpanElement;
	private hintEl: HTMLSpanElement;
	private presetsRowEl: HTMLDivElement;
	private fallbackBadgeEl: HTMLSpanElement;
	private routeHintEl: HTMLDivElement;
	private routeHintTextEl: HTMLSpanElement;
	private routeHintBtn: HTMLButtonElement;
	private actionsEl: HTMLDivElement;
	private commitBtn: HTMLButtonElement;
	private cancelBtn: HTMLButtonElement;
	private presetButtons: Map<string, HTMLButtonElement> = new Map();
	private latestPresetsById: Map<string, ArrowPreset> = new Map();
	private lastPresetsSignature = "";
	private attachedVisualViewport: VisualViewport | null = null;
	private preventFocusLoss = (ev: Event) => {
		ev.preventDefault();
		this.callbacks.onToolbarPointerDown?.();
	};
	private handleViewportChange = () => {
		this.updateMobileDockPosition();
	};

	constructor(hostEl: HTMLElement, view: EditorView, callbacks: ToolbarCallbacks) {
		this.hostEl = hostEl;
		this.currentView = view;
		this.callbacks = callbacks;

		// 1. Minimal idle pill ([Connect] only — Progressive Disclosure)
		this.pillEl = document.createElement("div");
		this.pillEl.className = "more-arrows-connect-pill is-hidden";
		this.pillEl.setAttribute("role", "toolbar");
		this.pillEl.setAttribute("aria-label", "MoreArrows quick connect");

		this.pillBtn = document.createElement("button");
		this.pillBtn.type = "button";
		this.pillBtn.className = "more-arrows-connect-btn";
		this.pillBtn.textContent = "Connect";
		this.pillBtn.addEventListener("pointerdown", this.preventFocusLoss);
		this.pillBtn.addEventListener("mousedown", this.preventFocusLoss);
		this.pillBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			this.callbacks.onStartConnect(this.currentView);
		});
		this.pillEl.appendChild(this.pillBtn);

		// 2. Connect Mode leaf-scoped Dock Bar (revealed ONLY during source_selected)
		this.dockEl = document.createElement("div");
		this.dockEl.className = "more-arrows-connect-dock is-hidden";
		this.dockEl.setAttribute("role", "region");
		this.dockEl.setAttribute("aria-label", "MoreArrows Connect Mode");

		this.statusEl = document.createElement("div");
		this.statusEl.className = "more-arrows-connect-status";
		this.sourceEl = document.createElement("span");
		this.sourceEl.className = "more-arrows-connect-source-label";
		this.hintEl = document.createElement("span");
		this.hintEl.className = "more-arrows-connect-hint";
		this.statusEl.appendChild(this.sourceEl);
		this.statusEl.appendChild(this.hintEl);

		this.presetsRowEl = document.createElement("div");
		this.presetsRowEl.className = "more-arrows-connect-presets";
		this.presetsRowEl.setAttribute("role", "group");
		this.presetsRowEl.setAttribute("aria-label", "Arrow style presets");

		this.fallbackBadgeEl = document.createElement("span");
		this.fallbackBadgeEl.className = "more-arrows-connect-fallback is-hidden";
		this.fallbackBadgeEl.textContent = "Default · straight,box";

		this.routeHintEl = document.createElement("div");
		this.routeHintEl.className = "more-arrows-connect-route-hint is-hidden";
		this.routeHintTextEl = document.createElement("span");
		this.routeHintTextEl.className = "more-arrows-connect-route-hint-text";
		this.routeHintTextEl.textContent = "Crosses intervening text —";
		this.routeHintBtn = document.createElement("button");
		this.routeHintBtn.type = "button";
		this.routeHintBtn.className = "more-arrows-connect-route-hint-btn";
		this.routeHintBtn.textContent = "Use Margin Box";
		this.routeHintBtn.addEventListener("pointerdown", this.preventFocusLoss);
		this.routeHintBtn.addEventListener("mousedown", this.preventFocusLoss);
		this.routeHintBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			this.callbacks.onUseMarginBox();
		});
		this.routeHintEl.appendChild(this.routeHintTextEl);
		this.routeHintEl.appendChild(this.routeHintBtn);

		this.actionsEl = document.createElement("div");
		this.actionsEl.className = "more-arrows-connect-actions";

		this.commitBtn = document.createElement("button");
		this.commitBtn.type = "button";
		this.commitBtn.className = "more-arrows-connect-confirm mod-cta";
		this.commitBtn.textContent = "Connect Here";
		this.commitBtn.disabled = true;
		this.commitBtn.addEventListener("pointerdown", this.preventFocusLoss);
		this.commitBtn.addEventListener("mousedown", this.preventFocusLoss);
		this.commitBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			this.callbacks.onCommitConnect();
		});

		this.cancelBtn = document.createElement("button");
		this.cancelBtn.type = "button";
		this.cancelBtn.className = "more-arrows-connect-cancel";
		this.cancelBtn.textContent = "Cancel";
		this.cancelBtn.addEventListener("pointerdown", this.preventFocusLoss);
		this.cancelBtn.addEventListener("mousedown", this.preventFocusLoss);
		this.cancelBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			this.callbacks.onCancelConnect();
		});

		this.actionsEl.appendChild(this.commitBtn);
		this.actionsEl.appendChild(this.cancelBtn);

		this.dockEl.appendChild(this.statusEl);
		this.dockEl.appendChild(this.presetsRowEl);
		this.dockEl.appendChild(this.fallbackBadgeEl);
		this.dockEl.appendChild(this.routeHintEl);
		this.dockEl.appendChild(this.actionsEl);

		this.hostEl.appendChild(this.pillEl);
		this.hostEl.appendChild(this.dockEl);

		const vv =
			typeof window !== "undefined"
				? (window as unknown as { visualViewport?: VisualViewport }).visualViewport
				: undefined;
		if (vv && typeof vv.addEventListener === "function") {
			this.attachedVisualViewport = vv;
			vv.addEventListener("resize", this.handleViewportChange);
			vv.addEventListener("scroll", this.handleViewportChange);
		}
	}

	setView(view: EditorView): void {
		this.currentView = view;
	}

	containsTarget(target: unknown): boolean {
		if (!target) return false;
		const isInside = (root: HTMLElement): boolean => {
			if (target === root) return true;
			if (
				typeof root.contains === "function" &&
				typeof Node !== "undefined" &&
				target instanceof Node &&
				root.contains(target)
			) {
				return true;
			}
			let cur = (target as { parentElement?: HTMLElement | null })?.parentElement ?? null;
			while (cur) {
				if (cur === root) return true;
				cur = cur.parentElement;
			}
			return false;
		};
		return isInside(this.pillEl) || isInside(this.dockEl);
	}

	hideAll(): void {
		this.pillEl.classList.add("is-hidden");
		this.dockEl.classList.add("is-hidden");
		this.routeHintEl.classList.add("is-hidden");
		this.pillEl.style.bottom = "";
		this.dockEl.style.bottom = "";
	}

	updateMobileDockPosition(): void {
		if (!Platform.isMobile) {
			this.pillEl.style.bottom = "";
			this.dockEl.style.bottom = "";
			return;
		}
		const vv =
			typeof window !== "undefined"
				? (window as unknown as { visualViewport?: { height?: number; offsetTop?: number } }).visualViewport
				: undefined;
		if (!vv || typeof vv.height !== "number" || typeof this.hostEl.getBoundingClientRect !== "function") {
			return;
		}
		const hostRect = this.hostEl.getBoundingClientRect();
		if (hostRect.height <= 0) {
			return;
		}
		const { bottomPx, keyboardOccluded } = computeMobileDockBottomOffset({
			hostTop: hostRect.top,
			hostBottom: hostRect.bottom,
			visualViewportHeight: vv.height,
			visualViewportOffsetTop: vv.offsetTop ?? 0,
			baseGap: 12
		});
		const nextBottom = keyboardOccluded ? `${bottomPx}px` : "";
		this.pillEl.style.bottom = !this.pillEl.classList.contains("is-hidden") ? nextBottom : "";
		this.dockEl.style.bottom = !this.dockEl.classList.contains("is-hidden") ? nextBottom : "";
	}

	getVisibilitySnapshot(): {
		pillHidden: boolean;
		dockHidden: boolean;
		pillRect: {
			left: number;
			top: number;
			right: number;
			bottom: number;
			width: number;
			height: number;
		} | null;
	} {
		const pillHidden = this.pillEl.classList.contains("is-hidden");
		const dockHidden = this.dockEl.classList.contains("is-hidden");
		let pillRect: {
			left: number;
			top: number;
			right: number;
			bottom: number;
			width: number;
			height: number;
		} | null = null;
		if (!pillHidden && typeof this.pillEl.getBoundingClientRect === "function") {
			const r = this.pillEl.getBoundingClientRect();
			pillRect = {
				left: r.left,
				top: r.top,
				right: r.right,
				bottom: r.bottom,
				width: r.width,
				height: r.height
			};
		}
		return { pillHidden, dockHidden, pillRect };
	}

	showIdlePill(view: EditorView, from: number, to: number): void {
		this.dockEl.classList.add("is-hidden");
		this.routeHintEl.classList.add("is-hidden");
		this.dockEl.style.bottom = "";

		if (Platform.isMobile) {
			this.pillEl.classList.add("is-mobile-dock");
			this.pillEl.style.left = "";
			this.pillEl.style.top = "";
			this.pillEl.classList.remove("is-hidden");
			this.updateMobileDockPosition();
			return;
		}

		this.pillEl.classList.remove("is-mobile-dock");
		this.pillEl.style.bottom = "";
		const startCoords = view.coordsAtPos(from);
		const endCoords = view.coordsAtPos(to);
		if (!startCoords || !endCoords) {
			this.pillEl.classList.add("is-hidden");
			return;
		}

		const hostRect = this.hostEl.getBoundingClientRect();
		if (hostRect.width <= 0 || hostRect.height <= 0) {
			this.pillEl.classList.add("is-hidden");
			return;
		}

		this.pillEl.classList.remove("is-hidden");
		const pillRect = this.pillEl.getBoundingClientRect();
		const pillW = pillRect.width || 86;
		const pillH = pillRect.height || 30;

		const anchorLeft = Math.min(startCoords.left, endCoords.left);
		const anchorRight = Math.max(startCoords.right, endCoords.right);
		const anchorMidX = (anchorLeft + anchorRight) / 2;
		const rawLeft = anchorMidX - hostRect.left - pillW / 2;
		const clampedLeft = Math.max(8, Math.min(rawLeft, Math.max(8, hostRect.width - pillW - 8)));

		const topAbove = Math.min(startCoords.top, endCoords.top) - hostRect.top - pillH - 8;
		const topBelow = Math.max(startCoords.bottom, endCoords.bottom) - hostRect.top + 8;
		const rawTop = topAbove >= 8 ? topAbove : topBelow;
		const clampedTop = Math.max(8, Math.min(rawTop, Math.max(8, hostRect.height - pillH - 8)));

		this.pillEl.style.left = `${Math.round(clampedLeft)}px`;
		this.pillEl.style.top = `${Math.round(clampedTop)}px`;
	}

	showConnectDock(
		session: ActiveConnectSession,
		presets: ArrowPreset[],
		recommendation?: MarginBoxRecommendation | null
	): void {
		this.pillEl.classList.add("is-hidden");
		this.pillEl.style.bottom = "";
		this.dockEl.classList.remove("is-hidden");
		this.dockEl.classList.toggle("is-mobile-dock", Boolean(Platform.isMobile));

		this.sourceEl.textContent = `From: "${session.sourcePreview}"`;
		this.hintEl.textContent = session.targetMessage ?? "Select destination text";
		this.hintEl.classList.toggle("is-ready", session.targetValid);
		this.commitBtn.disabled = !session.targetValid;

		if (recommendation?.recommended) {
			this.routeHintEl.classList.remove("is-hidden");
			this.routeHintTextEl.textContent =
				recommendation.interveningLines > 1
					? `Crosses ${recommendation.interveningLines} lines —`
					: "Crosses intervening paragraph —";
			this.routeHintBtn.textContent = recommendation.targetPresetName
				? `Use ${recommendation.targetPresetName}`
				: "Use Margin Box";
		} else {
			this.routeHintEl.classList.add("is-hidden");
		}

		this.syncPresets(presets, session.style.presetId);
		this.updateMobileDockPosition();
	}

	private clearPresetButtons(): void {
		for (const chip of this.presetButtons.values()) {
			chip.removeEventListener("pointerdown", this.preventFocusLoss);
			chip.removeEventListener("mousedown", this.preventFocusLoss);
		}
		this.presetButtons.clear();
		this.presetsRowEl.empty();
	}

	private syncPresets(presets: ArrowPreset[], activePresetId: string | null): void {
		if (!Array.isArray(presets) || presets.length === 0) {
			this.lastPresetsSignature = "";
			this.latestPresetsById.clear();
			this.clearPresetButtons();
			this.presetsRowEl.classList.add("is-hidden");
			this.fallbackBadgeEl.classList.remove("is-hidden");
			return;
		}

		this.presetsRowEl.classList.remove("is-hidden");
		this.fallbackBadgeEl.classList.add("is-hidden");

		this.latestPresetsById.clear();
		for (const preset of presets) {
			this.latestPresetsById.set(preset.id, { ...preset });
		}

		const signature = buildPresetsSignature(presets);
		if (signature !== this.lastPresetsSignature) {
			this.lastPresetsSignature = signature;
			this.clearPresetButtons();

			for (const preset of presets) {
				const presetId = preset.id;
				const chip = document.createElement("button");
				chip.type = "button";
				chip.className = "more-arrows-preset-chip";
				chip.title = `${preset.name} (${preset.arrowType}, ${preset.lineStyle})`;

				const dot = document.createElement("span");
				dot.className = "more-arrows-preset-chip-dot";
				dot.style.backgroundColor = preset.color;

				const label = document.createElement("span");
				label.textContent = preset.name;

				chip.appendChild(dot);
				chip.appendChild(label);

				chip.addEventListener("pointerdown", this.preventFocusLoss);
				chip.addEventListener("mousedown", this.preventFocusLoss);
				chip.addEventListener("click", (ev) => {
					ev.preventDefault();
					ev.stopPropagation();
					const latest = this.latestPresetsById.get(presetId);
					if (latest) {
						this.callbacks.onSelectPreset(latest);
					}
				});

				this.presetsRowEl.appendChild(chip);
				this.presetButtons.set(presetId, chip);
			}
		}

		for (const [id, btn] of this.presetButtons.entries()) {
			const isActive = id === activePresetId;
			btn.classList.toggle("is-active", isActive);
			btn.setAttribute("aria-pressed", String(isActive));
		}
	}

	destroy(): void {
		if (this.attachedVisualViewport && typeof this.attachedVisualViewport.removeEventListener === "function") {
			this.attachedVisualViewport.removeEventListener("resize", this.handleViewportChange);
			this.attachedVisualViewport.removeEventListener("scroll", this.handleViewportChange);
			this.attachedVisualViewport = null;
		}
		this.pillBtn.removeEventListener("pointerdown", this.preventFocusLoss);
		this.pillBtn.removeEventListener("mousedown", this.preventFocusLoss);
		this.routeHintBtn.removeEventListener("pointerdown", this.preventFocusLoss);
		this.routeHintBtn.removeEventListener("mousedown", this.preventFocusLoss);
		this.commitBtn.removeEventListener("pointerdown", this.preventFocusLoss);
		this.commitBtn.removeEventListener("mousedown", this.preventFocusLoss);
		this.cancelBtn.removeEventListener("pointerdown", this.preventFocusLoss);
		this.cancelBtn.removeEventListener("mousedown", this.preventFocusLoss);
		this.clearPresetButtons();
		this.latestPresetsById.clear();
		this.pillEl.remove();
		this.dockEl.remove();
	}
}

export class ConnectionController {
	private app: App;
	private getSettings: () => ArrowsPluginSettings;
	private onArrowInserted: (info: LastInsertedArrowInfo) => void;
	private machine: ConnectionStateMachine = new ConnectionStateMachine();
	private activeView: EditorView | null = null;
	private toolbarsByHost: Map<HTMLElement, FloatingConnectToolbar> = new Map();
	private draggingViews: WeakSet<EditorView> = new WeakSet();
	private activeDragViews: Set<EditorView> = new Set();
	private debounceTimers: Map<EditorView, number> = new Map();
	private blurTimers: Map<EditorView, number> = new Map();
	private lastToolbarPointerDownAt = 0;
	private isDestroyed = false;
	private windowListenersAttached = false;
	private documentListenersAttached = false;
	private diagnosticEvents: ConnectDiagnosticEventEntry[] = [];
	private lastActiveSelection: ConnectDiagnosticsPointSnapshot | null = null;
	private diagCounters = {
		pointerDownCount: 0,
		pointerUpCount: 0,
		pointerCancelCount: 0,
		lastPointerType: null as string | null,
		selectionUpdateCount: 0,
		focusCount: 0,
		blurCount: 0,
		toolbarTapCount: 0,
		commandCount: 0,
		lastEvent: null as string | null
	};

	private readonly handleWindowPointerEnd = (event: PointerEvent) => {
		if (this.isDestroyed || this.activeDragViews.size === 0) return;
		const eventName = event.type === "pointercancel" ? "window:pointercancel" : "window:pointerup";
		this.diagCounters.lastPointerType = event?.pointerType ?? this.diagCounters.lastPointerType;
		this.diagCounters.lastEvent = eventName;
		const views = Array.from(this.activeDragViews);
		for (const v of views) {
			this.draggingViews.delete(v);
			this.activeDragViews.delete(v);
			if (v.dom.isConnected && (v.hasFocus || this.machine.getState().status === "source_selected")) {
				this.scheduleSyncForView(v, 40);
			}
			this.recordDiagnosticEvent(eventName, v);
		}
	};

	private readonly handleDocumentSelectionChange = () => {
		if (this.isDestroyed) return;
		this.diagCounters.lastEvent = "doc:selectionchange";
		const targetView = this.getDiagnosticTargetView();
		if (Platform.isMobile && targetView && targetView.dom.isConnected) {
			const cmSel = targetView.state?.selection?.main;
			let hasNativeSel = false;
			try {
				const domSel =
					typeof window !== "undefined" && typeof window.getSelection === "function"
						? window.getSelection()
						: null;
				const root = targetView.contentDOM ?? targetView.dom;
				hasNativeSel = Boolean(
					domSel &&
						(domSel.rangeCount ?? 0) > 0 &&
						!domSel.isCollapsed &&
						typeof root?.contains === "function" &&
						root.contains(domSel.anchorNode) &&
						root.contains(domSel.focusNode)
				);
			} catch {
				// Safe diagnostic fallback
			}

			if (this.draggingViews.has(targetView) && (hasNativeSel || Boolean(cmSel && !cmSel.empty))) {
				this.draggingViews.delete(targetView);
				this.activeDragViews.delete(targetView);
				this.scheduleSyncForView(targetView, 60);
			} else if (cmSel && !cmSel.empty && (targetView.hasFocus || this.machine.getState().status === "source_selected")) {
				this.scheduleSyncForView(targetView, 75);
			}
		}
		this.recordDiagnosticEvent("doc:selectionchange", targetView ?? undefined);
	};

	constructor(
		app: App,
		getSettings: () => ArrowsPluginSettings,
		onArrowInserted: (info: LastInsertedArrowInfo) => void
	) {
		this.app = app;
		this.getSettings = getSettings;
		this.onArrowInserted = onArrowInserted;

		if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
			this.windowListenersAttached = true;
			window.addEventListener("pointerup", this.handleWindowPointerEnd, true);
			window.addEventListener("pointercancel", this.handleWindowPointerEnd, true);
		}
		if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
			this.documentListenersAttached = true;
			document.addEventListener("selectionchange", this.handleDocumentSelectionChange);
		}
	}

	getEditorExtensions(): Extension[] {
		return [
			connectHighlightField,
			keymap.of([
				{
					key: "Escape",
					run: () => this.handleEscapeKey()
				}
			]),
			EditorView.domEventHandlers({
				pointerdown: (event, view) => {
					this.diagCounters.pointerDownCount += 1;
					this.diagCounters.lastPointerType = (event as PointerEvent)?.pointerType ?? null;
					this.diagCounters.lastEvent = "pointerdown";
					this.clearBlurTimerForView(view);
					this.draggingViews.add(view);
					this.activeDragViews.add(view);
					const host = this.findHostForView(view);
					const toolbar = host ? this.toolbarsByHost.get(host) : undefined;
					if (this.machine.getState().status === "idle") {
						this.clearDebounceTimerForView(view);
						toolbar?.hideAll();
					}
					this.recordDiagnosticEvent("pointerdown", view);
					return false;
				},
				pointerup: (event, view) => {
					this.diagCounters.pointerUpCount += 1;
					this.diagCounters.lastPointerType = (event as PointerEvent)?.pointerType ?? this.diagCounters.lastPointerType;
					this.diagCounters.lastEvent = "pointerup";
					this.draggingViews.delete(view);
					this.activeDragViews.delete(view);
					if (view.hasFocus || this.machine.getState().status === "source_selected") {
						this.scheduleSyncForView(view, 40);
					}
					this.recordDiagnosticEvent("pointerup", view);
					return false;
				},
				pointercancel: (event, view) => {
					this.diagCounters.pointerCancelCount += 1;
					this.diagCounters.lastPointerType = (event as PointerEvent)?.pointerType ?? this.diagCounters.lastPointerType;
					this.diagCounters.lastEvent = "pointercancel";
					this.draggingViews.delete(view);
					this.activeDragViews.delete(view);
					if (view.hasFocus || this.machine.getState().status === "source_selected") {
						this.scheduleSyncForView(view, 40);
					}
					this.recordDiagnosticEvent("pointercancel", view);
					return false;
				},
				focus: (_event, view) => {
					this.diagCounters.focusCount += 1;
					this.diagCounters.lastEvent = "focus";
					this.clearBlurTimerForView(view);
					if (this.machine.getState().status === "idle" && !view.state.selection.main.empty) {
						this.scheduleSyncForView(view, 40);
					}
					this.recordDiagnosticEvent("focus", view);
					return false;
				},
				blur: (event, view) => {
					this.diagCounters.blurCount += 1;
					this.diagCounters.lastEvent = "blur";
					this.draggingViews.delete(view);
					this.activeDragViews.delete(view);
					const host = this.findHostForView(view);
					const toolbar = host ? this.toolbarsByHost.get(host) : undefined;
					if (this.machine.getState().status === "idle") {
						this.clearDebounceTimerForView(view);
						const related = (event as FocusEvent | undefined)?.relatedTarget ?? null;
						const tapInToolbar =
							Boolean(toolbar?.containsTarget(related)) ||
							(Boolean(Platform.isMobile) && Date.now() - this.lastToolbarPointerDownAt < 250);
						if (tapInToolbar) {
							this.clearBlurTimerForView(view);
							const timerId = window.setTimeout(() => {
								this.blurTimers.delete(view);
								if (
									!this.isDestroyed &&
									view.dom.isConnected &&
									this.machine.getState().status === "idle" &&
									!view.hasFocus
								) {
									const h = this.findHostForView(view);
									h && this.toolbarsByHost.get(h)?.hideAll();
								}
							}, 250);
							this.blurTimers.set(view, timerId);
						} else {
							this.clearBlurTimerForView(view);
							toolbar?.hideAll();
						}
					}
					this.recordDiagnosticEvent("blur", view);
					return false;
				}
			}),
			EditorView.updateListener.of((update) => {
				this.handleEditorUpdate(update);
			})
		];
	}

	handleEscapeKey(): boolean {
		if (this.machine.getState().status !== "source_selected") {
			return false;
		}
		this.cancel("escape-key", true);
		return true;
	}

	handleConnectCommand(editor: Editor): void {
		if (this.isDestroyed) return;
		this.diagCounters.commandCount += 1;
		this.diagCounters.lastEvent = "command:connect";
		const cm = (editor as unknown as { cm?: EditorView }).cm;
		this.recordDiagnosticEvent("command:connect", cm ?? undefined);
		if (!cm) {
			new Notice("Connect Mode is only available inside Live Preview.");
			return;
		}

		const info = this.resolveViewInfo(cm);
		if (!info.markdownView || !info.documentId || !info.isLivePreview) {
			new Notice("Switch to Live Preview mode to use Connect Mode.");
			return;
		}

		const state = this.machine.getState();
		const sel = cm.state.selection.main;
		const docText = cm.state.doc.toString();

		if (state.status === "idle") {
			this.startFromView(cm, info.documentId, docText, sel.from, sel.to, true);
			return;
		}

		if (cm !== this.activeView || info.documentId !== state.documentId) {
			this.cancel("document-switch", true);
			return;
		}

		this.commitOnActiveView(true);
	}

	handleWorkspaceChange(reason: "file-open" | "active-leaf-change" | "layout-change"): void {
		if (this.isDestroyed) return;
		const state = this.machine.getState();
		if (state.status !== "source_selected") {
			if (reason !== "layout-change") {
				this.clearAllDebounceTimers();
				this.hideAllToolbars();
			}
			return;
		}

		if (!this.activeView || !this.activeView.dom.isConnected) {
			this.cancel(reason === "file-open" ? "document-switch" : "left-live-preview", false);
			return;
		}

		const info = this.resolveViewInfo(this.activeView);
		const activeMarkdown = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (
			!info.markdownView ||
			!info.isLivePreview ||
			info.documentId !== state.documentId ||
			(reason === "active-leaf-change" && activeMarkdown !== info.markdownView)
		) {
			this.cancel(info.documentId !== state.documentId ? "document-switch" : "left-live-preview", false);
			return;
		}

		this.syncToolbarForView(this.activeView);
	}

	handleSettingsChanged(): void {
		if (this.isDestroyed) return;
		const state = this.machine.getState();
		if (state.status === "source_selected" && this.activeView) {
			const presets = this.getSettings().presets ?? [];
			if (state.style.presetId) {
				const matching = presets.find((p) => p.id === state.style.presetId);
				const nextStyle = matching
					? presetToConnectStyle(matching)
					: resolveDefaultConnectStyle(this.getSettings());
				const docText = this.activeView.state.doc.toString();
				this.machine.selectStyle(nextStyle, docText, (f, t) =>
					this.activeView ? rangeWithinExcludedContext(f, t, this.activeView.state) : false
				);
			}
			this.syncToolbarForView(this.activeView);
		}
	}

	cancel(reason: ConnectCancelReason = "user-cancel", notify = false): void {
		const prevView = this.activeView;
		if (prevView) {
			this.clearDebounceTimerForView(prevView);
		}
		const cancelled = this.machine.cancel(reason);
		this.activeView = null;
		if (prevView) {
			this.scheduleHighlightSync(prevView);
		}
		this.hideAllToolbars();
		if (cancelled && notify) {
			const msg =
				reason === "command" || reason === "escape-key" || reason === "user-cancel"
					? "Connect Mode cancelled."
					: reason === "document-switch"
						? "Connect Mode cancelled after switching notes."
						: "Connect Mode cancelled.";
			new Notice(msg);
		}
	}

	getDebugSnapshot(): ConnectionDebugSnapshot {
		const state = this.machine.getState();
		if (state.status !== "source_selected") {
			return {
				status: "idle",
				documentId: null,
				docRevision: null,
				sourceRange: null,
				targetRange: null,
				targetValid: false,
				style: null
			};
		}
		return {
			status: "source_selected",
			documentId: state.documentId,
			docRevision: state.docRevision,
			sourceRange: { from: state.sourceFrom, to: state.sourceTo },
			targetRange:
				state.targetFrom !== null && state.targetTo !== null
					? { from: state.targetFrom, to: state.targetTo }
					: null,
			targetValid: state.targetValid,
			style: { ...state.style }
		};
	}

	private getDiagnosticTargetView(): EditorView | null {
		const activeMarkdown = this.app.workspace.getActiveViewOfType(MarkdownView);
		return (
			((activeMarkdown?.editor as unknown as { cm?: EditorView } | undefined)?.cm) ??
			this.activeView ??
			null
		);
	}

	private buildDiagnosticPointSnapshot(viewOverride?: EditorView | null): ConnectDiagnosticsPointSnapshot {
		const state = this.machine.getState();
		const activeMarkdown = this.app.workspace.getActiveViewOfType(MarkdownView);
		const view =
			viewOverride !== undefined
				? viewOverride
				: ((activeMarkdown?.editor as unknown as { cm?: EditorView } | undefined)?.cm) ??
					this.activeView ??
					null;
		const info = view
			? this.resolveViewInfo(view)
			: { markdownView: activeMarkdown ?? null, documentId: activeMarkdown?.file?.path ?? null, isLivePreview: false };

		let domHasSelection = false;
		let domRangeCount = 0;
		let domCollapsed = true;
		let domTextLength = 0;
		let domInActiveEditor: boolean | null = null;
		try {
			const domSel =
				typeof window !== "undefined" && typeof window.getSelection === "function"
					? window.getSelection()
					: null;
			if (domSel) {
				domRangeCount = domSel.rangeCount ?? 0;
				domCollapsed = Boolean(domSel.isCollapsed);
				const text = typeof domSel.toString === "function" ? domSel.toString() : "";
				domTextLength = text.length;
				domHasSelection = domRangeCount > 0 && !domCollapsed && domTextLength > 0;
				const contentRoot = view?.contentDOM ?? view?.dom;
				if (
					domRangeCount > 0 &&
					contentRoot &&
					typeof contentRoot.contains === "function"
				) {
					domInActiveEditor =
						contentRoot.contains(domSel.anchorNode) && contentRoot.contains(domSel.focusNode);
				}
			}
		} catch {
			// Safe read-only diagnostic fallback
		}

		const sel = view?.state?.selection?.main ?? null;
		const cmFrom = sel ? sel.from : null;
		const cmTo = sel ? sel.to : null;
		const cmEmpty = sel ? sel.empty : null;
		const cmTextLength = sel ? Math.max(0, sel.to - sel.from) : null;
		const cmMatchesDomLength = cmTextLength !== null ? cmTextLength === domTextLength : null;

		const isActiveLeaf =
			info.markdownView !== null && info.markdownView === activeMarkdown;
		const hasFocus = Boolean(view?.hasFocus);
		const isDragging = Boolean(view && this.draggingViews.has(view));
		const idleEligible = shouldShowIdleToolbar({
			hasDocument: Boolean(info.markdownView && info.documentId),
			isLivePreview: info.isLivePreview,
			isActiveLeaf,
			hasFocus,
			isDragging,
			selectionEmpty: sel ? sel.empty : true
		});

		let validationOk: boolean | null = null;
		let validationReason: string | null = null;
		let validationMessage: string | null = null;
		if (view && sel && !sel.empty) {
			const defaultStyle = resolveDefaultConnectStyle(this.getSettings());
			const check = validateConnectRange(
				view.state.doc.toString(),
				{ from: sel.from, to: sel.to },
				{
					isBox: isBoxStyle(defaultStyle),
					extraExcluded: rangeWithinExcludedContext(sel.from, sel.to, view.state)
				}
			);
			validationOk = check.ok;
			validationReason = check.reason ?? null;
			validationMessage = check.message ?? null;
		} else if (sel) {
			validationOk = false;
			validationReason = "empty-selection";
			validationMessage = "No CM6 selection range.";
		}

		const host = view ? this.findHostForView(view) : null;
		const toolbar = host ? this.toolbarsByHost.get(host) ?? null : null;
		const visibility = toolbar?.getVisibilitySnapshot() ?? null;

		let visualViewport: {
			width: number;
			height: number;
			offsetTop: number;
			offsetLeft: number;
		} | null = null;
		try {
			const vv = typeof window !== "undefined" ? (window as unknown as { visualViewport?: VisualViewport }).visualViewport : undefined;
			if (vv && typeof vv.width === "number" && typeof vv.height === "number") {
				visualViewport = {
					width: vv.width,
					height: vv.height,
					offsetTop: vv.offsetTop ?? 0,
					offsetLeft: vv.offsetLeft ?? 0
				};
			}
		} catch {
			// Ignore unavailable visualViewport
		}

		let pillInVisualViewport: boolean | null = null;
		if (visibility && !visibility.pillHidden && visibility.pillRect) {
			const r = visibility.pillRect;
			const vpWidth = visualViewport?.width ?? (typeof window !== "undefined" ? window.innerWidth : undefined);
			const vpHeight = visualViewport?.height ?? (typeof window !== "undefined" ? window.innerHeight : undefined);
			const vpTop = visualViewport?.offsetTop ?? 0;
			const vpLeft = visualViewport?.offsetLeft ?? 0;
			if (typeof vpWidth === "number" && typeof vpHeight === "number") {
				pillInVisualViewport =
					r.width > 0 &&
					r.height > 0 &&
					r.bottom > vpTop &&
					r.top < vpTop + vpHeight &&
					r.right > vpLeft &&
					r.left < vpLeft + vpWidth;
			}
		}

		return {
			timestamp: new Date().toISOString(),
			stage1NativeSelection: {
				domHasSelection,
				domRangeCount,
				domCollapsed,
				domTextLength,
				domInActiveEditor
			},
			stage2Cm6Sync: {
				hasEditorView: Boolean(view),
				cmFrom,
				cmTo,
				cmEmpty,
				cmTextLength,
				cmMatchesDomLength
			},
			stage3ToolbarEligibility: {
				platformIsMobile: Boolean(Platform.isMobile),
				documentId: info.documentId,
				viewMode: info.markdownView ? info.markdownView.getMode() : null,
				isLivePreview: info.isLivePreview,
				isActiveLeaf,
				hasFocus,
				isDragging,
				idleEligible,
				validationOk,
				validationReason,
				validationMessage,
				pillHidden: visibility?.pillHidden ?? null,
				dockHidden: visibility?.dockHidden ?? null,
				pillRect: visibility?.pillRect ?? null,
				visualViewport,
				pillInVisualViewport
			},
			stage4InteractionCounters: {
				sessionStatus: state.status,
				activeSessionDocId: state.status === "source_selected" ? state.documentId : null,
				pointerDownCount: this.diagCounters.pointerDownCount,
				pointerUpCount: this.diagCounters.pointerUpCount,
				pointerCancelCount: this.diagCounters.pointerCancelCount,
				lastPointerType: this.diagCounters.lastPointerType,
				selectionUpdateCount: this.diagCounters.selectionUpdateCount,
				focusCount: this.diagCounters.focusCount,
				blurCount: this.diagCounters.blurCount,
				toolbarTapCount: this.diagCounters.toolbarTapCount,
				commandCount: this.diagCounters.commandCount,
				lastEvent: this.diagCounters.lastEvent
			}
		};
	}

	private recordDiagnosticEvent(event: string, viewOverride?: EditorView | null): void {
		if (this.isDestroyed) return;
		const point = this.buildDiagnosticPointSnapshot(viewOverride);
		const entry: ConnectDiagnosticEventEntry = {
			timestamp: point.timestamp,
			event,
			pointerType: point.stage4InteractionCounters.lastPointerType,
			domRangeCount: point.stage1NativeSelection.domRangeCount,
			domCollapsed: point.stage1NativeSelection.domCollapsed,
			domTextLength: point.stage1NativeSelection.domTextLength,
			domInActiveEditor: point.stage1NativeSelection.domInActiveEditor,
			cmFrom: point.stage2Cm6Sync.cmFrom,
			cmTo: point.stage2Cm6Sync.cmTo,
			cmTextLength: point.stage2Cm6Sync.cmTextLength,
			hasFocus: point.stage3ToolbarEligibility.hasFocus,
			isDragging: point.stage3ToolbarEligibility.isDragging,
			idleEligible: point.stage3ToolbarEligibility.idleEligible,
			pillHidden: point.stage3ToolbarEligibility.pillHidden,
			dockHidden: point.stage3ToolbarEligibility.dockHidden,
			pillInVisualViewport: point.stage3ToolbarEligibility.pillInVisualViewport,
			validationReason: point.stage3ToolbarEligibility.validationReason,
			sessionStatus: point.stage4InteractionCounters.sessionStatus
		};
		this.diagnosticEvents.push(entry);
		if (this.diagnosticEvents.length > MAX_DIAGNOSTIC_EVENTS) {
			this.diagnosticEvents.shift();
		}

		if (point.stage1NativeSelection.domHasSelection || point.stage2Cm6Sync.cmEmpty === false) {
			this.lastActiveSelection = {
				...point,
				stage3ToolbarEligibility: {
					...point.stage3ToolbarEligibility,
					// Never retain prose/message strings inside rolling capture if avoidable
					validationMessage: null
				}
			};
		}
	}

	getDiagnosticsSnapshot(): ConnectDiagnosticsSnapshot {
		const livePoint = this.buildDiagnosticPointSnapshot();
		if (livePoint.stage1NativeSelection.domHasSelection || livePoint.stage2Cm6Sync.cmEmpty === false) {
			this.lastActiveSelection = {
				...livePoint,
				stage3ToolbarEligibility: {
					...livePoint.stage3ToolbarEligibility,
					validationMessage: null
				}
			};
		}
		return {
			...livePoint,
			lastActiveSelection: this.lastActiveSelection,
			recentEvents: this.diagnosticEvents.slice()
		};
	}

	destroy(): void {
		this.isDestroyed = true;
		if (this.windowListenersAttached && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
			window.removeEventListener("pointerup", this.handleWindowPointerEnd, true);
			window.removeEventListener("pointercancel", this.handleWindowPointerEnd, true);
			this.windowListenersAttached = false;
		}
		if (this.documentListenersAttached && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
			document.removeEventListener("selectionchange", this.handleDocumentSelectionChange);
			this.documentListenersAttached = false;
		}
		this.activeDragViews.clear();
		this.diagnosticEvents = [];
		this.lastActiveSelection = null;
		this.clearAllDebounceTimers();
		this.cancel("unload", false);
		for (const toolbar of this.toolbarsByHost.values()) {
			toolbar.destroy();
		}
		this.toolbarsByHost.clear();
	}

	private handleEditorUpdate(update: ViewUpdate): void {
		if (this.isDestroyed) return;
		const view = update.view;
		const state = this.machine.getState();

		if (update.selectionSet) {
			this.diagCounters.selectionUpdateCount += 1;
			this.diagCounters.lastEvent = "selectionSet";
			if (
				Platform.isMobile &&
				!update.state.selection.main.empty &&
				this.draggingViews.has(view) &&
				this.diagCounters.lastPointerType === "touch"
			) {
				this.draggingViews.delete(view);
				this.activeDragViews.delete(view);
			}
			if (!update.state.selection.main.empty || state.status === "source_selected") {
				this.recordDiagnosticEvent("selectionSet", view);
			}
		}

		// Fast path: zero overhead while typing when idle with collapsed caret
		if (state.status === "idle" && update.state.selection.main.empty) {
			this.clearDebounceTimerForView(view);
			this.clearBlurTimerForView(view);
			const host = this.findHostForView(view);
			if (host) {
				this.toolbarsByHost.get(host)?.hideAll();
			}
			return;
		}

		const info = this.resolveViewInfo(view);
		if (state.status === "source_selected" && view === this.activeView) {
			if (!info.markdownView || !info.isLivePreview || info.documentId !== state.documentId) {
				this.cancel(info.documentId !== state.documentId ? "document-switch" : "left-live-preview", true);
				return;
			}

			if (update.docChanged) {
				const docText = update.state.doc.toString();
				const mapped = this.machine.handleDocumentChange(update.changes, docText, (f, t) =>
					rangeWithinExcludedContext(f, t, update.state)
				);
				if (!mapped.ok) {
					this.clearDebounceTimerForView(view);
					this.activeView = null;
					this.scheduleHighlightSync(view);
					this.hideAllToolbars();
					new Notice(mapped.message);
					return;
				}
				if (mapped.session.status === "source_selected") {
					this.scheduleHighlightSync(view);
				}
			}
		}

		if (state.status === "idle" && !view.hasFocus && !this.blurTimers.has(view)) {
			this.clearDebounceTimerForView(view);
			const host = this.findHostForView(view);
			if (host) {
				this.toolbarsByHost.get(host)?.hideAll();
			}
			return;
		}

		if (
			update.selectionSet ||
			update.docChanged ||
			update.viewportChanged ||
			update.geometryChanged
		) {
			this.scheduleSyncForView(view, 75);
		}
	}

	private clearAllDebounceTimers(): void {
		for (const timerId of this.debounceTimers.values()) {
			window.clearTimeout(timerId);
		}
		this.debounceTimers.clear();
		for (const timerId of this.blurTimers.values()) {
			window.clearTimeout(timerId);
		}
		this.blurTimers.clear();
	}

	private clearDebounceTimerForView(view: EditorView): void {
		const existing = this.debounceTimers.get(view);
		if (existing !== undefined) {
			window.clearTimeout(existing);
			this.debounceTimers.delete(view);
		}
	}

	private clearBlurTimerForView(view: EditorView): void {
		const existing = this.blurTimers.get(view);
		if (existing !== undefined) {
			window.clearTimeout(existing);
			this.blurTimers.delete(view);
		}
	}

	private scheduleSyncForView(view: EditorView, delayMs: number): void {
		this.clearDebounceTimerForView(view);
		const timerId = window.setTimeout(() => {
			this.debounceTimers.delete(view);
			if (!this.isDestroyed && view.dom.isConnected) {
				this.syncToolbarForView(view);
			}
		}, delayMs);
		this.debounceTimers.set(view, timerId);
	}

	private buildRecommendationForSession(
		session: ActiveConnectSession,
		docText: string,
		presets: ArrowPreset[]
	): MarginBoxRecommendation | null {
		if (!session.targetValid || session.targetFrom === null || session.targetTo === null) {
			return null;
		}
		return evaluateMarginBoxRecommendation(
			docText,
			{ from: session.sourceFrom, to: session.sourceTo },
			{ from: session.targetFrom, to: session.targetTo },
			session.style,
			presets
		);
	}

	private syncToolbarForView(view: EditorView): void {
		if (this.isDestroyed) return;
		const info = this.resolveViewInfo(view);
		const state = this.machine.getState();

		if (state.status === "source_selected") {
			if (view !== this.activeView) {
				return;
			}
			if (!info.markdownView || !info.isLivePreview || info.documentId !== state.documentId) {
				this.cancel(info.documentId !== state.documentId ? "document-switch" : "left-live-preview", false);
				return;
			}

			const sel = view.state.selection.main;
			const docText = view.state.doc.toString();
			const targetExcluded =
				sel.from < sel.to ? rangeWithinExcludedContext(sel.from, sel.to, view.state) : false;

			const res = this.machine.updateTargetSelection({
				documentId: info.documentId,
				docText,
				from: sel.from,
				to: sel.to,
				isLivePreview: info.isLivePreview,
				targetExcluded
			});
			if (!res.ok) {
				this.clearHighlight(view);
				this.activeView = null;
				this.hideAllToolbars();
				return;
			}

			const current = this.machine.getState();
			if (current.status === "source_selected") {
				const presets = this.getSettings().presets ?? [];
				const toolbar = this.ensureToolbarForView(view);
				toolbar?.showConnectDock(
					current,
					presets,
					this.buildRecommendationForSession(current, docText, presets)
				);
			}
			return;
		}

		// Idle state
		const host = this.findHostForView(view);
		const existingToolbar = host ? this.toolbarsByHost.get(host) : undefined;
		const activeMarkdown = this.app.workspace.getActiveViewOfType(MarkdownView);
		const sel = view.state.selection.main;

		if (
			!shouldShowIdleToolbar({
				hasDocument: Boolean(info.markdownView && info.documentId),
				isLivePreview: info.isLivePreview,
				isActiveLeaf: info.markdownView !== null && info.markdownView === activeMarkdown,
				hasFocus: Boolean(view.hasFocus),
				isDragging: this.draggingViews.has(view),
				selectionEmpty: sel.empty
			})
		) {
			existingToolbar?.hideAll();
			if (!sel.empty) {
				this.recordDiagnosticEvent("syncToolbar:hidden", view);
			}
			return;
		}

		const defaultStyle = resolveDefaultConnectStyle(this.getSettings());
		const docText = view.state.doc.toString();
		const check = validateConnectRange(
			docText,
			{ from: sel.from, to: sel.to },
			{
				isBox: isBoxStyle(defaultStyle),
				extraExcluded: rangeWithinExcludedContext(sel.from, sel.to, view.state)
			}
		);
		if (!check.ok) {
			existingToolbar?.hideAll();
			this.recordDiagnosticEvent("syncToolbar:invalid", view);
			return;
		}

		const toolbar = this.ensureToolbarForView(view);
		toolbar?.showIdlePill(view, sel.from, sel.to);
		this.recordDiagnosticEvent("syncToolbar:shown", view);
	}

	private startFromView(
		view: EditorView,
		documentId: string,
		docText: string,
		from: number,
		to: number,
		notifyOnFailure: boolean
	): void {
		const style = resolveDefaultConnectStyle(this.getSettings());
		const excluded = from < to ? rangeWithinExcludedContext(from, to, view.state) : false;
		const res = this.machine.start({
			documentId,
			docText,
			from,
			to,
			isLivePreview: this.resolveViewInfo(view).isLivePreview,
			style,
			sourceExcluded: excluded
		});

		if (!res.ok) {
			if (notifyOnFailure) {
				new Notice(res.message);
			}
			return;
		}

		this.clearBlurTimerForView(view);
		if (this.activeView && this.activeView !== view) {
			const prev = this.activeView;
			this.activeView = view;
			this.scheduleHighlightSync(prev);
		} else {
			this.activeView = view;
		}

		// Collapse selection cleanly to end of source and apply highlight without forcing scroll jump
		view.dispatch({
			selection: { anchor: to, head: to },
			effects: setConnectHighlightEffect.of({ from, to })
		});

		const presets = this.getSettings().presets ?? [];
		const toolbar = this.ensureToolbarForView(view);
		toolbar?.showConnectDock(res.session, presets, null);
	}

	private handleStartFromToolbar(view: EditorView): void {
		this.diagCounters.toolbarTapCount += 1;
		this.diagCounters.lastEvent = "toolbar:start";
		this.recordDiagnosticEvent("toolbar:start", view);
		const info = this.resolveViewInfo(view);
		if (!info.markdownView || !info.documentId || !info.isLivePreview) {
			new Notice("Connect Mode only works in Live Preview mode.");
			return;
		}
		const sel = view.state.selection.main;
		const docText = view.state.doc.toString();
		this.startFromView(view, info.documentId, docText, sel.from, sel.to, true);
	}

	private handlePresetSelect(preset: ArrowPreset): void {
		const state = this.machine.getState();
		if (state.status !== "source_selected" || !this.activeView) return;

		const view = this.activeView;
		const info = this.resolveViewInfo(view);
		if (!info.markdownView || !info.isLivePreview || info.documentId !== state.documentId) {
			this.cancel(info.documentId !== state.documentId ? "document-switch" : "left-live-preview", true);
			return;
		}

		const docText = view.state.doc.toString();
		const sel = view.state.selection.main;
		this.machine.updateTargetSelection({
			documentId: info.documentId,
			docText,
			from: sel.from,
			to: sel.to,
			isLivePreview: info.isLivePreview,
			targetExcluded:
				sel.from < sel.to ? rangeWithinExcludedContext(sel.from, sel.to, view.state) : false
		});

		const res = this.machine.selectStyle(presetToConnectStyle(preset), docText, (f, t) =>
			rangeWithinExcludedContext(f, t, view.state)
		);
		if (!res.ok) {
			new Notice(res.message);
			return;
		}

		const presets = this.getSettings().presets ?? [];
		const toolbar = this.ensureToolbarForView(view);
		toolbar?.showConnectDock(
			res.session,
			presets,
			this.buildRecommendationForSession(res.session, docText, presets)
		);
	}

	private handleUseMarginBox(): void {
		const state = this.machine.getState();
		if (state.status !== "source_selected" || !this.activeView) return;

		const view = this.activeView;
		const info = this.resolveViewInfo(view);
		if (!info.markdownView || !info.isLivePreview || info.documentId !== state.documentId) {
			this.cancel(info.documentId !== state.documentId ? "document-switch" : "left-live-preview", true);
			return;
		}

		this.diagCounters.toolbarTapCount += 1;
		this.diagCounters.lastEvent = "toolbar:use-margin-box";
		this.recordDiagnosticEvent("toolbar:use-margin-box", view);

		const docText = view.state.doc.toString();
		const sel = view.state.selection.main;
		this.machine.updateTargetSelection({
			documentId: info.documentId,
			docText,
			from: sel.from,
			to: sel.to,
			isLivePreview: info.isLivePreview,
			targetExcluded:
				sel.from < sel.to ? rangeWithinExcludedContext(sel.from, sel.to, view.state) : false
		});

		const presets = this.getSettings().presets ?? [];
		const res = this.machine.applyMarginBoxRecommendation(docText, presets, (f, t) =>
			rangeWithinExcludedContext(f, t, view.state)
		);
		if (!res.ok) {
			new Notice(res.message);
			return;
		}

		const toolbar = this.ensureToolbarForView(view);
		toolbar?.showConnectDock(
			res.session,
			presets,
			this.buildRecommendationForSession(res.session, docText, presets)
		);
	}

	private commitOnActiveView(notifySuccess: boolean): void {
		this.diagCounters.toolbarTapCount += 1;
		this.diagCounters.lastEvent = "toolbar:commit";
		const view = this.activeView;
		const state = this.machine.getState();
		if (!view || state.status !== "source_selected") return;

		this.clearDebounceTimerForView(view);

		const info = this.resolveViewInfo(view);
		if (!info.markdownView || !info.documentId || !info.isLivePreview) {
			this.cancel("left-live-preview", true);
			return;
		}

		const sel = view.state.selection.main;
		const docText = view.state.doc.toString();
		const sourceExcluded = rangeWithinExcludedContext(state.sourceFrom, state.sourceTo, view.state);
		const targetExcluded =
			sel.from < sel.to ? rangeWithinExcludedContext(sel.from, sel.to, view.state) : false;

		const result = commitWithLiveSelection(this.machine, info.markdownView.editor, {
			documentId: info.documentId,
			docText,
			from: sel.from,
			to: sel.to,
			isLivePreview: info.isLivePreview,
			sourceExcluded,
			targetExcluded,
			defaultLabelOrientation: getDefaultOrientationForStyle(state.style, this.getSettings())
		});

		if (!result.ok) {
			if (result.cancelled) {
				this.clearHighlight(view);
				this.activeView = null;
				this.hideAllToolbars();
			} else {
				this.syncToolbarForView(view);
			}
			new Notice(result.message);
			return;
		}

		this.clearHighlight(view);
		this.activeView = null;
		this.hideAllToolbars();
		this.onArrowInserted({ id: result.arrowId, isBox: result.isBox });
		if (notifySuccess) {
			new Notice(`Connected arrow: ${result.arrowId}`);
		}
	}

	private resolveViewInfo(editorView: EditorView): {
		markdownView: MarkdownView | null;
		documentId: string | null;
		isLivePreview: boolean;
	} {
		const cmLivePreview = Boolean(editorView.state.field(editorLivePreviewField, false));
		let matchedView: MarkdownView | null = null;

		const active = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (active && (active.editor as unknown as { cm?: EditorView })?.cm === editorView) {
			matchedView = active;
		} else {
			this.app.workspace.iterateAllLeaves((leaf) => {
				if (matchedView) return;
				if (leaf?.view instanceof MarkdownView) {
					const cm = (leaf.view.editor as unknown as { cm?: EditorView })?.cm;
					if (cm === editorView) {
						matchedView = leaf.view;
					}
				}
			});
		}

		if (!matchedView) {
			return { markdownView: null, documentId: null, isLivePreview: false };
		}

		const isSourceMode = matchedView.getMode() === "source";
		const leafId = (matchedView.leaf as unknown as { id?: string })?.id ?? "leaf";
		const documentId = matchedView.file?.path ?? `untitled:${leafId}`;
		return {
			markdownView: matchedView,
			documentId,
			isLivePreview: cmLivePreview && isSourceMode
		};
	}

	private findHostForView(view: EditorView): HTMLElement | null {
		const sourceView = view.dom.closest(".markdown-source-view");
		if (sourceView instanceof HTMLElement) {
			return sourceView;
		}
		return view.dom.parentElement instanceof HTMLElement ? view.dom.parentElement : null;
	}

	private ensureToolbarForView(view: EditorView): FloatingConnectToolbar | null {
		const host = this.findHostForView(view);
		if (!host || !host.isConnected) return null;

		for (const [el, tb] of Array.from(this.toolbarsByHost.entries())) {
			if (!el.isConnected) {
				tb.destroy();
				this.toolbarsByHost.delete(el);
			}
		}

		let toolbar = this.toolbarsByHost.get(host);
		if (!toolbar) {
			toolbar = new FloatingConnectToolbar(host, view, {
				onStartConnect: (targetView) => this.handleStartFromToolbar(targetView),
				onSelectPreset: (preset) => this.handlePresetSelect(preset),
				onUseMarginBox: () => this.handleUseMarginBox(),
				onCommitConnect: () => this.commitOnActiveView(true),
				onCancelConnect: () => this.cancel("user-cancel", false),
				onToolbarPointerDown: () => {
					this.lastToolbarPointerDownAt = Date.now();
					this.diagCounters.lastEvent = "toolbar:pointerdown";
					this.recordDiagnosticEvent("toolbar:pointerdown", this.getDiagnosticTargetView());
				}
			});
			this.toolbarsByHost.set(host, toolbar);
		} else {
			toolbar.setView(view);
		}

		for (const [el, tb] of this.toolbarsByHost.entries()) {
			if (el !== host) {
				tb.hideAll();
			}
		}
		return toolbar;
	}

	private hideAllToolbars(): void {
		for (const toolbar of this.toolbarsByHost.values()) {
			toolbar.hideAll();
		}
	}

	private scheduleHighlightSync(view: EditorView): void {
		queueMicrotask(() => {
			if (this.isDestroyed || !view.dom.isConnected) return;
			const state = this.machine.getState();
			const effectVal =
				state.status === "source_selected" &&
				this.activeView === view &&
				state.sourceFrom < state.sourceTo &&
				state.sourceTo <= view.state.doc.length
					? { from: state.sourceFrom, to: state.sourceTo }
					: null;
			view.dispatch({
				effects: setConnectHighlightEffect.of(effectVal)
			});
		});
	}

	private clearHighlight(view: EditorView): void {
		this.scheduleHighlightSync(view);
	}
}
