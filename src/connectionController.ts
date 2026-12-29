import { App, Editor, MarkdownView, Menu, Notice, Platform, editorLivePreviewField } from "obsidian";
import { ChangeDesc, Compartment, EditorState, Extension, Facet, Prec, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewUpdate, keymap } from "@codemirror/view";
import { BOX } from "./consts";
import { ArrowPreset, ArrowsPluginSettings, LabelOrientation } from "./settings";
import { ArrowLineStyle, colorToEffectiveColor, rangeWithinExcludedContext } from "./utils";
import { arrowsViewPlugin, getCachedLivePreviewScan } from "./arrowsViewPlugin";
import {
	ConnectArrowStyleOptions,
	ConnectTextRange,
	ConnectValidationReason,
	DocumentAnalysisSnapshot,
	GuidedRepairAction,
	MarkdownBlockInfo,
	SnapshotBranchRef,
	StructuralDiagnostic,
	StructuralDiagnosticsReport,
	TextChangeSpec,
	TokenAnchorSnapshot,
	analyzeDocumentArrowTokens,
	analyzeDocumentArrowsFromTokens,
	analyzeDocumentSnapshot,
	buildConnectArrowChanges,
	buildDeleteArrowChanges,
	buildDeleteBranchChanges,
	buildGuidedRepairChanges,
	buildReconnectArrowChanges,
	findAllArrowIdsAtOffset,
	getLineNumberAtOffset,
	getVisibleDiagnostics,
	isRangeInUnsafeMarkdown,
	resolveGroupBranchRefs,
	toTokenAnchorSnapshot,
	validateBranchRefAgainstDoc,
	validateConnectRange,
	validateReconnectRange
} from "./arrowDocumentOps";
import {
	AtomicMutationErrorCode,
	AtomicMutationIdentityCheck,
	AtomicMutationOutcome,
	AtomicMutationStatus,
	AuthoritativeDocSource,
	CapturedEditorRevision,
	LastInsertedArrowInfo,
	MORE_ARROWS_TX_ANNOTATION,
	applyAtomicTextChangesWithOutcome,
	captureAuthoritativeEditorRevision,
	isCapturedRevisionCurrent
} from "./quickInsertModal";

export type InteractionMode = "normal" | "connection";
export type EditorOwnership = "normal" | "connection_browse" | "anchor_select";

export type OwnershipTransitionFailureReason =
	| "missing-view"
	| "missing-state"
	| "missing-compartment"
	| "missing-dispatch"
	| "dispatch-threw"
	| "reconfigure-not-applied"
	| "editable-mismatch"
	| "guard-mismatch"
	| "view-disconnected";

export interface EditorOwnershipInspection {
	compartmentPresent: boolean;
	installedExtensionMatches: boolean;
	installedOwnership: EditorOwnership;
	guardInstalled: boolean;
	effectiveEditable: boolean | null;
	connected: boolean;
}

export interface OwnershipTransitionResult {
	ok: boolean;
	requested: EditorOwnership;
	verifiedOwnership: EditorOwnership;
	previousOwnership: EditorOwnership;
	compartmentPresent: boolean;
	extensionInstalled: boolean;
	guardInstalled: boolean;
	beforeEditable: boolean | null;
	afterEditable: boolean | null;
	connected: boolean;
	failureReason: OwnershipTransitionFailureReason | null;
}

export interface HeaderModeToggleState {
	mode: InteractionMode;
	requestedMode: InteractionMode;
	effectiveOwnership: EditorOwnership;
	releasePending: boolean;
	isActive: boolean;
	isReleasePending: boolean;
	ariaPressed: "true" | "false" | "mixed";
	label: string;
}

export const moreArrowsOwnershipFacet = Facet.define<EditorOwnership, EditorOwnership | null>({
	combine: (values) => (values.length > 0 ? values[values.length - 1] : null)
});

export const moreArrowsMutationGuardActiveFacet = Facet.define<boolean, boolean>({
	combine: (values) => values.some(Boolean)
});

export function deriveEffectiveOwnership(
	mode: InteractionMode,
	opStatus: ConnectionState["status"],
	ownsOperation: boolean
): EditorOwnership {
	if (ownsOperation && (opStatus === "source_selected" || opStatus === "reconnecting")) {
		return "anchor_select";
	}
	return mode === "connection" ? "connection_browse" : "normal";
}

export function isEditorViewEditable(view: EditorView | null | undefined): boolean | null {
	if (!view || typeof view.state?.facet !== "function") {
		return null;
	}
	return Boolean(view.state.facet(EditorView.editable));
}

export function shouldAllowMutationTransaction(tr: Transaction): boolean {
	if (!tr.docChanged) {
		return true;
	}
	if (tr.annotation(MORE_ARROWS_TX_ANNOTATION)) {
		return true;
	}
	if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) {
		return true;
	}
	if (tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move")) {
		return false;
	}
	// Preserve external/third-party non-user transactions so S05 handles them via ChangeDesc.
	return true;
}

export function shouldBlockGuardedBeforeInput(inputType: string | null | undefined): boolean {
	if (!inputType) return true;
	return inputType !== "historyUndo" && inputType !== "historyRedo";
}

export function shouldBlockGuardedKeydown(ev: {
	key?: string;
	metaKey?: boolean;
	ctrlKey?: boolean;
	altKey?: boolean;
	isComposing?: boolean;
	defaultPrevented?: boolean;
}): boolean {
	if (ev.defaultPrevented) return false;
	const key = ev.key ?? "";
	const hasMod = Boolean(ev.metaKey || ev.ctrlKey);
	if (ev.isComposing || key === "Process") {
		return true;
	}
	if (hasMod) {
		const lower = key.toLowerCase();
		return lower === "x" || lower === "v" || lower === "backspace" || lower === "delete";
	}
	if (key === "Backspace" || key === "Delete" || key === "Enter" || key === "Tab") {
		return true;
	}
	if (key.length === 1 && !ev.altKey) {
		return true;
	}
	return false;
}

export function createMoreArrowsMutationGuardExtension(
	isGuarded?: (view: EditorView) => boolean
): Extension {
	const checkGuarded = (view: EditorView): boolean => {
		const facetActive =
			typeof view?.state?.facet === "function"
				? Boolean(view.state.facet(moreArrowsMutationGuardActiveFacet))
				: false;
		if (!facetActive) return false;
		return isGuarded ? isGuarded(view) : true;
	};
	return [
		moreArrowsMutationGuardActiveFacet.of(true),
		EditorState.transactionFilter.of((tr) => {
			if (!tr.startState.facet(moreArrowsMutationGuardActiveFacet)) {
				return tr;
			}
			return shouldAllowMutationTransaction(tr) ? tr : [];
		}),
		EditorView.inputHandler.of((view) => (checkGuarded(view) ? true : false)),
		EditorView.domEventHandlers({
			beforeinput: (event, view) => {
				if (!checkGuarded(view)) return false;
				const inputType = (event as InputEvent)?.inputType ?? "";
				if (shouldBlockGuardedBeforeInput(inputType)) {
					event.preventDefault();
					return true;
				}
				return false;
			},
			paste: (event, view) => {
				if (!checkGuarded(view)) return false;
				event.preventDefault();
				return true;
			},
			cut: (event, view) => {
				if (!checkGuarded(view)) return false;
				event.preventDefault();
				return true;
			},
			drop: (event, view) => {
				if (!checkGuarded(view)) return false;
				event.preventDefault();
				return true;
			},
			keydown: (event, view) => {
				if (!checkGuarded(view)) return false;
				if (shouldBlockGuardedKeydown(event)) {
					event.preventDefault();
					return true;
				}
				return false;
			}
		})
	];
}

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
	| "mode-exit"
	| "source-modified"
	| "source-stale"
	| "source-invalidated"
	| "mutation-indeterminate"
	| "ownership-failed"
	| "command"
	| "unload";

export interface SelectedConnectionSession {
	status: "selected";
	documentId: string;
	arrowId: string;
	branchOrdinal: number | null;
	branchRef: SnapshotBranchRef | null;
	groupEndCount: number;
	sourceOffset: number;
	sourceToken: TokenAnchorSnapshot;
	sourceCloseToken: TokenAnchorSnapshot | null;
	targetOffsets: number[];
	targetTokens: Array<{ open: TokenAnchorSnapshot; close: TokenAnchorSnapshot | null }>;
	jumpCursor: number;
	isReadingView: boolean;
}

export type ReconnectMode =
	| "reconnect-endpoint"
	| "attach-missing"
	| "reselect-unclosed-box";

export interface ActiveReconnectSession {
	status: "reconnecting";
	sessionId: number;
	originMode: InteractionMode;
	mode: ReconnectMode;
	role: "source" | "target";
	documentId: string;
	docRevision: number;
	arrowId: string;
	branchOrdinal: number | null;
	branchRef: SnapshotBranchRef | null;
	isBox: boolean;
	groupEndCount: number;
	relocatedOpen: TokenAnchorSnapshot | null;
	relocatedClose: TokenAnchorSnapshot | null;
	relocatedTokens: TokenAnchorSnapshot[];
	stationaryTokens: TokenAnchorSnapshot[];
	sourcePreview: string;
	targetFrom: number | null;
	targetTo: number | null;
	targetPreview: string | null;
	targetValid: boolean;
	targetReason: string | null;
	targetMessage: string | null;
}

export interface ActiveConnectSession {
	status: "source_selected";
	sessionId: number;
	originMode: InteractionMode;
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

export type ConnectionState =
	| { status: "idle" }
	| SelectedConnectionSession
	| ActiveConnectSession
	| ActiveReconnectSession;

export interface PassiveDiagnosticsTelemetry {
	lastScanMs: number;
	lastDiagnosticsMs: number;
	lastFilterMs: number;
	scanReuseHits: number;
	scanFullRuns: number;
	structuralDiagnosticCount: number;
	visibleDiagnosticCount: number;
}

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
	| { ok: true; arrowId: string; isBox: boolean; mutationOutcome?: AtomicMutationOutcome }
	| {
			ok: false;
			cancelled: boolean;
			reason:
				| ConnectValidationReason
				| ConnectCancelReason
				| "not-active"
				| "not-live-preview"
				| "revision-mismatch"
				| "atomic-unavailable"
				| "mutation-indeterminate"
				| "ime-composing"
				| "stale-revision"
				| "authoritative-identity-changed";
			message: string;
			mutationOutcome?: AtomicMutationOutcome;
	  };

export interface ConnectionDebugSnapshot {
	status: ConnectionState["status"];
	interactionMode: InteractionMode;
	effectiveOwnership: EditorOwnership;
	effectiveEditable: boolean | null;
	compartmentPresent: boolean | null;
	guardInstalled: boolean | null;
	releasePending: boolean;
	pendingReleaseCount: number;
	disconnectedUnverifiedCount: number;
	lastTransitionOk: boolean | null;
	lastFailureReason: OwnershipTransitionFailureReason | null;
	originMode: InteractionMode | null;
	documentId: string | null;
	docRevision: number | null;
	selectedArrowId: string | null;
	selectedBranchOrdinal: number | null;
	reconnectMode: ReconnectMode | null;
	reconnectRole: "source" | "target" | null;
	sourceRange: ConnectTextRange | null;
	targetRange: ConnectTextRange | null;
	targetValid: boolean;
	style: ConnectStyleSelection | null;
	diagnosticsTelemetry: PassiveDiagnosticsTelemetry;
}

export interface MarginBoxRecommendation {
	recommended: boolean;
	interveningLines: number;
	targetPresetId: string | null;
	targetPresetName: string | null;
}

export type DiagnosticErrorCode =
	| AtomicMutationErrorCode
	| "EXTERNAL_LOOKUP_EXCEPTION"
	| "EXTERNAL_READ_EXCEPTION"
	| "EXTERNAL_READ_REJECTED"
	| "EXTERNAL_READ_INVALID_RESULT"
	| "EXTERNAL_VALIDATION_TIMEOUT"
	| "EXTERNAL_VALIDATION_WAIT_LIMIT"
	| "UNCLASSIFIED_HOST_EXCEPTION";

export type DiagnosticOperationKind =
	| "connect"
	| "reconnect"
	| "delete"
	| "repair"
	| "external-validation"
	| "ownership";

const ALLOWED_DIAGNOSTIC_ERROR_CODES: ReadonlySet<string> = new Set<DiagnosticErrorCode>([
	"DISPATCH_EXCEPTION",
	"AUTHORITATIVE_STATE_UNAVAILABLE",
	"AUTHORITATIVE_IDENTITY_CHANGED",
	"DOCUMENT_DIVERGED",
	"DISPATCH_UNAVAILABLE",
	"UNMODIFIED_AFTER_DISPATCH",
	"PRE_DISPATCH_VALIDATION_EXCEPTION",
	"EXTERNAL_LOOKUP_EXCEPTION",
	"EXTERNAL_READ_EXCEPTION",
	"EXTERNAL_READ_REJECTED",
	"EXTERNAL_READ_INVALID_RESULT",
	"EXTERNAL_VALIDATION_TIMEOUT",
	"EXTERNAL_VALIDATION_WAIT_LIMIT",
	"UNCLASSIFIED_HOST_EXCEPTION"
]);

const ALLOWED_DIAGNOSTIC_OPERATIONS: ReadonlySet<string> = new Set<DiagnosticOperationKind>([
	"connect",
	"reconnect",
	"delete",
	"repair",
	"external-validation",
	"ownership"
]);

const ALLOWED_MUTATION_OUTCOMES: ReadonlySet<string> = new Set<AtomicMutationStatus>([
	"COMMITTED",
	"NOT_COMMITTED",
	"INDETERMINATE"
]);

const ALLOWED_MUTATION_REASONS: ReadonlySet<string> = new Set<AtomicMutationOutcome["reason"]>([
	"verified-doc-match",
	"empty-changes",
	"dispatch-unavailable",
	"unmodified-after-dispatch",
	"unmodified-after-throw",
	"doc-diverged",
	"doc-unreadable-after-dispatch",
	"doc-unreadable-before-dispatch",
	"authoritative-identity-changed"
]);

const ALLOWED_AUTHORITATIVE_SOURCES: ReadonlySet<string> = new Set<AuthoritativeDocSource>([
	"cm6",
	"editor-wrapper",
	"none"
]);

export type DiagnosticPointerType = "mouse" | "touch" | "pen" | "unknown";

const ALLOWED_POINTER_TYPES: ReadonlySet<string> = new Set<DiagnosticPointerType>([
	"mouse",
	"touch",
	"pen",
	"unknown"
]);

const ALLOWED_CONNECTION_STATUSES: ReadonlySet<string> = new Set<ConnectionState["status"]>([
	"idle",
	"selected",
	"source_selected",
	"reconnecting"
]);

const ALLOWED_VALIDATION_REASONS: ReadonlySet<string> = new Set<ConnectValidationReason>([
	"invalid-range",
	"empty-selection",
	"multiline-box",
	"contains-reserved-braces",
	"excluded-context",
	"overlaps-existing-token",
	"source-target-overlap",
	"invalid-id",
	"duplicate-id"
]);

const ALLOWED_DIAGNOSTIC_EVENT_REGEX = /^[a-zA-Z0-9:_-]{1,64}$/;
const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

function safeReadOwnOrProtoProp(obj: Record<string, unknown>, key: string): unknown {
	try {
		return obj[key];
	} catch {
		return undefined;
	}
}

export function sanitizePointerType(raw: unknown): DiagnosticPointerType | null {
	if (raw === null || raw === undefined || raw === "") {
		return null;
	}
	if (typeof raw === "string" && ALLOWED_POINTER_TYPES.has(raw)) {
		return raw as DiagnosticPointerType;
	}
	return "unknown";
}

function readOptionalPointerTypeUpdate(event: unknown): {
	hasUpdate: boolean;
	value: DiagnosticPointerType | null;
} {
	if (!event || typeof event !== "object") {
		return { hasUpdate: false, value: null };
	}
	try {
		if (!("pointerType" in event)) {
			return { hasUpdate: false, value: null };
		}
		const raw = (event as { pointerType?: unknown }).pointerType;
		if (raw === undefined || raw === null) {
			return { hasUpdate: false, value: null };
		}
		return { hasUpdate: true, value: sanitizePointerType(raw) };
	} catch {
		return { hasUpdate: true, value: "unknown" };
	}
}

function readInitialPointerType(event: unknown): DiagnosticPointerType | null {
	if (!event || typeof event !== "object") {
		return null;
	}
	try {
		return sanitizePointerType((event as { pointerType?: unknown }).pointerType);
	} catch {
		return "unknown";
	}
}

function sanitizeDiagnosticNumber(
	raw: unknown,
	opts: { nonNegative?: boolean; integer?: boolean } = {}
): number | null {
	if (typeof raw !== "number" || !Number.isFinite(raw)) {
		return null;
	}
	if (opts.integer && !Number.isInteger(raw)) {
		return null;
	}
	if (opts.nonNegative && raw < 0) {
		return null;
	}
	return raw;
}

function sanitizeDiagnosticRequiredCount(raw: unknown): number {
	return sanitizeDiagnosticNumber(raw, { nonNegative: true, integer: true }) ?? 0;
}

function sanitizeDiagnosticBoolean(raw: unknown): boolean | null {
	return typeof raw === "boolean" ? raw : null;
}

function sanitizeDiagnosticRequiredBoolean(raw: unknown): boolean {
	return typeof raw === "boolean" ? raw : false;
}

function sanitizeDiagnosticEventName(raw: unknown): string {
	return typeof raw === "string" && ALLOWED_DIAGNOSTIC_EVENT_REGEX.test(raw)
		? raw
		: "unknown:event";
}

function sanitizeDiagnosticOptionalEventName(raw: unknown): string | null {
	if (raw === null || raw === undefined) {
		return null;
	}
	return sanitizeDiagnosticEventName(raw);
}

function sanitizeDiagnosticValidationReason(raw: unknown): ConnectValidationReason | null {
	return typeof raw === "string" && ALLOWED_VALIDATION_REASONS.has(raw)
		? (raw as ConnectValidationReason)
		: null;
}

function sanitizeDiagnosticSessionStatus(raw: unknown): ConnectionState["status"] {
	return typeof raw === "string" && ALLOWED_CONNECTION_STATUSES.has(raw)
		? (raw as ConnectionState["status"])
		: "idle";
}

function sanitizeDiagnosticTimestamp(raw: unknown): string {
	return typeof raw === "string" && ISO_TIMESTAMP_REGEX.test(raw)
		? raw
		: new Date().toISOString();
}

export interface ConnectDiagnosticEventMetadata {
	mutationOutcome?: AtomicMutationStatus;
	mutationReason?: AtomicMutationOutcome["reason"];
	authoritativeSource?: AuthoritativeDocSource;
	authoritativeAvailable?: boolean;
	exceptionOccurred?: boolean;
	errorCode?: DiagnosticErrorCode;
	operation?: DiagnosticOperationKind;
	sessionId?: number;
}

/**
 * Runtime trust boundary for diagnostic event metadata.
 * Accepts only finite allowlisted internal classifications and numeric/boolean operational fields;
 * drops all raw exception messages, stacks, cause chains, host strings, or arbitrary extra keys.
 */
export function sanitizeDiagnosticEventMetadata(meta?: unknown): ConnectDiagnosticEventMetadata {
	if (!meta || typeof meta !== "object") {
		return {};
	}
	const src = meta as Record<string, unknown>;
	const clean: ConnectDiagnosticEventMetadata = {};

	const operation = safeReadOwnOrProtoProp(src, "operation");
	if (typeof operation === "string" && ALLOWED_DIAGNOSTIC_OPERATIONS.has(operation)) {
		clean.operation = operation as DiagnosticOperationKind;
	}
	const sessionId = safeReadOwnOrProtoProp(src, "sessionId");
	if (typeof sessionId === "number" && Number.isInteger(sessionId) && sessionId >= 0) {
		clean.sessionId = sessionId;
	}
	const mutationOutcome = safeReadOwnOrProtoProp(src, "mutationOutcome");
	if (typeof mutationOutcome === "string" && ALLOWED_MUTATION_OUTCOMES.has(mutationOutcome)) {
		clean.mutationOutcome = mutationOutcome as AtomicMutationStatus;
	}
	const mutationReason = safeReadOwnOrProtoProp(src, "mutationReason");
	if (typeof mutationReason === "string" && ALLOWED_MUTATION_REASONS.has(mutationReason)) {
		clean.mutationReason = mutationReason as AtomicMutationOutcome["reason"];
	}
	const authoritativeSource = safeReadOwnOrProtoProp(src, "authoritativeSource");
	if (
		typeof authoritativeSource === "string" &&
		ALLOWED_AUTHORITATIVE_SOURCES.has(authoritativeSource)
	) {
		clean.authoritativeSource = authoritativeSource as AuthoritativeDocSource;
	}
	const authoritativeAvailable = safeReadOwnOrProtoProp(src, "authoritativeAvailable");
	if (typeof authoritativeAvailable === "boolean") {
		clean.authoritativeAvailable = authoritativeAvailable;
	}
	const exceptionOccurred = safeReadOwnOrProtoProp(src, "exceptionOccurred");
	if (typeof exceptionOccurred === "boolean") {
		clean.exceptionOccurred = exceptionOccurred;
	}
	const errorCode = safeReadOwnOrProtoProp(src, "errorCode");
	if (typeof errorCode === "string") {
		clean.errorCode = ALLOWED_DIAGNOSTIC_ERROR_CODES.has(errorCode)
			? (errorCode as DiagnosticErrorCode)
			: "UNCLASSIFIED_HOST_EXCEPTION";
	} else if (errorCode !== undefined) {
		clean.errorCode = "UNCLASSIFIED_HOST_EXCEPTION";
	}
	return clean;
}

export function sanitizeDiagnosticEventEntry(raw: unknown): ConnectDiagnosticEventEntry {
	const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const cleanMeta = sanitizeDiagnosticEventMetadata(src);
	return {
		timestamp: sanitizeDiagnosticTimestamp(safeReadOwnOrProtoProp(src, "timestamp")),
		event: sanitizeDiagnosticEventName(safeReadOwnOrProtoProp(src, "event")),
		pointerType: sanitizePointerType(safeReadOwnOrProtoProp(src, "pointerType")),
		domRangeCount: sanitizeDiagnosticRequiredCount(safeReadOwnOrProtoProp(src, "domRangeCount")),
		domCollapsed: sanitizeDiagnosticRequiredBoolean(safeReadOwnOrProtoProp(src, "domCollapsed")),
		domTextLength: sanitizeDiagnosticRequiredCount(safeReadOwnOrProtoProp(src, "domTextLength")),
		domInActiveEditor: sanitizeDiagnosticBoolean(safeReadOwnOrProtoProp(src, "domInActiveEditor")),
		cmFrom: sanitizeDiagnosticNumber(safeReadOwnOrProtoProp(src, "cmFrom"), {
			nonNegative: true,
			integer: true
		}),
		cmTo: sanitizeDiagnosticNumber(safeReadOwnOrProtoProp(src, "cmTo"), {
			nonNegative: true,
			integer: true
		}),
		cmTextLength: sanitizeDiagnosticNumber(safeReadOwnOrProtoProp(src, "cmTextLength"), {
			nonNegative: true,
			integer: true
		}),
		hasFocus: sanitizeDiagnosticRequiredBoolean(safeReadOwnOrProtoProp(src, "hasFocus")),
		isDragging: sanitizeDiagnosticRequiredBoolean(safeReadOwnOrProtoProp(src, "isDragging")),
		idleEligible: sanitizeDiagnosticRequiredBoolean(safeReadOwnOrProtoProp(src, "idleEligible")),
		pillHidden: sanitizeDiagnosticBoolean(safeReadOwnOrProtoProp(src, "pillHidden")),
		dockHidden: sanitizeDiagnosticBoolean(safeReadOwnOrProtoProp(src, "dockHidden")),
		pillInVisualViewport: sanitizeDiagnosticBoolean(
			safeReadOwnOrProtoProp(src, "pillInVisualViewport")
		),
		validationReason: sanitizeDiagnosticValidationReason(
			safeReadOwnOrProtoProp(src, "validationReason")
		),
		sessionStatus: sanitizeDiagnosticSessionStatus(safeReadOwnOrProtoProp(src, "sessionStatus")),
		...(cleanMeta.mutationOutcome !== undefined ? { mutationOutcome: cleanMeta.mutationOutcome } : {}),
		...(cleanMeta.mutationReason !== undefined ? { mutationReason: cleanMeta.mutationReason } : {}),
		...(cleanMeta.authoritativeSource !== undefined
			? { authoritativeSource: cleanMeta.authoritativeSource }
			: {}),
		...(cleanMeta.authoritativeAvailable !== undefined
			? { authoritativeAvailable: cleanMeta.authoritativeAvailable }
			: {}),
		...(cleanMeta.exceptionOccurred !== undefined
			? { exceptionOccurred: cleanMeta.exceptionOccurred }
			: {}),
		...(cleanMeta.errorCode !== undefined ? { errorCode: cleanMeta.errorCode } : {}),
		...(cleanMeta.operation !== undefined ? { operation: cleanMeta.operation } : {}),
		...(cleanMeta.sessionId !== undefined ? { sessionId: cleanMeta.sessionId } : {})
	};
}

export interface ConnectDiagnosticEventEntry {
	timestamp: string;
	event: string;
	pointerType: DiagnosticPointerType | null;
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
	mutationOutcome?: AtomicMutationStatus;
	mutationReason?: AtomicMutationOutcome["reason"];
	authoritativeSource?: AuthoritativeDocSource;
	authoritativeAvailable?: boolean;
	exceptionOccurred?: boolean;
	errorCode?: DiagnosticErrorCode;
	operation?: DiagnosticOperationKind;
	sessionId?: number;
}

export type MobileDockFallbackSource =
	| "keyboard_viewport"
	| "measured_chrome"
	| "host_above_chrome"
	| "css_fallback";

export interface MobileLayoutRectSnapshot {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

export interface MobileDetectedObstructionSnapshot {
	source: "selector" | "elementsFromPoint";
	className: string;
	top: number;
	bottom: number;
	height: number;
}

export interface MobileLayoutDiagnosticSnapshot {
	hostClass: string;
	hostRect: MobileLayoutRectSnapshot | null;
	containingBlockClass: string | null;
	containingBlockRect: MobileLayoutRectSnapshot | null;
	visualViewport: {
		width: number;
		height: number;
		offsetTop: number;
		offsetLeft: number;
	} | null;
	windowInnerHeight: number | null;
	detectedObstructions: MobileDetectedObstructionSnapshot[];
	cssInsets: {
		safeAreaBottom: string | null;
		mobileNavbarHeight: string | null;
		navbarHeight: string | null;
	};
	fallbackSource: MobileDockFallbackSource | null;
	appliedDockBottom: string | null;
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
		lastPointerType: DiagnosticPointerType | null;
		selectionUpdateCount: number;
		focusCount: number;
		blurCount: number;
		toolbarTapCount: number;
		commandCount: number;
		lastEvent: string | null;
	};
	interactionState: {
		interactionMode: InteractionMode;
		effectiveOwnership: EditorOwnership;
		effectiveEditable: boolean | null;
		beforeEditable: boolean | null;
		afterEditable: boolean | null;
		compartmentPresent: boolean | null;
		guardInstalled: boolean | null;
		releasePending: boolean;
		pendingReleaseCount: number;
		disconnectedUnverifiedCount: number;
		lastTransitionOk: boolean | null;
		lastFailureReason: OwnershipTransitionFailureReason | null;
	};
	mobileLayout: MobileLayoutDiagnosticSnapshot | null;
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
			`validationOk=${String(s3.validationOk)}, reason=${String(s3.validationReason === null ? null : (sanitizeDiagnosticValidationReason(s3.validationReason) ?? "unknown"))}, pillHidden=${String(s3.pillHidden)}, dockHidden=${String(s3.dockHidden)}`,
			`pillRect=${s3.pillRect ? `${Math.round(s3.pillRect.left)},${Math.round(s3.pillRect.top)} ${Math.round(s3.pillRect.width)}x${Math.round(s3.pillRect.height)}` : "null"}, visualViewport=${s3.visualViewport ? `${Math.round(s3.visualViewport.width)}x${Math.round(s3.visualViewport.height)}@${Math.round(s3.visualViewport.offsetTop)}` : "null"}, inViewport=${String(s3.pillInVisualViewport)}`,
			"",
			`${prefix}[Stage 4: Interaction Counters & Session]`,
			`status=${sanitizeDiagnosticSessionStatus(s4.sessionStatus)}, activeDoc=${String(s4.activeSessionDocId)}, lastPointerType=${String(sanitizePointerType(s4.lastPointerType))}, lastEvent=${String(sanitizeDiagnosticOptionalEventName(s4.lastEvent))}`,
			`pointerDown=${s4.pointerDownCount}, pointerUp=${s4.pointerUpCount}, pointerCancel=${s4.pointerCancelCount}, selectionUpdate=${s4.selectionUpdateCount}, focus=${s4.focusCount}, blur=${s4.blurCount}, toolbarTap=${s4.toolbarTapCount}, command=${s4.commandCount}`,
			"",
			`${prefix}[Interaction State]`,
			`mode=${point.interactionState.interactionMode}, ownership=${point.interactionState.effectiveOwnership}, editable=${String(point.interactionState.effectiveEditable)}, beforeEditable=${String(point.interactionState.beforeEditable)}, afterEditable=${String(point.interactionState.afterEditable)}, compartment=${String(point.interactionState.compartmentPresent)}, guard=${String(point.interactionState.guardInstalled)}, releasePending=${point.interactionState.releasePending}, pendingReleaseCount=${point.interactionState.pendingReleaseCount}, disconnectedUnverifiedCount=${point.interactionState.disconnectedUnverifiedCount}, lastTransitionOk=${String(point.interactionState.lastTransitionOk)}, lastFailureReason=${String(point.interactionState.lastFailureReason)}`,
			"",
			`${prefix}[Mobile Layout]`,
			...(point.mobileLayout
				? [
						`host=${point.mobileLayout.hostClass} rect=${point.mobileLayout.hostRect ? `${Math.round(point.mobileLayout.hostRect.left)},${Math.round(point.mobileLayout.hostRect.top)}..${Math.round(point.mobileLayout.hostRect.bottom)} (${Math.round(point.mobileLayout.hostRect.width)}x${Math.round(point.mobileLayout.hostRect.height)})` : "null"}`,
						`containingBlock=${String(point.mobileLayout.containingBlockClass)} rect=${point.mobileLayout.containingBlockRect ? `${Math.round(point.mobileLayout.containingBlockRect.left)},${Math.round(point.mobileLayout.containingBlockRect.top)}..${Math.round(point.mobileLayout.containingBlockRect.bottom)} (${Math.round(point.mobileLayout.containingBlockRect.width)}x${Math.round(point.mobileLayout.containingBlockRect.height)})` : "null"}`,
						`windowInnerH=${String(point.mobileLayout.windowInnerHeight)} fallback=${String(point.mobileLayout.fallbackSource)} appliedBottom=${String(point.mobileLayout.appliedDockBottom)}`,
						`cssInsets safeBottom=${String(point.mobileLayout.cssInsets.safeAreaBottom)} mobileNavbarH=${String(point.mobileLayout.cssInsets.mobileNavbarHeight)} navbarH=${String(point.mobileLayout.cssInsets.navbarHeight)}`,
						`obstructions(${point.mobileLayout.detectedObstructions.length})=${point.mobileLayout.detectedObstructions.length === 0 ? "none" : point.mobileLayout.detectedObstructions.map((o) => `[${o.source}:${o.className}@${o.top}..${o.bottom}]`).join(" ")}`
					]
				: ["desktop / unavailable"])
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
			const cleanEv = sanitizeDiagnosticEventEntry(ev);
			const metaParts: string[] = [];
			if (cleanEv.operation !== undefined) metaParts.push(`op=${cleanEv.operation}`);
			if (cleanEv.sessionId !== undefined) metaParts.push(`session=${cleanEv.sessionId}`);
			if (cleanEv.mutationOutcome !== undefined) metaParts.push(`outcome=${cleanEv.mutationOutcome}`);
			if (cleanEv.mutationReason !== undefined) metaParts.push(`mutReason=${cleanEv.mutationReason}`);
			if (cleanEv.authoritativeAvailable !== undefined) {
				metaParts.push(
					`authAvail=${String(cleanEv.authoritativeAvailable)}(${String(cleanEv.authoritativeSource ?? "none")})`
				);
			}
			if (cleanEv.exceptionOccurred !== undefined) {
				metaParts.push(`exc=${String(cleanEv.exceptionOccurred)}`);
			}
			if (cleanEv.errorCode !== undefined) metaParts.push(`errCode=${cleanEv.errorCode}`);
			const metaSuffix = metaParts.length > 0 ? ` ${metaParts.join(" ")}` : "";
			lines.push(
				`${cleanEv.timestamp} ${cleanEv.event} ptr=${String(cleanEv.pointerType)} domLen=${cleanEv.domTextLength} cm=${String(cleanEv.cmFrom)}:${String(cleanEv.cmTo)}(${String(cleanEv.cmTextLength)}) focus=${cleanEv.hasFocus} drag=${cleanEv.isDragging} elig=${cleanEv.idleEligible} pillHidden=${String(cleanEv.pillHidden)} dockHidden=${String(cleanEv.dockHidden)} inVP=${String(cleanEv.pillInVisualViewport)} reason=${String(cleanEv.validationReason)} status=${cleanEv.sessionStatus}${metaSuffix}`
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
	windowInnerHeight?: number;
	/** Viewport-coordinate top edges of visible, horizontally overlapping bottom chrome. */
	obstructionTops?: readonly number[];
	baseGap?: number;
	closedBaseGap?: number;
}): {
	bottomPx: number | null;
	cssBottom: string;
	keyboardOccluded: boolean;
	fallbackSource: MobileDockFallbackSource;
} {
	const visibleBottom = params.visualViewportOffsetTop + params.visualViewportHeight;
	const occludedBottom = Math.max(0, params.hostBottom - visibleBottom);
	const keyboardOccluded =
		occludedBottom > 20 ||
		(typeof params.windowInnerHeight === "number" && params.windowInnerHeight - visibleBottom > 120);
	const validObstructions = (params.obstructionTops ?? []).filter(
		(top) => Number.isFinite(top) && top > params.hostTop && top < params.hostBottom
	);

	// Use one coordinate-space boundary, never add keyboard, toolbar and safe-area
	// heights together. A measured navbar already includes its safe area.
	if (keyboardOccluded) {
		const keyboardGap = params.baseGap ?? 8;
		let usableBottom = Math.min(params.hostBottom, visibleBottom);
		for (const top of validObstructions) {
			usableBottom = Math.min(usableBottom, top);
		}
		const bottomPx = Math.ceil(Math.max(keyboardGap, params.hostBottom - usableBottom + keyboardGap));
		return {
			bottomPx,
			cssBottom: `${bottomPx}px`,
			keyboardOccluded: true,
			fallbackSource: "keyboard_viewport"
		};
	}

	const closedGap = params.closedBaseGap ?? 10;
	if (validObstructions.length > 0) {
		let usableBottom = Math.min(params.hostBottom, visibleBottom);
		for (const top of validObstructions) {
			usableBottom = Math.min(usableBottom, top);
		}
		const bottomPx = Math.ceil(Math.max(closedGap, params.hostBottom - usableBottom + closedGap));
		return {
			bottomPx,
			cssBottom: `${bottomPx}px`,
			keyboardOccluded: false,
			fallbackSource: "measured_chrome"
		};
	}

	if (visibleBottom - params.hostBottom >= 24) {
		return {
			bottomPx: closedGap,
			cssBottom: `${closedGap}px`,
			keyboardOccluded: false,
			fallbackSource: "host_above_chrome"
		};
	}

	return {
		bottomPx: null,
		cssBottom:
			"calc(10px + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + var(--mobile-navbar-height, var(--navbar-height, 56px)))",
		keyboardOccluded: false,
		fallbackSource: "css_fallback"
	};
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
		originMode?: InteractionMode;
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
			originMode: params.originMode ?? "normal",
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
		const snapshot = analyzeDocumentSnapshot(docText);

		const sourceCheck = validateConnectRange(
			docText,
			{ from: this.state.sourceFrom, to: this.state.sourceTo },
			{
				isBox: nextIsBox,
				extraExcluded: isRangeExcluded?.(this.state.sourceFrom, this.state.sourceTo),
				tokens: snapshot.tokens,
				excludedRanges: snapshot.excludedRanges,
				snapshot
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
		if (this.state.status === "reconnecting") {
			const remapSingleSnapshot = (snap: TokenAnchorSnapshot): TokenAnchorSnapshot | null => {
				let touched = false;
				changeDesc.iterChangedRanges((fromA, toA) => {
					if (fromA < snap.to && toA > snap.from) {
						touched = true;
					}
				});
				if (touched) return null;
				const nextFrom = changeDesc.mapPos(snap.from, 1);
				const nextTo = changeDesc.mapPos(snap.to, -1);
				if (
					nextFrom < 0 ||
					nextTo > nextDocText.length ||
					nextFrom >= nextTo ||
					nextDocText.slice(nextFrom, nextTo) !== snap.raw ||
					isRangeInUnsafeMarkdown(nextDocText, nextFrom, nextTo) ||
					isRangeExcluded?.(nextFrom, nextTo)
				) {
					return null;
				}
				return { from: nextFrom, to: nextTo, raw: snap.raw };
			};

			const remapSnapshots = (
				snaps: TokenAnchorSnapshot[]
			): TokenAnchorSnapshot[] | null => {
				const remapped: TokenAnchorSnapshot[] = [];
				for (const snap of snaps) {
					const nextSnap = remapSingleSnapshot(snap);
					if (!nextSnap) return null;
					remapped.push(nextSnap);
				}
				return remapped;
			};

			const mappedRelocated = remapSnapshots(this.state.relocatedTokens);
			const mappedStationary = remapSnapshots(this.state.stationaryTokens);
			if (!mappedRelocated || !mappedStationary) {
				this.cancel("source-modified");
				return {
					ok: false,
					cancelled: true,
					reason: "source-modified",
					message: "Reconnect cancelled because an endpoint of this arrow was modified."
				};
			}

			let mappedBranchRef: SnapshotBranchRef | null = null;
			if (this.state.branchRef) {
				const bRef = this.state.branchRef;
				const startOpen = remapSingleSnapshot(bRef.startOpen);
				const endOpen = remapSingleSnapshot(bRef.endOpen);
				const startClose = bRef.startClose ? remapSingleSnapshot(bRef.startClose) : null;
				const endClose = bRef.endClose ? remapSingleSnapshot(bRef.endClose) : null;
				if (
					!startOpen ||
					!endOpen ||
					(bRef.startClose !== null && !startClose) ||
					(bRef.endClose !== null && !endClose)
				) {
					this.cancel("source-modified");
					return {
						ok: false,
						cancelled: true,
						reason: "source-modified",
						message: "Reconnect cancelled because the selected branch was modified."
					};
				}
				mappedBranchRef = {
					...bRef,
					docRevision: this.state.docRevision + 1,
					startOpen,
					startClose,
					endOpen,
					endClose
				};
				const branchValidation = validateBranchRefAgainstDoc(nextDocText, mappedBranchRef);
				if (!branchValidation.valid) {
					this.cancel("source-invalidated");
					return {
						ok: false,
						cancelled: true,
						reason: "source-invalidated",
						message: "Reconnect cancelled because the selected branch is no longer structurally valid."
					};
				}
			}

			this.state.docRevision += 1;
			this.state.branchRef = mappedBranchRef;
			this.state.relocatedTokens = mappedRelocated;
			this.state.stationaryTokens = mappedStationary;
			this.state.relocatedOpen =
				this.state.relocatedOpen && mappedRelocated[0] ? mappedRelocated[0] : null;
			this.state.relocatedClose =
				this.state.relocatedClose && mappedRelocated[1] ? mappedRelocated[1] : null;
			this.state.targetFrom = null;
			this.state.targetTo = null;
			this.state.targetPreview = null;
			this.state.targetValid = false;
			this.state.targetReason = "empty-destination";
			this.state.targetMessage =
				this.state.role === "source"
					? "Select new source text, then choose Confirm Reconnect."
					: "Select new destination text, then choose Confirm Reconnect.";
			return { ok: true, changed: true, session: this.state };
		}

		if (this.state.status === "selected") {
			// Guardrail #2 + M09/M10 Selected Intent Identity:
			// Remap captured source/target token anchors through ChangeDesc; invalidate cleanly on any token modification or target/branch mismatch.
			const remapSelectedAnchor = (snap: TokenAnchorSnapshot): TokenAnchorSnapshot | null => {
				let touched = false;
				changeDesc.iterChangedRanges((fromA, toA) => {
					if (fromA < snap.to && toA > snap.from) {
						touched = true;
					}
				});
				if (touched) return null;
				const nextFrom = changeDesc.mapPos(snap.from, 1);
				const nextTo = changeDesc.mapPos(snap.to, -1);
				if (
					nextFrom < 0 ||
					nextTo > nextDocText.length ||
					nextFrom >= nextTo ||
					nextDocText.slice(nextFrom, nextTo) !== snap.raw
				) {
					return null;
				}
				return { from: nextFrom, to: nextTo, raw: snap.raw };
			};

			const resolved = resolveGroupBranchRefs(
				nextDocText,
				this.state.arrowId,
				this.state.documentId,
				0
			);
			if (!resolved.group || !resolved.group.start || resolved.group.ends.length === 0) {
				this.state = { status: "idle" };
				return { ok: true, changed: true, session: this.state };
			}

			const mappedSource = remapSelectedAnchor(this.state.sourceToken);
			const mappedSourceClose = this.state.sourceCloseToken
				? remapSelectedAnchor(this.state.sourceCloseToken)
				: null;
			const sourceMatches =
				mappedSource !== null &&
				resolved.group.start.from === mappedSource.from &&
				resolved.group.start.to === mappedSource.to &&
				resolved.group.start.raw === mappedSource.raw &&
				(this.state.sourceCloseToken === null
					? resolved.group.startClose === null
					: mappedSourceClose !== null &&
						resolved.group.startClose !== null &&
						resolved.group.startClose.from === mappedSourceClose.from &&
						resolved.group.startClose.to === mappedSourceClose.to &&
						resolved.group.startClose.raw === mappedSourceClose.raw);

			if (!sourceMatches) {
				this.state = { status: "idle" };
				return { ok: true, changed: true, session: this.state };
			}

			let nextBranchOrdinal: number | null = null;
			let nextBranchRef: SnapshotBranchRef | null = null;
			if (this.state.branchRef !== null || this.state.branchOrdinal !== null) {
				const prevBranchRef = this.state.branchRef;
				if (!prevBranchRef) {
					this.state = { status: "idle" };
					return { ok: true, changed: true, session: this.state };
				}
				const mappedEndOpen = remapSelectedAnchor(prevBranchRef.endOpen);
				const mappedEndClose = prevBranchRef.endClose
					? remapSelectedAnchor(prevBranchRef.endClose)
					: null;
				const matchedBranch =
					mappedEndOpen !== null &&
					(prevBranchRef.endClose === null || mappedEndClose !== null)
						? resolved.branches.find(
								(b) =>
									b.endOpen.from === mappedEndOpen.from &&
									b.endOpen.to === mappedEndOpen.to &&
									b.endOpen.raw === mappedEndOpen.raw &&
									(prevBranchRef.endClose === null
										? b.endClose === null
										: mappedEndClose !== null &&
											b.endClose !== null &&
											b.endClose.from === mappedEndClose.from &&
											b.endClose.to === mappedEndClose.to &&
											b.endClose.raw === mappedEndClose.raw)
							)
						: undefined;
				if (!matchedBranch || !resolved.valid) {
					this.state = { status: "idle" };
					return { ok: true, changed: true, session: this.state };
				}
				nextBranchOrdinal = matchedBranch.branchOrdinal;
				nextBranchRef = matchedBranch;
			} else {
				if (resolved.group.ends.length !== this.state.targetTokens.length) {
					this.state = { status: "idle" };
					return { ok: true, changed: true, session: this.state };
				}
				for (let ti = 0; ti < this.state.targetTokens.length; ti++) {
					const capturedTarget = this.state.targetTokens[ti];
					const liveTarget = resolved.group.ends[ti];
					const mappedOpen = remapSelectedAnchor(capturedTarget.open);
					const mappedClose = capturedTarget.close
						? remapSelectedAnchor(capturedTarget.close)
						: null;
					const openMatches =
						mappedOpen !== null &&
						liveTarget.open.from === mappedOpen.from &&
						liveTarget.open.to === mappedOpen.to &&
						liveTarget.open.raw === mappedOpen.raw;
					const closeMatches =
						capturedTarget.close === null
							? liveTarget.close === null
							: mappedClose !== null &&
								liveTarget.close !== null &&
								liveTarget.close.from === mappedClose.from &&
								liveTarget.close.to === mappedClose.to &&
								liveTarget.close.raw === mappedClose.raw;
					if (!openMatches || !closeMatches) {
						this.state = { status: "idle" };
						return { ok: true, changed: true, session: this.state };
					}
				}
			}

			this.state = {
				status: "selected",
				documentId: this.state.documentId,
				arrowId: this.state.arrowId,
				branchOrdinal: nextBranchOrdinal,
				branchRef: nextBranchRef,
				groupEndCount: resolved.group.ends.length,
				sourceOffset: resolved.group.start.from,
				sourceToken: toTokenAnchorSnapshot(resolved.group.start),
				sourceCloseToken: resolved.group.startClose
					? toTokenAnchorSnapshot(resolved.group.startClose)
					: null,
				targetOffsets: resolved.group.ends.map((e) => e.open.from),
				targetTokens: resolved.group.ends.map((e) => ({
					open: toTokenAnchorSnapshot(e.open),
					close: e.close ? toTokenAnchorSnapshot(e.close) : null
				})),
				jumpCursor: 0,
				isReadingView: this.state.isReadingView
			};
			return { ok: true, changed: true, session: this.state };
		}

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

		const preSnapshot = analyzeDocumentSnapshot(params.docText);
		const sourceExcluded =
			Boolean(params.sourceExcluded) ||
			isRangeInUnsafeMarkdown(params.docText, sourceFrom, sourceTo, preSnapshot);
		const targetExcluded =
			Boolean(params.targetExcluded) ||
			isRangeInUnsafeMarkdown(params.docText, targetFrom, targetTo, preSnapshot);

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

	selectConnection(params: {
		documentId: string | null;
		docText: string;
		arrowId: string;
		branchOrdinal: number | null;
		isReadingView: boolean;
		docRevision?: number;
	}): { ok: true; session: SelectedConnectionSession } | { ok: false; message: string } {
		if (!params.documentId) {
			return { ok: false, message: "No active document." };
		}
		const resolved = resolveGroupBranchRefs(
			params.docText,
			params.arrowId,
			params.documentId,
			params.docRevision ?? 0
		);
		if (!resolved.group || !resolved.group.start) {
			return {
				ok: false,
				message: `Connection "${params.arrowId}" has no resolved source in this note.`
			};
		}

		const endCount = resolved.group.ends.length;
		const validOrdinal =
			params.branchOrdinal !== null &&
			params.branchOrdinal >= 0 &&
			params.branchOrdinal < resolved.branches.length
				? params.branchOrdinal
				: endCount === 1 && resolved.branches.length === 1
					? 0
					: null;

		const branchRef =
			validOrdinal !== null && resolved.valid ? resolved.branches[validOrdinal] : null;

		const session: SelectedConnectionSession = {
			status: "selected",
			documentId: params.documentId,
			arrowId: params.arrowId,
			branchOrdinal: validOrdinal,
			branchRef,
			groupEndCount: endCount,
			sourceOffset: resolved.group.start.from,
			sourceToken: toTokenAnchorSnapshot(resolved.group.start),
			sourceCloseToken: resolved.group.startClose
				? toTokenAnchorSnapshot(resolved.group.startClose)
				: null,
			targetOffsets: resolved.group.ends.map((e) => e.open.from),
			targetTokens: resolved.group.ends.map((e) => ({
				open: toTokenAnchorSnapshot(e.open),
				close: e.close ? toTokenAnchorSnapshot(e.close) : null
			})),
			jumpCursor: validOrdinal !== null ? validOrdinal + 1 : 1,
			isReadingView: params.isReadingView
		};
		this.state = session;
		return { ok: true, session };
	}

	nextJumpOffset(): number | null {
		if (this.state.status !== "selected") return null;
		const stops = [this.state.sourceOffset, ...this.state.targetOffsets];
		if (stops.length === 0) return null;
		const idx = this.state.jumpCursor % stops.length;
		this.state.jumpCursor = (idx + 1) % stops.length;
		return stops[idx];
	}

	startReconnect(params: {
		documentId: string | null;
		docText: string;
		arrowId: string;
		role: "source" | "target";
		branchOrdinal?: number | null;
		mode?: ReconnectMode;
		unclosedToken?: TokenAnchorSnapshot | null;
		isLivePreview: boolean;
		docRevision?: number;
		originMode?: InteractionMode;
	}):
		| { ok: true; session: ActiveReconnectSession }
		| { ok: false; reason: string; message: string } {
		if (!params.isLivePreview) {
			return {
				ok: false,
				reason: "not-live-preview",
				message: "Switch to Live Preview mode to reconnect endpoints."
			};
		}
		if (!params.documentId) {
			return {
				ok: false,
				reason: "no-document",
				message: "Open a note in Live Preview before reconnecting."
			};
		}

		const mode: ReconnectMode = params.mode ?? "reconnect-endpoint";
		const originMode: InteractionMode = params.originMode ?? "normal";
		const snapshot = analyzeDocumentSnapshot(params.docText);
		const { tokens, blockInfo, diagnosticsReport: report } = snapshot;
		const group = report.groups.find((g) => g.arrowId === params.arrowId);

		if (mode === "reselect-unclosed-box") {
			const snap = params.unclosedToken;
			if (!snap || params.docText.slice(snap.from, snap.to) !== snap.raw) {
				return {
					ok: false,
					reason: "stale-diagnostic",
					message: "Unclosed box tag changed; refresh diagnostics."
				};
			}
			const session: ActiveReconnectSession = {
				status: "reconnecting",
				sessionId: this.nextSessionId++,
				originMode,
				mode,
				role: params.role,
				documentId: params.documentId,
				docRevision: params.docRevision ?? 0,
				arrowId: params.arrowId,
				branchOrdinal: null,
				branchRef: null,
				isBox: true,
				groupEndCount: group?.ends.length ?? 0,
				relocatedOpen: snap,
				relocatedClose: null,
				relocatedTokens: [snap],
				stationaryTokens: [],
				sourcePreview: snap.raw,
				targetFrom: null,
				targetTo: null,
				targetPreview: null,
				targetValid: false,
				targetReason: "empty-destination",
				targetMessage: `Select text to re-wrap with ${snap.raw}...{/${params.arrowId}}.`
			};
			this.state = session;
			return { ok: true, session };
		}

		if (mode === "attach-missing") {
			if (params.role === "target") {
				if (!group || !group.start) {
					return {
						ok: false,
						reason: "invalid-anchor-snapshot",
						message: `Cannot find source for "${params.arrowId}".`
					};
				}
				const isBox = Boolean(group.start.data.isBox);
				const stationary = [toTokenAnchorSnapshot(group.start)];
				if (group.startClose) stationary.push(toTokenAnchorSnapshot(group.startClose));
				const session: ActiveReconnectSession = {
					status: "reconnecting",
					sessionId: this.nextSessionId++,
					originMode,
					mode,
					role: "target",
					documentId: params.documentId,
					docRevision: params.docRevision ?? 0,
					arrowId: params.arrowId,
					branchOrdinal: null,
					branchRef: null,
					isBox,
					groupEndCount: 0,
					relocatedOpen: null,
					relocatedClose: null,
					relocatedTokens: [],
					stationaryTokens: stationary,
					sourcePreview: group.start.raw,
					targetFrom: null,
					targetTo: null,
					targetPreview: null,
					targetValid: false,
					targetReason: "empty-destination",
					targetMessage: `Select destination text to attach to "${params.arrowId}".`
				};
				this.state = session;
				return { ok: true, session };
			} else {
				if (!group || group.start !== null || group.ends.length === 0) {
					return {
						ok: false,
						reason: "invalid-anchor-snapshot",
						message: `No orphan destinations found for "${params.arrowId}".`
					};
				}
				const isBox = Boolean(group.ends[0]?.open.data.isBox);
				const stationary: TokenAnchorSnapshot[] = [];
				for (const e of group.ends) {
					stationary.push(toTokenAnchorSnapshot(e.open));
					if (e.close) stationary.push(toTokenAnchorSnapshot(e.close));
				}
				const session: ActiveReconnectSession = {
					status: "reconnecting",
					sessionId: this.nextSessionId++,
					originMode,
					mode,
					role: "source",
					documentId: params.documentId,
					docRevision: params.docRevision ?? 0,
					arrowId: params.arrowId,
					branchOrdinal: null,
					branchRef: null,
					isBox,
					groupEndCount: group.ends.length,
					relocatedOpen: null,
					relocatedClose: null,
					relocatedTokens: [],
					stationaryTokens: stationary,
					sourcePreview: `${params.arrowId} (${group.ends.length} destination${group.ends.length === 1 ? "" : "s"})`,
					targetFrom: null,
					targetTo: null,
					targetPreview: null,
					targetValid: false,
					targetReason: "empty-destination",
					targetMessage:
						group.ends.length > 1
							? `Select new shared source for all ${group.ends.length} destinations of "${params.arrowId}".`
							: `Select new source text for "${params.arrowId}".`
				};
				this.state = session;
				return { ok: true, session };
			}
		}

		// Standard reconnect-endpoint: enforce Guardrail #2 (never trust stale ordinal blindly)
		if (!group || !group.start || group.duplicateStarts.length > 0 || group.ends.length === 0) {
			return {
				ok: false,
				reason: "invalid-anchor-snapshot",
				message: `Connection "${params.arrowId}" cannot be reconnected until structural errors are fixed.`
			};
		}

		const resolved = resolveGroupBranchRefs(
			params.docText,
			params.arrowId,
			params.documentId,
			params.docRevision ?? 0,
			{ tokens, blockInfo, snapshot }
		);
		if (!resolved.valid) {
			return {
				ok: false,
				reason: "unclosed-box",
				message: `Connection "${params.arrowId}" has unclosed box tags; repair them first.`
			};
		}

		if (params.role === "source") {
			const startOpen = toTokenAnchorSnapshot(group.start);
			const startClose = group.startClose ? toTokenAnchorSnapshot(group.startClose) : null;
			const isBox = Boolean(group.start.data.isBox);
			const relocatedTokens = startClose ? [startOpen, startClose] : [startOpen];
			const stationaryTokens: TokenAnchorSnapshot[] = [];
			for (const e of group.ends) {
				stationaryTokens.push(toTokenAnchorSnapshot(e.open));
				if (e.close) stationaryTokens.push(toTokenAnchorSnapshot(e.close));
			}
			const preview =
				isBox && startClose
					? summarizeSelectionPreview(params.docText.slice(startOpen.to, startClose.from))
					: params.arrowId;
			const session: ActiveReconnectSession = {
				status: "reconnecting",
				sessionId: this.nextSessionId++,
				originMode,
				mode,
				role: "source",
				documentId: params.documentId,
				docRevision: params.docRevision ?? 0,
				arrowId: params.arrowId,
				branchOrdinal: null,
				branchRef: null,
				isBox,
				groupEndCount: group.ends.length,
				relocatedOpen: startOpen,
				relocatedClose: startClose,
				relocatedTokens,
				stationaryTokens,
				sourcePreview: preview,
				targetFrom: null,
				targetTo: null,
				targetPreview: null,
				targetValid: false,
				targetReason: "empty-destination",
				targetMessage:
					group.ends.length > 1
						? `Moving shared source for all ${group.ends.length} targets — select new source.`
						: `Select new source text, then choose Confirm Reconnect.`
			};
			this.state = session;
			return { ok: true, session };
		}

		const requestedOrdinal =
			params.branchOrdinal !== undefined && params.branchOrdinal !== null
				? params.branchOrdinal
				: group.ends.length === 1
					? 0
					: null;
		if (
			requestedOrdinal === null ||
			requestedOrdinal < 0 ||
			requestedOrdinal >= resolved.branches.length
		) {
			return {
				ok: false,
				reason: "stale-branch-ordinal",
				message: "Choose a specific target branch before reconnecting."
			};
		}

		const branchRef = resolved.branches[requestedOrdinal];
		const liveCheck = validateBranchRefAgainstDoc(params.docText, branchRef, { tokens, blockInfo, snapshot });
		if (!liveCheck.valid) {
			return {
				ok: false,
				reason: liveCheck.reason ?? "invalid-anchor-snapshot",
				message: "Selected target snapshot is stale; re-select the connection."
			};
		}

		const entry = group.ends[requestedOrdinal];
		const isBox = Boolean(entry.open.data.isBox);
		const endOpen = toTokenAnchorSnapshot(entry.open);
		const endClose = entry.close ? toTokenAnchorSnapshot(entry.close) : null;
		const relocatedTokens = endClose ? [endOpen, endClose] : [endOpen];
		const stationaryTokens: TokenAnchorSnapshot[] = [toTokenAnchorSnapshot(group.start)];
		if (group.startClose) stationaryTokens.push(toTokenAnchorSnapshot(group.startClose));
		for (let i = 0; i < group.ends.length; i++) {
			if (i === requestedOrdinal) continue;
			stationaryTokens.push(toTokenAnchorSnapshot(group.ends[i].open));
			const c = group.ends[i].close;
			if (c) stationaryTokens.push(toTokenAnchorSnapshot(c));
		}

		const preview =
			isBox && endClose
				? summarizeSelectionPreview(params.docText.slice(endOpen.to, endClose.from))
				: `${params.arrowId} · Target ${requestedOrdinal + 1}`;

		const session: ActiveReconnectSession = {
			status: "reconnecting",
			sessionId: this.nextSessionId++,
			originMode,
			mode,
			role: "target",
			documentId: params.documentId,
			docRevision: params.docRevision ?? 0,
			arrowId: params.arrowId,
			branchOrdinal: requestedOrdinal,
			branchRef,
			isBox,
			groupEndCount: group.ends.length,
			relocatedOpen: endOpen,
			relocatedClose: endClose,
			relocatedTokens,
			stationaryTokens,
			sourcePreview: preview,
			targetFrom: null,
			targetTo: null,
			targetPreview: null,
			targetValid: false,
			targetReason: "empty-destination",
			targetMessage: "Select new destination text, then choose Confirm Reconnect."
		};
		this.state = session;
		return { ok: true, session };
	}

	updateReconnectTargetSelection(params: {
		documentId: string | null;
		docText: string;
		from: number;
		to: number;
		isLivePreview: boolean;
		targetExcluded?: boolean;
	}): TargetUpdateResult {
		if (this.state.status !== "reconnecting") {
			return { ok: true, session: this.state };
		}
		if (!params.isLivePreview) {
			this.cancel("left-live-preview");
			return {
				ok: false,
				cancelled: true,
				reason: "left-live-preview",
				message: "Reconnect cancelled after leaving Live Preview."
			};
		}
		if (params.documentId !== this.state.documentId) {
			this.cancel("document-switch");
			return {
				ok: false,
				cancelled: true,
				reason: "document-switch",
				message: "Reconnect cancelled after switching notes."
			};
		}

		if (params.from === params.to) {
			this.state.targetFrom = null;
			this.state.targetTo = null;
			this.state.targetPreview = null;
			this.state.targetValid = false;
			this.state.targetReason = "empty-destination";
			this.state.targetMessage =
				this.state.role === "source"
					? "Select new source text, then choose Confirm Reconnect."
					: "Select new destination text, then choose Confirm Reconnect.";
			return { ok: true, session: this.state };
		}

		const check = validateReconnectRange(
			params.docText,
			params.from,
			params.to,
			this.state.relocatedTokens,
			this.state.stationaryTokens,
			this.state.isBox,
			{ extraExcluded: params.targetExcluded }
		);
		if (!check.ok || check.from === undefined || check.to === undefined) {
			this.state.targetFrom = params.from;
			this.state.targetTo = params.to;
			this.state.targetPreview = summarizeSelectionPreview(params.docText.slice(params.from, params.to));
			this.state.targetValid = false;
			this.state.targetReason = check.reason ?? "invalid-range";
			this.state.targetMessage = check.message ?? "Invalid destination selection.";
			return { ok: true, session: this.state };
		}

		this.state.targetFrom = params.from;
		this.state.targetTo = params.to;
		this.state.targetPreview = summarizeSelectionPreview(params.docText.slice(check.from, check.to));
		this.state.targetValid = true;
		this.state.targetReason = null;
		this.state.targetMessage = `Ready → "${this.state.targetPreview}"`;
		return { ok: true, session: this.state };
	}

	prepareReconnectCommit(params: {
		documentId: string | null;
		docText: string;
		isLivePreview: boolean;
		targetFrom?: number;
		targetTo?: number;
		expectedRevision?: number;
		targetExcluded?: boolean;
		styleFallback?: ConnectArrowStyleOptions;
	}):
		| {
				ok: true;
				changes: TextChangeSpec[];
				relocatedExpectedOffset?: number;
				arrowId: string;
				role: "source" | "target";
				mode: ReconnectMode;
		  }
		| { ok: false; cancelled: boolean; reason: string; message: string } {
		if (this.state.status !== "reconnecting") {
			return {
				ok: false,
				cancelled: false,
				reason: "not-active",
				message: "Reconnect Mode is not active."
			};
		}
		if (!params.isLivePreview) {
			this.cancel("left-live-preview");
			return {
				ok: false,
				cancelled: true,
				reason: "left-live-preview",
				message: "Reconnect cancelled because the editor is not in Live Preview."
			};
		}
		if (params.documentId !== this.state.documentId) {
			this.cancel("document-switch");
			return {
				ok: false,
				cancelled: true,
				reason: "document-switch",
				message: "Reconnect cancelled because the active note changed."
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
				message: "Document changed before Reconnect completed; re-select destination."
			};
		}

		const targetFrom = params.targetFrom ?? this.state.targetFrom;
		const targetTo = params.targetTo ?? this.state.targetTo;
		if (targetFrom === null || targetTo === null || targetFrom === targetTo) {
			return {
				ok: false,
				cancelled: false,
				reason: "empty-destination",
				message: "Select non-empty text before confirming reconnect."
			};
		}

		if (this.state.mode === "attach-missing") {
			if (this.state.role === "target") {
				const built = buildGuidedRepairChanges(params.docText, {
					kind: "attach-missing-target",
					arrowId: this.state.arrowId,
					targetFrom,
					targetTo,
					extraExcluded: params.targetExcluded
				});
				if (!built.ok || !built.changes) {
					return {
						ok: false,
						cancelled: false,
						reason: built.reason ?? "invalid-range",
						message: built.message ?? "Cannot attach missing target."
					};
				}
				return {
					ok: true,
					changes: built.changes,
					arrowId: this.state.arrowId,
					role: "target",
					mode: "attach-missing"
				};
			} else {
				const built = buildGuidedRepairChanges(params.docText, {
					kind: "attach-missing-source",
					arrowId: this.state.arrowId,
					targetFrom,
					targetTo,
					style: params.styleFallback ?? {
						arrowType: this.state.isBox ? "margin,box" : "margin",
						color: "#1e90ff"
					},
					extraExcluded: params.targetExcluded
				});
				if (!built.ok || !built.changes) {
					return {
						ok: false,
						cancelled: false,
						reason: built.reason ?? "invalid-range",
						message: built.message ?? "Cannot attach missing source."
					};
				}
				return {
					ok: true,
					changes: built.changes,
					arrowId: this.state.arrowId,
					role: "source",
					mode: "attach-missing"
				};
			}
		}

		if (this.state.mode === "reselect-unclosed-box") {
			if (!this.state.relocatedOpen) {
				return {
					ok: false,
					cancelled: false,
					reason: "stale-diagnostic",
					message: "Broken box token snapshot missing."
				};
			}
			const built = buildGuidedRepairChanges(params.docText, {
				kind: "reselect-unclosed-box",
				arrowId: this.state.arrowId,
				token: this.state.relocatedOpen,
				targetFrom,
				targetTo,
				extraExcluded: params.targetExcluded
			});
			if (!built.ok || !built.changes) {
				return {
					ok: false,
					cancelled: false,
					reason: built.reason ?? "invalid-range",
					message: built.message ?? "Cannot re-wrap box text."
				};
			}
			return {
				ok: true,
				changes: built.changes,
				arrowId: this.state.arrowId,
				role: this.state.role,
				mode: "reselect-unclosed-box"
			};
		}

		// Standard reconnect-endpoint
		if (this.state.role === "target" && this.state.branchRef) {
			const check = validateBranchRefAgainstDoc(params.docText, this.state.branchRef);
			if (!check.valid) {
				this.cancel("source-stale");
				return {
					ok: false,
					cancelled: true,
					reason: check.reason ?? "invalid-anchor-snapshot",
					message: "Reconnect cancelled because the selected branch changed."
				};
			}
		}

		if (!this.state.relocatedOpen) {
			return {
				ok: false,
				cancelled: false,
				reason: "invalid-anchor-snapshot",
				message: "Relocated anchor snapshot is missing."
			};
		}

		const built = buildReconnectArrowChanges(params.docText, {
			arrowId: this.state.arrowId,
			role: this.state.role,
			relocatedOpen: this.state.relocatedOpen,
			relocatedClose: this.state.relocatedClose,
			newFrom: targetFrom,
			newTo: targetTo,
			extraExcluded: params.targetExcluded
		});

		if (!built.ok || !built.changes) {
			return {
				ok: false,
				cancelled: false,
				reason: built.reason ?? "post-validation-failed",
				message: built.message ?? "Cannot reconnect to this destination."
			};
		}

		return {
			ok: true,
			changes: built.changes,
			relocatedExpectedOffset: built.relocatedExpectedOffset,
			arrowId: this.state.arrowId,
			role: this.state.role,
			mode: "reconnect-endpoint"
		};
	}

	cancel(_reason: ConnectCancelReason = "user-cancel"): boolean {
		if (this.state.status === "idle") {
			return false;
		}
		this.state = { status: "idle" };
		return true;
	}
}

export function executeReconnectCommit(
	machine: ConnectionStateMachine,
	editor: Editor,
	params: {
		documentId: string | null;
		docText: string;
		isLivePreview: boolean;
		targetFrom?: number;
		targetTo?: number;
		expectedRevision?: number;
		targetExcluded?: boolean;
		styleFallback?: ConnectArrowStyleOptions;
		identity?: AtomicMutationIdentityCheck;
	}
):
	| {
			ok: true;
			arrowId: string;
			role: "source" | "target";
			mode: ReconnectMode;
			resolvedBranchOrdinal: number | null;
			mutationOutcome?: AtomicMutationOutcome;
	  }
	| {
			ok: false;
			cancelled: boolean;
			reason: string;
			message: string;
			mutationOutcome?: AtomicMutationOutcome;
	  } {
	const prepared = machine.prepareReconnectCommit(params);
	if (!prepared.ok) {
		return prepared;
	}

	const identityCheck: AtomicMutationIdentityCheck = params.identity ?? {
		expectedDocumentId: params.documentId,
		expectedDocText: params.docText,
		requireNotComposing: true
	};
	const outcome = applyAtomicTextChangesWithOutcome(editor, prepared.changes, identityCheck);
	if (outcome.status === "INDETERMINATE") {
		machine.cancel("mutation-indeterminate");
		return {
			ok: false,
			cancelled: true,
			reason: "mutation-indeterminate",
			message:
				"Reconnect outcome could not be verified; operation stopped without retrying. Please review the note.",
			mutationOutcome: outcome
		};
	}
	if (outcome.status !== "COMMITTED") {
		if (outcome.reason === "ime-composing") {
			return {
				ok: false,
				cancelled: false,
				reason: "ime-composing",
				message: "Finish IME composition before reconnecting endpoint.",
				mutationOutcome: outcome
			};
		}
		if (outcome.reason === "stale-revision" || outcome.reason === "authoritative-identity-changed") {
			machine.cancel("source-modified");
			return {
				ok: false,
				cancelled: true,
				reason: outcome.reason,
				message: "Note changed before reconnect commit; cancelled cleanly.",
				mutationOutcome: outcome
			};
		}
		return {
			ok: false,
			cancelled: false,
			reason: "atomic-unavailable",
			message: "Cannot reconnect endpoint: atomic editor transaction is unavailable.",
			mutationOutcome: outcome
		};
	}

	// Guardrail #1: Re-resolve target branch ordinal after mutation from post-edit offset
	const updatedDocText = editor.getValue();
	let resolvedBranchOrdinal: number | null = null;
	if (
		prepared.mode === "reconnect-endpoint" &&
		prepared.role === "target" &&
		prepared.relocatedExpectedOffset !== undefined
	) {
		const postRefs = resolveGroupBranchRefs(
			updatedDocText,
			prepared.arrowId,
			params.documentId ?? "",
			0
		);
		const matched = postRefs.branches.find(
			(b) => b.endOpen.from === prepared.relocatedExpectedOffset
		);
		resolvedBranchOrdinal = matched ? matched.branchOrdinal : null;
	}

	// CM-R03: All successful operations dismiss dock and return to originating mode in idle state
	// while still computing & returning post-mutation resolvedBranchOrdinal (Guardrail #1).
	machine.completeCommit();

	return {
		ok: true,
		arrowId: prepared.arrowId,
		role: prepared.role,
		mode: prepared.mode,
		resolvedBranchOrdinal,
		mutationOutcome: outcome
	};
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
		identity?: AtomicMutationIdentityCheck;
	}
): ExecuteCommitResult {
	const prepared = machine.prepareCommit(params);
	if (!prepared.ok) {
		return prepared;
	}

	const identityCheck: AtomicMutationIdentityCheck = params.identity ?? {
		expectedDocumentId: params.documentId,
		expectedDocText: params.docText,
		requireNotComposing: true
	};
	const outcome = applyAtomicTextChangesWithOutcome(editor, prepared.changes, identityCheck);
	if (outcome.status === "INDETERMINATE") {
		machine.cancel("mutation-indeterminate");
		return {
			ok: false,
			cancelled: true,
			reason: "mutation-indeterminate",
			message:
				"Arrow creation outcome could not be verified; operation stopped without retrying. Please review the note.",
			mutationOutcome: outcome
		};
	}
	if (outcome.status !== "COMMITTED") {
		if (outcome.reason === "ime-composing") {
			return {
				ok: false,
				cancelled: false,
				reason: "ime-composing",
				message: "Finish IME composition before connecting arrows.",
				mutationOutcome: outcome
			};
		}
		if (outcome.reason === "stale-revision" || outcome.reason === "authoritative-identity-changed") {
			machine.cancel("source-modified");
			return {
				ok: false,
				cancelled: true,
				reason: outcome.reason,
				message: "Note changed before commit; Connect Mode cancelled cleanly.",
				mutationOutcome: outcome
			};
		}
		return {
			ok: false,
			cancelled: false,
			reason: "atomic-unavailable",
			message: "Cannot create arrow: atomic editor transaction is unavailable.",
			mutationOutcome: outcome
		};
	}

	machine.completeCommit();
	return {
		ok: true,
		arrowId: prepared.arrowId,
		isBox: prepared.isBox,
		mutationOutcome: outcome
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
		identity?: AtomicMutationIdentityCheck;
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
		defaultLabelOrientation: params.defaultLabelOrientation,
		identity: params.identity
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
	onAnnotate?: (view: EditorView, kind: "box" | "brace") => void;
	onStartConnect: (view: EditorView) => void;
	onSelectPreset: (preset: ArrowPreset) => void;
	onUseMarginBox: () => void;
	onCommitConnect: () => void;
	onCancelConnect: () => void;
	onJumpSelected: () => void;
	onMoveSourceSelected: () => void;
	onMoveTargetSelected: () => void;
	onEditSelected: () => void;
	onDeleteSelected: () => void;
	onOpenManagerSelected: () => void;
	onToolbarPointerDown?: () => void;
}

const MOBILE_CHROME_SELECTOR =
	".mobile-toolbar, .mobile-navbar, .mobile-navbar-action, .workspace-tab-header-container-bottom, [class*='mobile-navbar'], [class*='mobile-toolbar'], [class*='tab-bar']";

const MOBILE_EXCLUDED_CLASSES = [
	"more-arrows-connect-pill",
	"more-arrows-connect-dock",
	"more-arrows-svg",
	"menu",
	"modal-container",
	"modal",
	"popover",
	"notice-container",
	"suggestion-container",
	"tooltip"
];

function toMobileLayoutRectSnapshot(rect: {
	left: number;
	top: number;
	right?: number;
	bottom?: number;
	width: number;
	height: number;
} | null | undefined): MobileLayoutRectSnapshot | null {
	if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.top)) {
		return null;
	}
	const width = Number.isFinite(rect.width) ? rect.width : 0;
	const height = Number.isFinite(rect.height) ? rect.height : 0;
	const right = typeof rect.right === "number" && Number.isFinite(rect.right) ? rect.right : rect.left + width;
	const bottom = typeof rect.bottom === "number" && Number.isFinite(rect.bottom) ? rect.bottom : rect.top + height;
	return {
		left: Math.round(rect.left),
		top: Math.round(rect.top),
		right: Math.round(right),
		bottom: Math.round(bottom),
		width: Math.round(width),
		height: Math.round(height)
	};
}

function summarizeDomClassName(el: Element | null | undefined): string {
	if (!el) return "";
	const raw =
		typeof (el as { className?: unknown }).className === "string"
			? ((el as { className: string }).className)
			: "";
	return raw.trim().replace(/\s+/g, " ").slice(0, 80);
}

function readMobileCssInsets(fallbackEl?: Element | null): MobileLayoutDiagnosticSnapshot["cssInsets"] {
	if (
		typeof window === "undefined" ||
		typeof window.getComputedStyle !== "function" ||
		typeof document === "undefined"
	) {
		return { safeAreaBottom: null, mobileNavbarHeight: null, navbarHeight: null };
	}
	const target = (document.documentElement ?? document.body ?? fallbackEl) as Element | undefined;
	if (!target) {
		return { safeAreaBottom: null, mobileNavbarHeight: null, navbarHeight: null };
	}
	try {
		const style = window.getComputedStyle(target);
		const readVar = (name: string): string | null => {
			if (!style || typeof style.getPropertyValue !== "function") return null;
			const val = style.getPropertyValue(name)?.trim() ?? "";
			return val.length > 0 ? val.slice(0, 48) : null;
		};
		return {
			safeAreaBottom: readVar("--safe-area-inset-bottom"),
			mobileNavbarHeight: readVar("--mobile-navbar-height"),
			navbarHeight: readVar("--navbar-height")
		};
	} catch {
		return { safeAreaBottom: null, mobileNavbarHeight: null, navbarHeight: null };
	}
}

function isAncestorOrSameElement(candidate: Element, target: Element | null): boolean {
	let cur: Element | null = target;
	let steps = 0;
	while (cur && steps < 64) {
		if (cur === candidate) return true;
		cur = cur.parentElement;
		steps += 1;
	}
	return false;
}

function elementHasExcludedOverlayClass(el: Element): boolean {
	let cur: Element | null = el;
	let steps = 0;
	while (cur && steps < 64) {
		const rawClass = typeof (cur as { className?: unknown }).className === "string" ? (cur as { className: string }).className : "";
		const tokens = rawClass ? rawClass.split(/\s+/) : [];
		for (const cls of MOBILE_EXCLUDED_CLASSES) {
			if (cur.classList?.contains?.(cls) || tokens.includes(cls)) {
				return true;
			}
		}
		cur = cur.parentElement;
		steps += 1;
	}
	return false;
}

class FloatingConnectToolbar {
	private hostEl: HTMLElement;
	private currentView: EditorView | null;
	private callbacks: ToolbarCallbacks;
	private pillEl: HTMLDivElement;
	private pillBtn: HTMLButtonElement;
	private boxBtn?: HTMLButtonElement;
	private annotationTarget: { doc: EditorView["state"]["doc"]; from: number; to: number } | null = null;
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
	private selectedActionsEl: HTMLDivElement;
	private jumpBtn: HTMLButtonElement;
	private moveSourceBtn: HTMLButtonElement;
	private moveTargetBtn: HTMLButtonElement;
	private editBtn: HTMLButtonElement;
	private deleteBtn: HTMLButtonElement;
	private manageBtn: HTMLButtonElement;
	private closeSelectedBtn: HTMLButtonElement;
	private presetButtons: Map<string, HTMLButtonElement> = new Map();
	private latestPresetsById: Map<string, ArrowPreset> = new Map();
	private lastPresetsSignature = "";
	private attachedVisualViewport: VisualViewport | null = null;
	private chromeResizeObserver: ResizeObserver | null = null;
	private observedChrome = new Set<Element>();
	private isDestroyed = false;
	private settledTimers: Set<number> = new Set();
	private settledRafId: number | null = null;
	private lastMobileLayoutSnapshot: MobileLayoutDiagnosticSnapshot | null = null;
	private preventFocusLoss = (ev: Event) => {
		ev.preventDefault();
		this.callbacks.onToolbarPointerDown?.();
	};
	private handleViewportChange = () => {
		this.scheduleSettledMobileDockUpdate();
	};

	constructor(hostEl: HTMLElement, view: EditorView | null, callbacks: ToolbarCallbacks) {
		this.hostEl = hostEl;
		this.currentView = view;
		this.callbacks = callbacks;

		// Idle tools use the selection shown when the pill opened.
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
			if (this.currentView) {
				this.presetsRowEl.classList.remove("ma-expanded");
				this.callbacks.onStartConnect(this.currentView);
			}
		});
		this.pillEl.appendChild(this.pillBtn);
		for (const kind of ["box", "brace"] as const) {
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "more-arrows-connect-btn more-arrows-box-btn more-arrows-annotation-" + kind;
			if (kind === "box") this.boxBtn = btn;
			btn.textContent = kind === "box" ? "Box" : "Brace";
			btn.setAttribute("aria-label", "Toggle standalone " + kind);
			btn.addEventListener("pointerdown", this.preventFocusLoss);
			btn.addEventListener("mousedown", this.preventFocusLoss);
			btn.addEventListener("click", (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				const v = this.currentView;
				const shown = this.annotationTarget;
				if (!v || !shown || this.pillEl.classList.contains("is-hidden") ||
					v.state.doc !== shown.doc || v.state.selection.main.from !== shown.from ||
					v.state.selection.main.to !== shown.to) return;
				this.callbacks.onAnnotate?.(v, kind);
			});
			this.pillEl.appendChild(btn);
		}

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

		const makeActionButton = (
			text: string,
			cls: string,
			onClick: () => void
		): HTMLButtonElement => {
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = cls;
			btn.textContent = text;
			btn.addEventListener("pointerdown", this.preventFocusLoss);
			btn.addEventListener("mousedown", this.preventFocusLoss);
			btn.addEventListener("click", (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				onClick();
			});
			return btn;
		};

		this.selectedActionsEl = document.createElement("div");
		this.selectedActionsEl.className = "more-arrows-selected-actions is-hidden";

		this.jumpBtn = makeActionButton("Jump ↔", "more-arrows-selected-btn mod-cta", () =>
			this.callbacks.onJumpSelected()
		);
		this.moveSourceBtn = makeActionButton("Move Source", "more-arrows-selected-btn", () =>
			this.callbacks.onMoveSourceSelected()
		);
		this.moveTargetBtn = makeActionButton("Move Target", "more-arrows-selected-btn", () =>
			this.callbacks.onMoveTargetSelected()
		);
		this.editBtn = makeActionButton("Edit", "more-arrows-selected-btn", () =>
			this.callbacks.onEditSelected()
		);
		this.deleteBtn = makeActionButton("Delete…", "more-arrows-selected-btn mod-warning", () =>
			this.callbacks.onDeleteSelected()
		);
		this.manageBtn = makeActionButton("Manage", "more-arrows-selected-btn", () =>
			this.callbacks.onOpenManagerSelected()
		);
		this.closeSelectedBtn = makeActionButton("×", "more-arrows-selected-btn more-arrows-selected-close", () =>
			this.callbacks.onCancelConnect()
		);

		this.selectedActionsEl.appendChild(this.jumpBtn);
		this.selectedActionsEl.appendChild(this.moveSourceBtn);
		this.selectedActionsEl.appendChild(this.moveTargetBtn);
		this.selectedActionsEl.appendChild(this.editBtn);
		this.selectedActionsEl.appendChild(this.deleteBtn);
		this.selectedActionsEl.appendChild(this.manageBtn);
		this.selectedActionsEl.appendChild(this.closeSelectedBtn);

		this.dockEl.appendChild(this.statusEl);
		this.dockEl.appendChild(this.presetsRowEl);
		this.dockEl.appendChild(this.fallbackBadgeEl);
		this.dockEl.appendChild(this.routeHintEl);
		this.dockEl.appendChild(this.actionsEl);
		this.dockEl.appendChild(this.selectedActionsEl);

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
		if (Platform.isMobile && typeof window !== "undefined") {
			window.addEventListener("resize", this.handleViewportChange);
			window.addEventListener("orientationchange", this.handleViewportChange);
			if (typeof ResizeObserver !== "undefined") {
				this.chromeResizeObserver = new ResizeObserver(this.handleViewportChange);
				this.chromeResizeObserver.observe(this.hostEl);
			}
		}
	}

	setView(view: EditorView | null): void {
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

	private cancelSettledUpdates(): void {
		for (const timerId of this.settledTimers) {
			if (typeof window !== "undefined" && typeof window.clearTimeout === "function") {
				window.clearTimeout(timerId);
			}
		}
		this.settledTimers.clear();
		if (
			this.settledRafId !== null &&
			typeof cancelAnimationFrame === "function"
		) {
			cancelAnimationFrame(this.settledRafId);
		}
		this.settledRafId = null;
	}

	private scheduleSettledMobileDockUpdate(): void {
		if (this.isDestroyed || !Platform.isMobile) return;
		this.updateMobileDockPosition();
		if (
			this.pillEl.classList.contains("is-hidden") &&
			this.dockEl.classList.contains("is-hidden")
		) {
			return;
		}
		this.cancelSettledUpdates();
		if (typeof requestAnimationFrame === "function") {
			this.settledRafId = requestAnimationFrame(() => {
				this.settledRafId = null;
				if (!this.isDestroyed) this.updateMobileDockPosition();
			});
		}
		if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
			for (const delay of [180, 340]) {
				const id = window.setTimeout(() => {
					this.settledTimers.delete(id);
					if (!this.isDestroyed) this.updateMobileDockPosition();
				}, delay);
				this.settledTimers.add(id);
			}
		}
	}

	hideAll(): void {
		this.annotationTarget = null;
		this.presetsRowEl.classList.remove("ma-expanded");
		this.cancelSettledUpdates();
		this.pillEl.classList.add("is-hidden");
		this.dockEl.classList.add("is-hidden");
		this.routeHintEl.classList.add("is-hidden");
		this.pillEl.style.bottom = "";
		this.dockEl.style.bottom = "";
	}

	getMobileLayoutSnapshot(): MobileLayoutDiagnosticSnapshot | null {
		return this.lastMobileLayoutSnapshot;
	}

	updateMobileDockPosition(): void {
		if (this.isDestroyed || !Platform.isMobile) {
			this.pillEl.style.bottom = "";
			this.dockEl.style.bottom = "";
			return;
		}
		const pillHidden = this.pillEl.classList.contains("is-hidden");
		const dockHidden = this.dockEl.classList.contains("is-hidden");
		if (pillHidden && dockHidden) return;
		if (typeof window === "undefined" || typeof this.hostEl.getBoundingClientRect !== "function") return;
		const hostRect = this.hostEl.getBoundingClientRect();
		const activeEl = !dockHidden ? this.dockEl : this.pillEl;
		const offsetParentCandidate = (activeEl as HTMLElement & { offsetParent?: Element | null }).offsetParent;
		const containingEl =
			offsetParentCandidate && typeof (offsetParentCandidate as HTMLElement).getBoundingClientRect === "function"
				? (offsetParentCandidate as HTMLElement)
				: this.hostEl;
		const containingRect = containingEl.getBoundingClientRect();
		if (containingRect.height <= 0 || containingRect.width <= 0) return;

		const vv = window.visualViewport;
		const viewportTop = vv?.offsetTop ?? 0;
		const viewportHeight = vv?.height ?? (window.innerHeight || containingRect.bottom);
		const viewportBottom = viewportTop + viewportHeight;
		const windowInnerHeight = typeof window.innerHeight === "number" ? window.innerHeight : null;

		const selectorChrome =
			typeof document !== "undefined" && typeof document.querySelectorAll === "function"
				? Array.from(document.querySelectorAll(MOBILE_CHROME_SELECTOR))
				: [];
		if (this.chromeResizeObserver) {
			for (const el of this.observedChrome) {
				if (!selectorChrome.includes(el)) {
					this.chromeResizeObserver.unobserve(el);
					this.observedChrome.delete(el);
				}
			}
			for (const el of selectorChrome) {
				if (
					!isAncestorOrSameElement(el, this.hostEl) &&
					!isAncestorOrSameElement(el, containingEl) &&
					!isAncestorOrSameElement(this.hostEl, el) &&
					!elementHasExcludedOverlayClass(el) &&
					!this.observedChrome.has(el)
				) {
					this.chromeResizeObserver.observe(el);
					this.observedChrome.add(el);
				}
			}
		}

		const candidates: Array<{ el: Element; source: "selector" | "elementsFromPoint" }> = [];
		const seenEls = new Set<Element>();
		for (const el of selectorChrome) {
			if (!seenEls.has(el)) {
				seenEls.add(el);
				candidates.push({ el, source: "selector" });
			}
		}

		if (typeof document !== "undefined" && typeof document.elementsFromPoint === "function") {
			const xFractions = [0.25, 0.5, 0.75];
			const yOffsets = [12, 32, 52, 72];
			for (const frac of xFractions) {
				const px = containingRect.left + containingRect.width * frac;
				for (const off of yOffsets) {
					const py = viewportBottom - off;
					if (py < containingRect.top || py >= viewportBottom) continue;
					try {
						const stack = document.elementsFromPoint(px, py) ?? [];
						for (const el of stack) {
							if (!seenEls.has(el)) {
								seenEls.add(el);
								candidates.push({ el, source: "elementsFromPoint" });
							}
						}
					} catch {
						// Safe best-effort probe
					}
				}
			}
		}

		const obstructionTops: number[] = [];
		const detectedObstructions: MobileDetectedObstructionSnapshot[] = [];
		for (const { el, source } of candidates) {
			if (
				isAncestorOrSameElement(el, this.hostEl) ||
				isAncestorOrSameElement(el, containingEl) ||
				isAncestorOrSameElement(this.hostEl, el) ||
				elementHasExcludedOverlayClass(el)
			) {
				continue;
			}
			const style = typeof window.getComputedStyle === "function" ? window.getComputedStyle(el) : null;
			if (
				style?.display === "none" ||
				style?.visibility === "hidden" ||
				style?.opacity === "0" ||
				(typeof style?.opacity === "string" && parseFloat(style.opacity) === 0)
			) {
				continue;
			}
			if (typeof el.getBoundingClientRect !== "function") continue;
			const r = el.getBoundingClientRect();
			const rectBottom = typeof r.bottom === "number" ? r.bottom : r.top + r.height;
			const rectRight = typeof r.right === "number" ? r.right : r.left + r.width;
			if (
				r.width <= 0 ||
				r.height <= 0 ||
				r.height > viewportHeight * 0.45 ||
				rectRight <= containingRect.left ||
				r.left >= containingRect.right ||
				rectBottom <= Math.max(containingRect.top, viewportTop) ||
				r.top >= viewportBottom ||
				r.top >= containingRect.bottom ||
				rectBottom < viewportBottom - 120
			) {
				continue;
			}
			obstructionTops.push(r.top);
			if (detectedObstructions.length < 8) {
				detectedObstructions.push({
					source,
					className: summarizeDomClassName(el),
					top: Math.round(r.top),
					bottom: Math.round(rectBottom),
					height: Math.round(r.height)
				});
			}
		}

		const offsetResult = computeMobileDockBottomOffset({
			hostTop: containingRect.top,
			hostBottom: containingRect.bottom,
			visualViewportHeight: viewportHeight,
			visualViewportOffsetTop: viewportTop,
			windowInnerHeight: windowInnerHeight ?? undefined,
			obstructionTops,
			baseGap: 8,
			closedBaseGap: 10
		});
		const nextBottom = offsetResult.cssBottom;
		this.pillEl.style.bottom = !pillHidden ? nextBottom : "";
		this.dockEl.style.bottom = !dockHidden ? nextBottom : "";
		this.lastMobileLayoutSnapshot = {
			hostClass: summarizeDomClassName(this.hostEl),
			hostRect: toMobileLayoutRectSnapshot(hostRect),
			containingBlockClass: summarizeDomClassName(containingEl) || null,
			containingBlockRect: toMobileLayoutRectSnapshot(containingRect),
			visualViewport:
				vv && typeof vv.width === "number" && typeof vv.height === "number"
					? {
							width: Math.round(vv.width),
							height: Math.round(vv.height),
							offsetTop: Math.round(vv.offsetTop ?? 0),
							offsetLeft: Math.round(vv.offsetLeft ?? 0)
						}
					: null,
			windowInnerHeight,
			detectedObstructions,
			cssInsets: readMobileCssInsets(this.hostEl),
			fallbackSource: offsetResult.fallbackSource,
			appliedDockBottom: nextBottom
		};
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

	showIdlePill(view: EditorView, from: number, to: number, multiline = false, canConnect = true): void {
		if (this.boxBtn) this.boxBtn.hidden = multiline;
		this.pillBtn.hidden = !canConnect;
		this.annotationTarget = { doc: view.state.doc, from, to };
		this.dockEl.classList.add("is-hidden");
		this.routeHintEl.classList.add("is-hidden");
		this.dockEl.style.bottom = "";

		if (Platform.isMobile) {
			this.pillEl.classList.add("is-mobile-dock");
			this.pillEl.style.left = "";
			this.pillEl.style.top = "";
			this.pillEl.classList.remove("is-hidden");
			this.scheduleSettledMobileDockUpdate();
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

		this.actionsEl.classList.remove("is-hidden");
		this.selectedActionsEl.classList.add("is-hidden");

		this.sourceEl.textContent = `From: "${session.sourcePreview}"`;
		this.hintEl.textContent = session.targetMessage === "Select destination text, then choose Connect Here."
			? "Select destination text" : session.targetMessage ?? "Select destination text";
		this.hintEl.classList.toggle("is-ready", session.targetValid);
		this.commitBtn.textContent = "Connect Here";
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
		this.scheduleSettledMobileDockUpdate();
	}

	showSelectedDock(session: SelectedConnectionSession): void {
		this.pillEl.classList.add("is-hidden");
		this.pillEl.style.bottom = "";
		this.dockEl.classList.remove("is-hidden");
		this.dockEl.classList.toggle("is-mobile-dock", Boolean(Platform.isMobile));

		this.presetsRowEl.classList.add("is-hidden");
		this.fallbackBadgeEl.classList.add("is-hidden");
		this.routeHintEl.classList.add("is-hidden");
		this.actionsEl.classList.add("is-hidden");
		this.selectedActionsEl.classList.remove("is-hidden");

		const branchText =
			session.groupEndCount > 1 && session.branchOrdinal !== null
				? ` · Branch ${session.branchOrdinal + 1}/${session.groupEndCount}`
				: session.groupEndCount > 1
					? ` · ${session.groupEndCount} targets`
					: "";
		this.sourceEl.textContent = `Selected: ${session.arrowId}${branchText}`;
		this.hintEl.textContent = session.isReadingView
			? "Reading View — Jump between endpoints or open Manager"
			: "Choose an action or Escape to clear";
		this.hintEl.classList.remove("is-ready");

		const readOnly = session.isReadingView;
		this.manageBtn.textContent = "Manage";
		this.closeSelectedBtn.textContent = "×";
		this.closeSelectedBtn.setAttribute("aria-label", "Clear connection selection");
		this.moveSourceBtn.classList.toggle("is-hidden", readOnly);
		this.moveTargetBtn.classList.toggle("is-hidden", readOnly);
		this.editBtn.classList.toggle("is-hidden", readOnly);
		this.deleteBtn.classList.toggle("is-hidden", readOnly);
		this.manageBtn.classList.toggle("is-hidden", !readOnly);
		this.deleteBtn.textContent = session.groupEndCount > 1 ? "Delete…" : "Delete";

		this.scheduleSettledMobileDockUpdate();
	}

	showReconnectDock(session: ActiveReconnectSession): void {
		this.pillEl.classList.add("is-hidden");
		this.pillEl.style.bottom = "";
		this.dockEl.classList.remove("is-hidden");
		this.dockEl.classList.toggle("is-mobile-dock", Boolean(Platform.isMobile));

		this.presetsRowEl.classList.add("is-hidden");
		this.fallbackBadgeEl.classList.add("is-hidden");
		this.routeHintEl.classList.add("is-hidden");
		this.selectedActionsEl.classList.add("is-hidden");
		this.actionsEl.classList.remove("is-hidden");

		const roleLabel = session.role === "source" ? "Source" : "Target";
		const scopeLabel =
			session.mode === "attach-missing"
				? `Attach ${roleLabel}: ${session.arrowId}`
				: session.mode === "reselect-unclosed-box"
					? `Re-wrap Box: ${session.arrowId}`
					: session.role === "source" && session.groupEndCount > 1
						? `Moving Shared Source (${session.groupEndCount} targets): ${session.arrowId}`
						: `Moving ${roleLabel}: ${session.arrowId}`;
		this.sourceEl.textContent = scopeLabel;
		this.hintEl.textContent = session.targetMessage ?? "Select destination text";
		this.hintEl.classList.toggle("is-ready", session.targetValid);
		this.commitBtn.textContent = "Confirm Reconnect";
		this.commitBtn.disabled = !session.targetValid;

		this.scheduleSettledMobileDockUpdate();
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
					if (this.presetsRowEl.classList.contains("ma-compact") && chip.classList.contains("is-active")) {
						const open = !this.presetsRowEl.classList.contains("ma-expanded");
						this.presetsRowEl.classList.toggle("ma-expanded", open);
						chip.setAttribute("aria-expanded", String(open));
						this.scheduleSettledMobileDockUpdate();
						return;
					}
					this.presetsRowEl.classList.remove("ma-expanded");
					const latest = this.latestPresetsById.get(presetId);
					if (latest) {
						this.callbacks.onSelectPreset(latest);
					}
				});

				this.presetsRowEl.appendChild(chip);
				this.presetButtons.set(presetId, chip);
			}
		}

		const compact = this.presetButtons.size > 1 && !!activePresetId && this.presetButtons.has(activePresetId);
		this.presetsRowEl.classList.toggle("ma-compact", compact);
		for (const [id, btn] of this.presetButtons.entries()) {
			if (compact && id === activePresetId) btn.setAttribute("aria-expanded", String(this.presetsRowEl.classList.contains("ma-expanded")));
			else btn.removeAttribute?.("aria-expanded");
			const isActive = id === activePresetId;
			btn.classList.toggle("is-active", isActive);
			btn.setAttribute("aria-pressed", String(isActive));
		}
	}

	destroy(): void {
		this.isDestroyed = true;
		this.cancelSettledUpdates();
		if (typeof window !== "undefined") {
			window.removeEventListener("resize", this.handleViewportChange);
			window.removeEventListener("orientationchange", this.handleViewportChange);
		}
		this.chromeResizeObserver?.disconnect();
		this.chromeResizeObserver = null;
		this.observedChrome.clear();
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
		for (const btn of [
			this.jumpBtn,
			this.moveSourceBtn,
			this.moveTargetBtn,
			this.editBtn,
			this.deleteBtn,
			this.manageBtn,
			this.closeSelectedBtn
		]) {
			btn.removeEventListener("pointerdown", this.preventFocusLoss);
			btn.removeEventListener("mousedown", this.preventFocusLoss);
		}
		this.clearPresetButtons();
		this.latestPresetsById.clear();
		this.pillEl.remove();
		this.dockEl.remove();
	}
}

export interface ConnectionControllerCallbacks {
	onAnnotate?: (editor: Editor, view: EditorView, kind: "box" | "brace") => void;
	onDiagnosticsChanged?: (
		visible: StructuralDiagnostic[],
		report: StructuralDiagnosticsReport | null
	) => void;
	onOpenManager?: (tab?: "connections" | "diagnostics") => void;
	onEditArrow?: (arrowId: string, editor: Editor) => void;
	onInspectorPick?: (view: MarkdownView, id: string, ordinal: number | null) => void;
	onSetExternalSelection?: (arrowId: string | null) => void;
	onSetReconnectOrigin?: (arrowId: string | null, branchIndex?: number | null) => void;
	onInteractionModeChanged?: () => void;
	externalValidationNowMs?: () => number;
	externalValidationWaitTimeoutMs?: number;
}

/**
 * Finite waiting deadline (1.5s) for an active confirmation waiting on in-flight vault
 * validation. Bounds UI recovery against non-settling host promises; does not imply disk safety.
 */
export const EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS = 1500;
export const MAX_EXTERNAL_VALIDATION_WAIT_WAVES = 8;

const MAX_OWNERSHIP_RELEASE_RETRIES = 3;

interface PendingOwnershipReleaseRecord {
	attempts: number;
	lastFailureReason: OwnershipTransitionFailureReason;
	lastVerifiedOwnership: EditorOwnership;
	targetOwnership: EditorOwnership;
}

interface LeafModeEntry {
	mode: InteractionMode;
	requestedMode: InteractionMode;
	documentId: string | null;
	editorView: EditorView | null;
	ownership: EditorOwnership;
	beforeEditable: boolean | null;
	afterEditable: boolean | null;
	compartmentPresent: boolean | null;
	guardInstalled: boolean | null;
	releasePending: boolean;
	lastTransitionOk: boolean | null;
	lastFailureReason: OwnershipTransitionFailureReason | null;
}

interface CachedStructuralEntry {
	docRef: unknown;
	docText: string;
	report: StructuralDiagnosticsReport;
}

export class ConnectionController {
	private app: App;
	private getSettings: () => ArrowsPluginSettings;
	private onArrowInserted: (info: LastInsertedArrowInfo) => void;
	private controllerCallbacks: ConnectionControllerCallbacks;
	private machine: ConnectionStateMachine = new ConnectionStateMachine();
	private ownershipCompartment = new Compartment();
	private ownershipByView: WeakMap<EditorView, EditorOwnership> = new WeakMap();
	private restrictedViews: Set<EditorView> = new Set();
	private pendingReleaseViews: Map<EditorView, PendingOwnershipReleaseRecord> = new Map();
	private disconnectedUnverifiedViews: WeakSet<EditorView> = new WeakSet();
	private disconnectedUnverifiedCount = 0;
	private leafModes: Map<MarkdownView, LeafModeEntry> = new Map();
	private activeOperationMarkdownView: MarkdownView | null = null;
	private readonly mutationGuardExtension: Extension = createMoreArrowsMutationGuardExtension((view) =>
		typeof view?.state?.facet === "function"
			? Boolean(view.state.facet(moreArrowsMutationGuardActiveFacet))
			: false
	);
	private readonly normalOwnershipExt: Extension = [];
	private readonly anchorSelectOwnershipExt: Extension = [
		moreArrowsOwnershipFacet.of("anchor_select"),
		this.mutationGuardExtension
	];
	private readonly connectionBrowseOwnershipExt: Extension = [
		Prec.highest(EditorView.editable.of(false)),
		moreArrowsOwnershipFacet.of("connection_browse"),
		this.mutationGuardExtension
	];
	private activeView: EditorView | null = null;
	private activeSelectedMarkdownView: MarkdownView | null = null;
	private toolbarsByHost: Map<HTMLElement, FloatingConnectToolbar> = new Map();
	private draggingViews: WeakSet<EditorView> = new WeakSet();
	private activeDragViews: Set<EditorView> = new Set();
	private debounceTimers: Map<EditorView, number> = new Map();
	private diagnosticsTimers: Map<string, number> = new Map();
	private blurTimers: Map<EditorView, number> = new Map();
	private externalValidationBySession: Map<
		number,
		{
			filePath: string;
			activeReadTokens: Set<symbol>;
			conflictDetected: boolean;
			conflictReason: ConnectCancelReason | null;
			validationFailed: boolean;
			expired: boolean;
			waitingCommit: {
				kind: "connect" | "reconnect";
				notifySuccess: boolean;
				view: EditorView;
				documentId: string;
				expectedDocRef: unknown;
				wavesWaited: number;
				deadlineAt: number;
				timerId: number | null;
			} | null;
		}
	> = new Map();
	private committingSessions: Set<number> = new Set();
	private lastToolbarPointerDownAt = 0;
	private isDestroyed = false;
	private windowListenersAttached = false;
	private documentListenersAttached = false;
	private diagnosticEvents: ConnectDiagnosticEventEntry[] = [];
	private lastActiveSelection: ConnectDiagnosticsPointSnapshot | null = null;
	private structuralCacheByDoc: Map<string, CachedStructuralEntry> = new Map();
	private activeDocumentDiagnosticsKey: string | null = null;
	private currentVisibleDiagnostics: StructuralDiagnostic[] = [];
	private currentStructuralReport: StructuralDiagnosticsReport | null = null;
	private passiveTelemetry: PassiveDiagnosticsTelemetry = {
		lastScanMs: 0,
		lastDiagnosticsMs: 0,
		lastFilterMs: 0,
		scanReuseHits: 0,
		scanFullRuns: 0,
		structuralDiagnosticCount: 0,
		visibleDiagnosticCount: 0
	};
	private diagCounters = {
		pointerDownCount: 0,
		pointerUpCount: 0,
		pointerCancelCount: 0,
		lastPointerType: null as DiagnosticPointerType | null,
		selectionUpdateCount: 0,
		focusCount: 0,
		blurCount: 0,
		toolbarTapCount: 0,
		commandCount: 0,
		lastEvent: null as string | null
	};

	private readonly handleOverlaySelectEvent = (rawEvent: Event) => {
		if (this.isDestroyed) return;
		const ev = rawEvent as CustomEvent<{
			matches?: Array<{ arrowId: string; branchIndex: number | null }>;
			clientX?: number;
			clientY?: number;
		}>;
		const mdView = this.findMarkdownViewForEventTarget(ev.target);
		if (!mdView) return;
		const matches = ev.detail?.matches ?? [];
		if (matches.length === 0) return;
		ev.preventDefault();
		this.handleOverlaySelection(
			matches,
			ev.detail?.clientX ?? 0,
			ev.detail?.clientY ?? 0,
			mdView
		);
	};

	private readonly handleOverlayClearEvent = (rawEvent: Event) => {
		if (this.isDestroyed) return;
		const mdView = this.findMarkdownViewForEventTarget(rawEvent.target);
		if (!mdView) return;
		if (this.machine.getState().status === "selected") {
			rawEvent.preventDefault();
			this.clearSelectionState();
		}
	};

	private readonly handleDotSelectEvent = (rawEvent: Event) => {
		if (this.isDestroyed) return;
		const ev = rawEvent as CustomEvent<{
			arrowId?: string;
			role?: "start" | "end";
			branchOrdinal?: number | null;
			clientX?: number;
			clientY?: number;
		}>;
		const mdView = this.findMarkdownViewForEventTarget(ev.target);
		if (!mdView || !ev.detail?.arrowId) return;
		ev.preventDefault();
		this.handleDotSelect(
			{
				arrowId: ev.detail.arrowId,
				role: ev.detail.role === "start" ? "start" : "end",
				branchOrdinal:
					ev.detail.branchOrdinal !== undefined ? ev.detail.branchOrdinal : null,
				clientX: ev.detail.clientX ?? 0,
				clientY: ev.detail.clientY ?? 0
			},
			mdView
		);
	};

	private readonly handleWindowPointerEnd = (event: PointerEvent) => {
		if (this.isDestroyed || this.activeDragViews.size === 0) return;
		const eventName = event.type === "pointercancel" ? "window:pointercancel" : "window:pointerup";
		const ptrUpdate = readOptionalPointerTypeUpdate(event);
		if (ptrUpdate.hasUpdate) {
			this.diagCounters.lastPointerType = ptrUpdate.value;
		}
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
		onArrowInserted: (info: LastInsertedArrowInfo) => void,
		callbacks: ConnectionControllerCallbacks = {}
	) {
		this.app = app;
		this.getSettings = getSettings;
		this.onArrowInserted = onArrowInserted;
		this.controllerCallbacks = callbacks;

		if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
			this.windowListenersAttached = true;
			window.addEventListener("pointerup", this.handleWindowPointerEnd, true);
			window.addEventListener("pointercancel", this.handleWindowPointerEnd, true);
		}
		if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
			this.documentListenersAttached = true;
			document.addEventListener("selectionchange", this.handleDocumentSelectionChange);
			document.addEventListener("more-arrows-overlay-select", this.handleOverlaySelectEvent);
			document.addEventListener("more-arrows-overlay-clear", this.handleOverlayClearEvent);
			document.addEventListener("more-arrows-dot-select", this.handleDotSelectEvent);
		}
	}

	getEditorExtensions(): Extension[] {
		return [
			connectHighlightField,
			this.ownershipCompartment.of(this.normalOwnershipExt),
			keymap.of([
				{
					key: "Escape",
					run: () => this.handleEscapeKey()
				}
			]),
			EditorView.domEventHandlers({
				pointerdown: (event, view) => {
					this.diagCounters.pointerDownCount += 1;
					this.diagCounters.lastPointerType = readInitialPointerType(event);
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
					const ptrUpdate = readOptionalPointerTypeUpdate(event);
					if (ptrUpdate.hasUpdate) {
						this.diagCounters.lastPointerType = ptrUpdate.value;
					}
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
					const ptrUpdate = readOptionalPointerTypeUpdate(event);
					if (ptrUpdate.hasUpdate) {
						this.diagCounters.lastPointerType = ptrUpdate.value;
					}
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
					if (this.pendingReleaseViews.size > 0) {
						this.retryPendingReleases("focus");
					}
					if (this.machine.getState().status === "idle" && !view.state.selection.main.empty) {
						this.scheduleSyncForView(view, 40);
					}
					this.refreshVisibleDiagnosticsForView(view, true);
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
					this.refreshVisibleDiagnosticsForView(view, false);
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
		const status = this.machine.getState().status;
		if (status === "idle") {
			return false;
		}
		this.cancel("escape-key", status !== "selected");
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

		if (state.status === "idle" || state.status === "selected") {
			if (state.status === "selected") {
				this.clearSelectionState();
			}
			this.startFromView(cm, info.documentId, docText, sel.from, sel.to, true);
			return;
		}

		if (cm !== this.activeView || info.documentId !== state.documentId) {
			this.cancel("document-switch", true);
			return;
		}

		if (state.status === "reconnecting") {
			this.commitReconnectOnActiveView(true);
			return;
		}

		this.commitOnActiveView(true);
	}

	getInteractionMode(mdView?: MarkdownView | null): InteractionMode {
		const target = mdView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!target) return "normal";
		return this.leafModes.get(target)?.mode ?? "normal";
	}

	private readCompartmentConfig(state: EditorState | null | undefined): Extension | undefined {
		if (!state) return undefined;
		try {
			return this.ownershipCompartment.get(state);
		} catch {
			return undefined;
		}
	}

	inspectEditorOwnership(
		view: EditorView | null | undefined,
		expected?: EditorOwnership
	): EditorOwnershipInspection {
		if (!view || !view.state) {
			return {
				compartmentPresent: false,
				installedExtensionMatches: expected === "normal",
				installedOwnership: "normal",
				guardInstalled: false,
				effectiveEditable: null,
				connected: false
			};
		}
		const connected = view.dom?.isConnected !== false;
		const compVal = this.readCompartmentConfig(view.state);
		const compartmentPresent = compVal !== undefined;
		const hasFacet = typeof view.state.facet === "function";
		const facetOwn = hasFacet ? view.state.facet(moreArrowsOwnershipFacet) : null;
		const guardInstalled = hasFacet ? Boolean(view.state.facet(moreArrowsMutationGuardActiveFacet)) : false;
		const effectiveEditable = hasFacet ? Boolean(view.state.facet(EditorView.editable)) : null;

		let installedOwnership: EditorOwnership = "normal";
		if (compartmentPresent) {
			if (
				compVal === this.connectionBrowseOwnershipExt &&
				facetOwn === "connection_browse" &&
				guardInstalled &&
				effectiveEditable === false
			) {
				installedOwnership = "connection_browse";
			} else if (
				compVal === this.anchorSelectOwnershipExt &&
				facetOwn === "anchor_select" &&
				guardInstalled
			) {
				installedOwnership = "anchor_select";
			} else if (compVal === this.normalOwnershipExt && facetOwn === null && !guardInstalled) {
				installedOwnership = "normal";
			} else if (facetOwn === "connection_browse" || (guardInstalled && effectiveEditable === false && facetOwn !== "anchor_select")) {
				installedOwnership = "connection_browse";
			} else if (facetOwn === "anchor_select" || guardInstalled) {
				installedOwnership = "anchor_select";
			}
		} else if (facetOwn !== null || guardInstalled) {
			installedOwnership =
				facetOwn ?? (effectiveEditable === false ? "connection_browse" : "anchor_select");
		}

		let installedExtensionMatches = false;
		if (expected === "normal") {
			installedExtensionMatches =
				compartmentPresent &&
				compVal === this.normalOwnershipExt &&
				facetOwn === null &&
				!guardInstalled;
		} else if (expected === "anchor_select") {
			installedExtensionMatches =
				compartmentPresent &&
				compVal === this.anchorSelectOwnershipExt &&
				facetOwn === "anchor_select" &&
				guardInstalled;
		} else if (expected === "connection_browse") {
			installedExtensionMatches =
				compartmentPresent &&
				compVal === this.connectionBrowseOwnershipExt &&
				facetOwn === "connection_browse" &&
				guardInstalled &&
				effectiveEditable === false;
		} else {
			installedExtensionMatches = compartmentPresent;
		}

		return {
			compartmentPresent,
			installedExtensionMatches,
			installedOwnership,
			guardInstalled,
			effectiveEditable,
			connected
		};
	}

	getEffectiveOwnership(mdView?: MarkdownView | null): EditorOwnership {
		const target = mdView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!target) return "normal";
		const entry = this.leafModes.get(target);
		const cm = (target.editor as unknown as { cm?: EditorView } | undefined)?.cm ?? null;
		const isRv = typeof target.getMode === "function" && target.getMode() === "preview";
		const isLp = !isRv && cm ? this.resolveViewInfo(cm).isLivePreview : false;
		if (isLp && cm) {
			return this.inspectEditorOwnership(cm).installedOwnership;
		}
		if (entry) {
			return entry.ownership;
		}
		const state = this.machine.getState();
		const ownsOperation =
			(state.status === "source_selected" || state.status === "reconnecting") &&
			(this.activeOperationMarkdownView === target ||
				(cm !== null && this.activeView === cm));
		return deriveEffectiveOwnership("normal", state.status, ownsOperation);
	}

	getHeaderModeToggleState(mdView?: MarkdownView | null): HeaderModeToggleState {
		const target = mdView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!target) {
			return {
				mode: "normal",
				requestedMode: "normal",
				effectiveOwnership: "normal",
				releasePending: false,
				isActive: false,
				isReleasePending: false,
				ariaPressed: "false",
				label: "MoreArrows: Enter Connection Mode"
			};
		}
		const entry = this.leafModes.get(target);
		const mode: InteractionMode = entry?.mode ?? "normal";
		const requestedMode: InteractionMode = entry?.requestedMode ?? mode;
		const effectiveOwnership = this.getEffectiveOwnership(target);
		const isReleasePending = Boolean(
			entry?.releasePending ||
				(entry?.editorView && this.pendingReleaseViews.has(entry.editorView))
		);
		const isActive =
			mode === "connection" || effectiveOwnership !== "normal" || isReleasePending;
		const ariaPressed: "true" | "false" | "mixed" = isReleasePending
			? "mixed"
			: mode === "connection"
				? "true"
				: effectiveOwnership !== "normal"
					? "mixed"
					: "false";
		let label: string;
		if (isReleasePending) {
			label =
				requestedMode === "connection"
					? "MoreArrows: Mode recovery pending (tap to retry Connection Mode)"
					: "MoreArrows: Normal Mode recovery pending (tap to retry release)";
		} else if (mode === "connection") {
			label = "MoreArrows: Connection Mode ON (tap to exit)";
		} else if (effectiveOwnership === "anchor_select") {
			label = "MoreArrows: Anchor Selection Active (tap to exit)";
		} else {
			label = "MoreArrows: Enter Connection Mode";
		}
		return {
			mode,
			requestedMode,
			effectiveOwnership,
			releasePending: isReleasePending,
			isActive,
			isReleasePending,
			ariaPressed,
			label
		};
	}

	getOwnershipRecoveryState(): {
		restrictedCount: number;
		pendingReleaseCount: number;
		disconnectedUnverifiedCount: number;
		pendingViews: Array<{
			attempts: number;
			lastFailureReason: OwnershipTransitionFailureReason;
			lastVerifiedOwnership: EditorOwnership;
			targetOwnership: EditorOwnership;
		}>;
	} {
		return {
			restrictedCount: this.restrictedViews.size,
			pendingReleaseCount: this.pendingReleaseViews.size,
			disconnectedUnverifiedCount: this.disconnectedUnverifiedCount,
			pendingViews: Array.from(this.pendingReleaseViews.values()).map((r) => ({ ...r }))
		};
	}

	setConnectionMode(mdView: MarkdownView, enabled: boolean): InteractionMode {
		if (this.isDestroyed || !mdView) return "normal";
		const docId = this.getMarkdownDocId(mdView);
		const cm = (mdView.editor as unknown as { cm?: EditorView } | undefined)?.cm ?? null;
		const isRv = typeof mdView.getMode === "function" && mdView.getMode() === "preview";
		const isLp = !isRv && cm ? this.resolveViewInfo(cm).isLivePreview : false;

		if (enabled && !isRv && !isLp) {
			new Notice("Connection Mode is available in Live Preview or Reading View.");
			return this.getInteractionMode(mdView);
		}

		let entry = this.leafModes.get(mdView);
		if (!entry) {
			entry = {
				mode: "normal",
				requestedMode: "normal",
				documentId: docId,
				editorView: cm,
				ownership: "normal",
				beforeEditable: null,
				afterEditable: null,
				compartmentPresent: null,
				guardInstalled: null,
				releasePending: false,
				lastTransitionOk: null,
				lastFailureReason: null
			};
			this.leafModes.set(mdView, entry);
		}

		const nextMode: InteractionMode = enabled ? "connection" : "normal";
		entry.requestedMode = nextMode;
		entry.documentId = docId;

		if (!enabled) {
			const st = this.machine.getState();
			const ownsOp =
				(st.status === "source_selected" || st.status === "reconnecting") &&
				(this.activeOperationMarkdownView === mdView ||
					(cm !== null && this.activeView === cm));
			if (ownsOp) {
				this.cancel("mode-exit", false);
			} else if (st.status === "selected" && this.activeSelectedMarkdownView === mdView) {
				this.clearSelectionState();
			}
		}

		const transition = this.syncLeafOwnership(mdView, { desiredMode: nextMode });
		if (enabled && transition.ok && this.machine.getState().status === "idle") {
			this.hideAllToolbars();
		} else if (!transition.ok) {
			if (enabled) {
				new Notice("Could not enter Connection Mode: editor ownership could not be verified.");
			} else if (transition.connected) {
				new Notice("Could not exit Connection Mode cleanly; editor protection remains tracked for recovery.");
			}
		}

		this.controllerCallbacks.onInteractionModeChanged?.();
		return this.getInteractionMode(mdView);
	}

	toggleConnectionMode(mdView?: MarkdownView | null): InteractionMode {
		const target = mdView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!target) {
			new Notice("Open a Markdown note first.");
			return "normal";
		}
		const headerState = this.getHeaderModeToggleState(target);
		if (headerState.isReleasePending) {
			this.retryPendingReleases("explicit");
			const postRetryState = this.getHeaderModeToggleState(target);
			const expectedOwnership: EditorOwnership =
				postRetryState.requestedMode === "connection" ? "connection_browse" : "normal";
			if (
				!postRetryState.isReleasePending &&
				postRetryState.effectiveOwnership === expectedOwnership
			) {
				this.controllerCallbacks.onInteractionModeChanged?.();
				return this.getInteractionMode(target);
			}
			return this.setConnectionMode(target, postRetryState.requestedMode === "connection");
		}
		const current = this.getInteractionMode(target);
		return this.setConnectionMode(target, current !== "connection");
	}

	private applyOwnershipToEditorView(
		view: EditorView | null | undefined,
		requested: EditorOwnership
	): OwnershipTransitionResult {
		const prevTracked = view ? (this.ownershipByView.get(view) ?? "normal") : "normal";
		if (!view) {
			return {
				ok: false,
				requested,
				verifiedOwnership: "normal",
				previousOwnership: "normal",
				compartmentPresent: false,
				extensionInstalled: false,
				guardInstalled: false,
				beforeEditable: null,
				afterEditable: null,
				connected: false,
				failureReason: "missing-view"
			};
		}
		const connected = view.dom?.isConnected !== false;
		const wasTrackedRestricted =
			prevTracked !== "normal" ||
			this.restrictedViews.has(view) ||
			this.pendingReleaseViews.has(view);
		if (!view.state) {
			if (wasTrackedRestricted) {
				this.ownershipByView.set(view, prevTracked);
				this.restrictedViews.add(view);
				if (
					requested === "normal" ||
					(requested === "connection_browse" && prevTracked === "anchor_select")
				) {
					const existing = this.pendingReleaseViews.get(view);
					const rec: PendingOwnershipReleaseRecord = {
						attempts: (existing?.attempts ?? 0) + 1,
						lastFailureReason: "missing-state",
						lastVerifiedOwnership: prevTracked,
						targetOwnership: requested
					};
					if (connected) {
						this.pendingReleaseViews.set(view, rec);
					} else {
						this.pendingReleaseViews.delete(view);
						if (!this.disconnectedUnverifiedViews.has(view)) {
							this.disconnectedUnverifiedViews.add(view);
							this.disconnectedUnverifiedCount += 1;
						}
					}
				}
			}
			try {
				this.recordDiagnosticEvent(`ownership:fail:${requested}:missing-state`, view);
			} catch {
				// Optional diagnostic emission must never block ownership recovery bookkeeping.
			}
			return {
				ok: false,
				requested,
				verifiedOwnership: prevTracked,
				previousOwnership: prevTracked,
				compartmentPresent: false,
				extensionInstalled: false,
				guardInstalled: wasTrackedRestricted,
				beforeEditable: null,
				afterEditable: null,
				connected,
				failureReason: "missing-state"
			};
		}

		const before = this.inspectEditorOwnership(view, requested);
		const previousOwnership = before.installedOwnership;

		const recordFailure = (
			after: EditorOwnershipInspection,
			failureReason: OwnershipTransitionFailureReason
		): OwnershipTransitionResult => {
			const stillRestricted =
				after.installedOwnership !== "normal" || after.guardInstalled;
			if (stillRestricted) {
				this.ownershipByView.set(view, after.installedOwnership);
				this.restrictedViews.add(view);
			} else {
				this.ownershipByView.delete(view);
				this.restrictedViews.delete(view);
			}

			if (
				stillRestricted &&
				(requested === "normal" ||
					(requested === "connection_browse" && previousOwnership === "anchor_select"))
			) {
				const existing = this.pendingReleaseViews.get(view);
				const rec: PendingOwnershipReleaseRecord = {
					attempts: (existing?.attempts ?? 0) + 1,
					lastFailureReason: failureReason,
					lastVerifiedOwnership: after.installedOwnership,
					targetOwnership: requested
				};
				if (after.connected) {
					this.pendingReleaseViews.set(view, rec);
				} else {
					this.pendingReleaseViews.delete(view);
					if (!this.disconnectedUnverifiedViews.has(view)) {
						this.disconnectedUnverifiedViews.add(view);
						this.disconnectedUnverifiedCount += 1;
					}
				}
			}

			try {
				this.recordDiagnosticEvent(`ownership:fail:${requested}:${failureReason}`, view, {
					operation: "ownership",
					exceptionOccurred: failureReason === "dispatch-threw",
					...(failureReason === "dispatch-threw"
						? { errorCode: "DISPATCH_EXCEPTION" as const }
						: {})
				});
			} catch {
				// Optional diagnostic emission must not block ownership recovery bookkeeping.
			}
			return {
				ok: false,
				requested,
				verifiedOwnership: after.installedOwnership,
				previousOwnership,
				compartmentPresent: after.compartmentPresent,
				extensionInstalled: after.installedExtensionMatches,
				guardInstalled: after.guardInstalled,
				beforeEditable: before.effectiveEditable,
				afterEditable: after.effectiveEditable,
				connected: after.connected,
				failureReason
			};
		};

		// Fast path: only short-circuit when ACTUAL CM6 state already proves the requested configuration.
		if (
			requested === "normal" &&
			!before.guardInstalled &&
			before.installedOwnership === "normal" &&
			(before.compartmentPresent
				? before.installedExtensionMatches
				: !this.restrictedViews.has(view) && !this.pendingReleaseViews.has(view))
		) {
			this.ownershipByView.delete(view);
			this.restrictedViews.delete(view);
			this.pendingReleaseViews.delete(view);
			return {
				ok: true,
				requested,
				verifiedOwnership: "normal",
				previousOwnership,
				compartmentPresent: before.compartmentPresent,
				extensionInstalled: before.compartmentPresent ? before.installedExtensionMatches : false,
				guardInstalled: false,
				beforeEditable: before.effectiveEditable,
				afterEditable: before.effectiveEditable,
				connected: before.connected,
				failureReason: null
			};
		}

		if (
			requested === "anchor_select" &&
			before.compartmentPresent &&
			before.installedExtensionMatches &&
			before.guardInstalled &&
			before.installedOwnership === "anchor_select"
		) {
			this.ownershipByView.set(view, "anchor_select");
			this.restrictedViews.add(view);
			this.pendingReleaseViews.delete(view);
			return {
				ok: true,
				requested,
				verifiedOwnership: "anchor_select",
				previousOwnership,
				compartmentPresent: true,
				extensionInstalled: true,
				guardInstalled: true,
				beforeEditable: before.effectiveEditable,
				afterEditable: before.effectiveEditable,
				connected: before.connected,
				failureReason: null
			};
		}

		if (
			requested === "connection_browse" &&
			before.compartmentPresent &&
			before.installedExtensionMatches &&
			before.guardInstalled &&
			before.effectiveEditable === false &&
			before.installedOwnership === "connection_browse"
		) {
			this.ownershipByView.set(view, "connection_browse");
			this.restrictedViews.add(view);
			this.pendingReleaseViews.delete(view);
			return {
				ok: true,
				requested,
				verifiedOwnership: "connection_browse",
				previousOwnership,
				compartmentPresent: true,
				extensionInstalled: true,
				guardInstalled: true,
				beforeEditable: before.effectiveEditable,
				afterEditable: before.effectiveEditable,
				connected: before.connected,
				failureReason: null
			};
		}

		// Rebuilt plain EditorState with no compartment and no guard on release: clear tracking truthfully.
		if (
			requested === "normal" &&
			!before.compartmentPresent &&
			!before.guardInstalled &&
			before.installedOwnership === "normal"
		) {
			this.ownershipByView.delete(view);
			this.restrictedViews.delete(view);
			this.pendingReleaseViews.delete(view);
			try {
				this.recordDiagnosticEvent("ownership:normal:no-compartment-clean", view);
			} catch {
				// Optional diagnostic emission must not block ownership tracking.
			}
			return {
				ok: true,
				requested,
				verifiedOwnership: "normal",
				previousOwnership,
				compartmentPresent: false,
				extensionInstalled: false,
				guardInstalled: false,
				beforeEditable: before.effectiveEditable,
				afterEditable: before.effectiveEditable,
				connected: before.connected,
				failureReason: null
			};
		}

		if (!before.compartmentPresent) {
			return recordFailure(before, "missing-compartment");
		}

		if (typeof view.dispatch !== "function") {
			return recordFailure(before, "missing-dispatch");
		}

		const expectedExt =
			requested === "connection_browse"
				? this.connectionBrowseOwnershipExt
				: requested === "anchor_select"
					? this.anchorSelectOwnershipExt
					: this.normalOwnershipExt;

		let threw = false;
		try {
			view.dispatch({
				effects: this.ownershipCompartment.reconfigure(expectedExt)
			});
		} catch {
			// Treat thrown host values as opaque; never coerce or inspect arbitrary exceptions.
			threw = true;
		}

		const after = this.inspectEditorOwnership(view, requested);
		const expectedGuard = requested !== "normal";
		let failureReason: OwnershipTransitionFailureReason | null = null;
		if (!after.compartmentPresent) {
			failureReason = threw ? "dispatch-threw" : "missing-compartment";
		} else if (!after.installedExtensionMatches || after.installedOwnership !== requested) {
			failureReason = threw ? "dispatch-threw" : "reconfigure-not-applied";
		} else if (after.guardInstalled !== expectedGuard) {
			failureReason = "guard-mismatch";
		} else if (requested === "connection_browse" && after.effectiveEditable !== false) {
			failureReason = "editable-mismatch";
		} else if (threw) {
			failureReason = "dispatch-threw";
		}

		if (failureReason) {
			return recordFailure(after, failureReason);
		}

		if (requested === "normal") {
			this.ownershipByView.delete(view);
			this.restrictedViews.delete(view);
			this.pendingReleaseViews.delete(view);
			this.disconnectedUnverifiedViews.delete(view);
		} else {
			this.ownershipByView.set(view, requested);
			this.restrictedViews.add(view);
			this.pendingReleaseViews.delete(view);
			this.disconnectedUnverifiedViews.delete(view);
		}
		try {
			this.recordDiagnosticEvent(`ownership:${requested}`, view);
		} catch {
			// Optional diagnostic emission must not block ownership transition completion.
		}
		return {
			ok: true,
			requested,
			verifiedOwnership: requested,
			previousOwnership,
			compartmentPresent: after.compartmentPresent,
			extensionInstalled: after.installedExtensionMatches,
			guardInstalled: after.guardInstalled,
			beforeEditable: before.effectiveEditable,
			afterEditable: after.effectiveEditable,
			connected: after.connected,
			failureReason: null
		};
	}

	private applyLeafDomModeClasses(
		mdView: MarkdownView,
		cm: EditorView | null,
		ownership: EditorOwnership
	): void {
		const isConnBrowse = ownership === "connection_browse";
		const isAnchorSelect = ownership === "anchor_select";
		const targets = new Set<HTMLElement>();
		const container = (mdView as unknown as { containerEl?: HTMLElement | null }).containerEl;
		if (container && typeof container.querySelectorAll === "function") {
			const src = container.querySelector(".markdown-source-view");
			if (src) targets.add(src as HTMLElement);
			const rv = container.querySelector(".markdown-reading-view");
			if (rv) targets.add(rv as HTMLElement);
		}
		if (cm) {
			const host = this.findHostForView(cm);
			if (host) targets.add(host);
		}
		for (const el of targets) {
			el.classList?.toggle("more-arrows-connection-mode", isConnBrowse);
			el.classList?.toggle("more-arrows-anchor-select", isAnchorSelect);
		}
	}

	private syncLeafOwnership(
		mdView: MarkdownView,
		options?: { desiredMode?: InteractionMode }
	): OwnershipTransitionResult {
		const docId = this.getMarkdownDocId(mdView);
		const cm = (mdView.editor as unknown as { cm?: EditorView } | undefined)?.cm ?? null;
		const viewMode = typeof mdView.getMode === "function" ? mdView.getMode() : "source";
		const isRv = viewMode === "preview";
		const isLp = !isRv && cm ? this.resolveViewInfo(cm).isLivePreview : false;
		const isSupportedView = isRv || isLp;

		let entry = this.leafModes.get(mdView);
		if (!entry) {
			entry = {
				mode: "normal",
				requestedMode: "normal",
				documentId: docId,
				editorView: cm,
				ownership: "normal",
				beforeEditable: null,
				afterEditable: null,
				compartmentPresent: null,
				guardInstalled: null,
				releasePending: false,
				lastTransitionOk: null,
				lastFailureReason: null
			};
			this.leafModes.set(mdView, entry);
		}

		// S04: Different document opened or unsupported view -> request reset to Normal Mode
		let effectiveDesiredMode: InteractionMode = options?.desiredMode ?? entry.requestedMode ?? entry.mode;
		if (entry.documentId !== null && entry.documentId !== docId) {
			effectiveDesiredMode = "normal";
		}
		entry.documentId = docId;

		if (!isSupportedView) {
			effectiveDesiredMode = "normal";
		}
		entry.requestedMode = effectiveDesiredMode;

		// S04: Editor replacement on same leaf -> release old EditorView immediately
		if (entry.editorView && entry.editorView !== cm) {
			const oldView = entry.editorView;
			const oldRelease = this.applyOwnershipToEditorView(oldView, "normal");
			if (!oldRelease.ok) {
				this.applyLeafDomModeClasses(mdView, oldView, oldRelease.verifiedOwnership);
			}
			if (this.activeView === oldView) {
				this.cancel("left-live-preview", false);
			}
		}
		entry.editorView = cm;

		const state = this.machine.getState();
		const ownsOp =
			(state.status === "source_selected" || state.status === "reconnecting") &&
			(this.activeOperationMarkdownView === mdView ||
				(cm !== null && this.activeView === cm));
		const desiredOwnership = deriveEffectiveOwnership(effectiveDesiredMode, state.status, ownsOp);

		if (isLp && cm) {
			let res = this.applyOwnershipToEditorView(cm, desiredOwnership);
			let finalOwnership = res.verifiedOwnership;

			let rollbackPendingRelease = false;
			let finalGuardInstalled = res.guardInstalled;
			let finalAfterEditable = res.afterEditable;
			if (
				!res.ok &&
				desiredOwnership === "connection_browse" &&
				res.previousOwnership !== "anchor_select" &&
				res.guardInstalled
			) {
				// Partial or stale restriction during failed Connection Browse entry from Normal -> roll back to normal
				const rb = this.applyOwnershipToEditorView(cm, "normal");
				finalOwnership = rb.verifiedOwnership;
				finalGuardInstalled = rb.guardInstalled;
				finalAfterEditable = rb.afterEditable;
				if (!rb.ok && (rb.guardInstalled || rb.verifiedOwnership !== "normal")) {
					rollbackPendingRelease = true;
				}
				entry.requestedMode = "normal";
			}

			entry.ownership = finalOwnership;
			entry.beforeEditable = res.beforeEditable;
			entry.afterEditable = finalAfterEditable;
			entry.compartmentPresent = res.compartmentPresent;
			entry.guardInstalled = finalGuardInstalled;
			entry.lastTransitionOk = res.ok;
			entry.lastFailureReason = res.failureReason;

			if (res.ok) {
				entry.mode = effectiveDesiredMode;
				entry.releasePending = false;
			} else if (desiredOwnership === "normal" || rollbackPendingRelease) {
				if (finalGuardInstalled || finalOwnership !== "normal") {
					entry.releasePending = true;
					entry.mode = finalOwnership === "connection_browse" ? "connection" : entry.mode;
				} else {
					entry.releasePending = false;
					entry.mode = "normal";
				}
			} else if (
				desiredOwnership === "connection_browse" &&
				res.previousOwnership === "anchor_select"
			) {
				// Post-operation return from anchor_select -> connection_browse failed;
				// preserve requestedMode="connection" and schedule recovery back to connection_browse.
				entry.requestedMode = "connection";
				entry.releasePending = finalGuardInstalled || finalOwnership !== "connection_browse";
				entry.mode = finalOwnership === "connection_browse" ? "connection" : entry.mode;
			} else {
				entry.releasePending = false;
				entry.mode = finalOwnership === "connection_browse" ? "connection" : "normal";
			}

			this.applyLeafDomModeClasses(mdView, cm, finalOwnership);
			return res;
		}

		// Reading View or unsupported Source Mode: verify any attached CM view is released to normal
		if (cm) {
			const cmInspection = this.inspectEditorOwnership(cm);
			if (
				cmInspection.guardInstalled ||
				cmInspection.installedOwnership !== "normal" ||
				this.restrictedViews.has(cm) ||
				this.pendingReleaseViews.has(cm)
			) {
				const releaseRes = this.applyOwnershipToEditorView(cm, "normal");
				entry.beforeEditable = releaseRes.beforeEditable;
				entry.afterEditable = releaseRes.afterEditable;
				entry.compartmentPresent = releaseRes.compartmentPresent;
				entry.guardInstalled = releaseRes.guardInstalled;
				entry.lastTransitionOk = releaseRes.ok;
				entry.lastFailureReason = releaseRes.failureReason;
				if (!releaseRes.ok) {
					entry.releasePending = true;
					entry.ownership = releaseRes.verifiedOwnership;
					this.applyLeafDomModeClasses(mdView, cm, releaseRes.verifiedOwnership);
					return releaseRes;
				}
			} else {
				entry.beforeEditable = cmInspection.effectiveEditable;
				entry.afterEditable = cmInspection.effectiveEditable;
				entry.compartmentPresent = cmInspection.compartmentPresent;
				entry.guardInstalled = cmInspection.guardInstalled;
			}
		} else {
			entry.beforeEditable = null;
			entry.afterEditable = null;
			entry.compartmentPresent = null;
			entry.guardInstalled = null;
		}

		entry.mode = effectiveDesiredMode;
		entry.ownership = desiredOwnership;
		entry.releasePending = false;
		entry.lastTransitionOk = true;
		entry.lastFailureReason = null;
		this.applyLeafDomModeClasses(mdView, cm, entry.ownership);
		return {
			ok: true,
			requested: desiredOwnership,
			verifiedOwnership: entry.ownership,
			previousOwnership: entry.ownership,
			compartmentPresent: entry.compartmentPresent ?? false,
			extensionInstalled: Boolean(entry.compartmentPresent),
			guardInstalled: false,
			beforeEditable: entry.beforeEditable,
			afterEditable: entry.afterEditable,
			connected: true,
			failureReason: null
		};
	}

	private retryPendingReleases(
		trigger: "workspace" | "focus" | "update" | "explicit" | "destroy",
		skipView?: EditorView | null
	): void {
		if (this.pendingReleaseViews.size === 0) return;
		let anyRecovered = false;
		for (const [view, rec] of Array.from(this.pendingReleaseViews.entries())) {
			if (skipView && view === skipView) {
				continue;
			}
			const targetOwnership: EditorOwnership =
				trigger === "destroy" || !view.dom?.isConnected ? "normal" : rec.targetOwnership;
			const targetMode: InteractionMode =
				targetOwnership === "connection_browse" ? "connection" : "normal";
			const applyRecoveryToLeafEntries = (res: OwnershipTransitionResult) => {
				for (const [mdView, entry] of this.leafModes.entries()) {
					if (entry.editorView === view) {
						entry.mode = targetMode;
						entry.requestedMode = targetMode;
						entry.ownership = res.verifiedOwnership;
						entry.releasePending = false;
						entry.guardInstalled = res.guardInstalled;
						entry.afterEditable = res.afterEditable;
						entry.lastTransitionOk = true;
						entry.lastFailureReason = null;
						this.applyLeafDomModeClasses(mdView, view, res.verifiedOwnership);
					}
				}
			};
			if (!view.dom?.isConnected) {
				const res = this.applyOwnershipToEditorView(view, targetOwnership);
				if (res.ok) {
					anyRecovered = true;
					applyRecoveryToLeafEntries(res);
				}
				continue;
			}

			if (
				trigger !== "explicit" &&
				trigger !== "destroy" &&
				rec.attempts >= MAX_OWNERSHIP_RELEASE_RETRIES
			) {
				continue;
			}

			const res = this.applyOwnershipToEditorView(view, targetOwnership);
			if (res.ok) {
				anyRecovered = true;
				applyRecoveryToLeafEntries(res);
			}
		}
		if (anyRecovered) {
			this.controllerCallbacks.onInteractionModeChanged?.();
		}
	}

	private pruneAndSyncLeafModes(reason: "file-open" | "active-leaf-change" | "layout-change"): void {
		const openViews = new Set<MarkdownView>();
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf?.view instanceof MarkdownView) {
				openViews.add(leaf.view);
			}
		});

		for (const [view, entry] of Array.from(this.leafModes.entries())) {
			if (!openViews.has(view)) {
				let releaseOk = true;
				if (entry.editorView) {
					releaseOk = this.applyOwnershipToEditorView(entry.editorView, "normal").ok;
				}
				this.applyLeafDomModeClasses(
					view,
					entry.editorView,
					releaseOk ? "normal" : entry.ownership
				);
				this.leafModes.delete(view);
				if (this.activeOperationMarkdownView === view || this.activeSelectedMarkdownView === view) {
					this.cancel("document-switch", false);
				}
			}
		}

		const activeMd = this.app.workspace.getActiveViewOfType(MarkdownView);
		let handledActiveCm: EditorView | null = null;
		if (activeMd && openViews.has(activeMd)) {
			const prevEntry = this.leafModes.get(activeMd);
			const nextDocId = this.getMarkdownDocId(activeMd);
			const docChanged =
				prevEntry && prevEntry.documentId !== null && prevEntry.documentId !== nextDocId;
			const activeCm = (activeMd.editor as unknown as { cm?: EditorView } | undefined)?.cm ?? null;
			const wasPending = Boolean(
				prevEntry?.releasePending || (activeCm && this.pendingReleaseViews.has(activeCm))
			);
			const existingRec = activeCm ? this.pendingReleaseViews.get(activeCm) : undefined;
			const withinRetryBudget =
				!existingRec || existingRec.attempts < MAX_OWNERSHIP_RELEASE_RETRIES || docChanged;
			if (!wasPending || withinRetryBudget) {
				this.syncLeafOwnership(activeMd);
				if (wasPending) handledActiveCm = activeCm;
			}
			if (docChanged && reason === "file-open") {
				this.controllerCallbacks.onInteractionModeChanged?.();
			}
		}

		this.retryPendingReleases("workspace", handledActiveCm);

		// Ensure disconnected restricted views are released once as defense-in-depth (S04).
		for (const restricted of Array.from(this.restrictedViews)) {
			if (
				!restricted.dom?.isConnected &&
				restricted !== this.activeView &&
				!this.disconnectedUnverifiedViews.has(restricted)
			) {
				this.applyOwnershipToEditorView(restricted, "normal");
			}
		}
	}

	handleWorkspaceChange(reason: "file-open" | "active-leaf-change" | "layout-change"): void {
		if (this.isDestroyed) return;
		this.pruneAndSyncLeafModes(reason);
		const state = this.machine.getState();

		if (reason === "file-open" || reason === "active-leaf-change" || reason === "layout-change") {
			this.refreshActiveDiagnosticsNow();
		}

		if (state.status === "selected") {
			const targetMdView =
				this.activeSelectedMarkdownView ??
				this.app.workspace.getActiveViewOfType(MarkdownView);
			const activeMdView = this.app.workspace.getActiveViewOfType(MarkdownView);
			const currentDocId = targetMdView ? this.getMarkdownDocId(targetMdView) : null;
			const modeIsRv = targetMdView?.getMode() === "preview";
			if (
				!targetMdView ||
				currentDocId !== state.documentId ||
				(reason === "active-leaf-change" && activeMdView !== targetMdView) ||
				modeIsRv !== state.isReadingView
			) {
				this.clearSelectionState();
			}
			return;
		}

		if (state.status !== "source_selected" && state.status !== "reconnecting") {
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

	private revalidateActiveSessionAgainstText(
		filePath: string,
		docText: string,
		requireLiveMatch: boolean
	): void {
		if (this.isDestroyed) return;
		const state = this.machine.getState();
		if (state.status === "selected" && state.documentId === filePath) {
			const resolved = resolveGroupBranchRefs(docText, state.arrowId, filePath, 0);
			const anchorsMatch = (a: TokenAnchorSnapshot | null, b: TokenAnchorSnapshot | null): boolean =>
				a === null
					? b === null
					: b !== null && a.from === b.from && a.to === b.to && a.raw === b.raw;
			const startCloseSnap = resolved.group?.startClose
				? toTokenAnchorSnapshot(resolved.group.startClose)
				: null;
			const sourceOk =
				Boolean(resolved.group?.start) &&
				resolved.group!.start!.from === state.sourceToken.from &&
				resolved.group!.start!.to === state.sourceToken.to &&
				resolved.group!.start!.raw === state.sourceToken.raw &&
				anchorsMatch(state.sourceCloseToken, startCloseSnap);
			const targetsOk =
				sourceOk &&
				(state.branchRef !== null
					? resolved.valid &&
						resolved.branches.some(
							(b) =>
								anchorsMatch(b.endOpen, state.branchRef!.endOpen) &&
								anchorsMatch(b.endClose, state.branchRef!.endClose)
						)
					: resolved.group!.ends.length === state.targetTokens.length &&
						state.targetTokens.every((t, idx) => {
							const live = resolved.group!.ends[idx];
							const liveClose = live.close ? toTokenAnchorSnapshot(live.close) : null;
							return (
								anchorsMatch(t.open, toTokenAnchorSnapshot(live.open)) &&
								anchorsMatch(t.close, liveClose)
							);
						}));
			if (!resolved.group || !resolved.group.start || resolved.group.ends.length === 0 || !targetsOk) {
				this.clearSelectionState();
			}
			return;
		}

		if (state.status !== "source_selected" && state.status !== "reconnecting") {
			return;
		}
		if (state.documentId !== filePath) {
			return;
		}

		const liveDocText = this.activeView?.state?.doc?.toString() ?? null;
		if (requireLiveMatch && liveDocText !== null && docText !== liveDocText) {
			this.cancel("source-modified", true);
			return;
		}

		if (state.status === "source_selected") {
			const validSlice =
				state.sourceFrom >= 0 &&
				state.sourceTo <= docText.length &&
				state.sourceFrom < state.sourceTo &&
				docText.slice(state.sourceFrom, state.sourceTo) === state.sourceText;
			if (!validSlice) {
				this.cancel("source-modified", true);
				return;
			}
			const excluded =
				this.activeView && docText === liveDocText
					? rangeWithinExcludedContext(state.sourceFrom, state.sourceTo, this.activeView.state)
					: isRangeInUnsafeMarkdown(docText, state.sourceFrom, state.sourceTo);
			const check = validateConnectRange(
				docText,
				{ from: state.sourceFrom, to: state.sourceTo },
				{ isBox: isBoxStyle(state.style), extraExcluded: excluded }
			);
			if (!check.ok) {
				this.cancel("source-invalidated", true);
			}
			return;
		}

		const cachedSnap =
			this.activeView?.state && this.activeView.state.doc.toString() === docText
				? getCachedLivePreviewScan(this.activeView.state)?.snapshot
				: undefined;
		const liveSnapshot = cachedSnap ?? analyzeDocumentSnapshot(docText);
		const snaps = [...state.relocatedTokens, ...state.stationaryTokens];
		for (const snap of snaps) {
			if (
				snap.from < 0 ||
				snap.to > docText.length ||
				snap.from >= snap.to ||
				docText.slice(snap.from, snap.to) !== snap.raw ||
				isRangeInUnsafeMarkdown(docText, snap.from, snap.to, liveSnapshot)
			) {
				this.cancel("source-modified", true);
				return;
			}
		}
		if (
			state.branchRef &&
			!validateBranchRefAgainstDoc(docText, state.branchRef, {
				tokens: liveSnapshot.tokens,
				blockInfo: liveSnapshot.blockInfo,
				snapshot: liveSnapshot
			}).valid
		) {
			this.cancel("source-invalidated", true);
		}
	}

	handleExternalFileModify(filePath: string, externalDocText?: string): void {
		if (this.isDestroyed) return;
		this.structuralCacheByDoc.delete(filePath);
		const activeMd = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (activeMd && (activeMd.file?.path ?? null) === filePath) {
			this.refreshActiveDiagnosticsNow();
		}

		const state = this.machine.getState();
		if (externalDocText !== undefined) {
			this.revalidateActiveSessionAgainstText(filePath, externalDocText, true);
			return;
		}

		if (
			(state.status === "source_selected" || state.status === "reconnecting") &&
			state.documentId === filePath
		) {
			const liveText = this.activeView?.state?.doc?.toString() ?? null;
			if (liveText !== null) {
				this.revalidateActiveSessionAgainstText(filePath, liveText, false);
			}
			const afterSync = this.machine.getState();
			const sessionId =
				afterSync.status === "source_selected" || afterSync.status === "reconnecting"
					? afterSync.sessionId
					: null;
			const vault = this.app.vault as unknown as {
				getAbstractFileByPath?: (p: string) => unknown;
				cachedRead?: (f: unknown) => Promise<string>;
			};
			if (
				sessionId !== null &&
				typeof vault?.getAbstractFileByPath === "function" &&
				typeof vault?.cachedRead === "function"
			) {
				const tracker = this.getOrCreateExternalValidationTracker(sessionId, filePath);
				const token = Symbol("externalRead");
				tracker.activeReadTokens.add(token);

				let abstractFile: unknown = null;
				try {
					abstractFile = vault.getAbstractFileByPath(filePath);
				} catch {
					tracker.activeReadTokens.delete(token);
					tracker.validationFailed = true;
					tracker.conflictReason = "source-modified";
					this.recordDiagnosticEvent("external-validation:sync-error", this.activeView ?? undefined, {
						operation: "external-validation",
						sessionId,
						exceptionOccurred: true,
						errorCode: "EXTERNAL_LOOKUP_EXCEPTION"
					});
					this.cancel("source-modified", true);
					return;
				}
				if (!abstractFile) {
					tracker.activeReadTokens.delete(token);
					if (
						tracker.activeReadTokens.size === 0 &&
						!tracker.conflictDetected &&
						!tracker.validationFailed &&
						!tracker.waitingCommit
					) {
						this.externalValidationBySession.delete(sessionId);
					}
					return;
				}

				let invokedRead: Promise<string>;
				try {
					invokedRead = Promise.resolve(vault.cachedRead(abstractFile));
				} catch {
					tracker.activeReadTokens.delete(token);
					tracker.validationFailed = true;
					tracker.conflictReason = "source-modified";
					this.recordDiagnosticEvent(
						"external-validation:read-sync-threw",
						this.activeView ?? undefined,
						{
							operation: "external-validation",
							sessionId,
							exceptionOccurred: true,
							errorCode: "EXTERNAL_READ_EXCEPTION"
						}
					);
					this.cancel("source-modified", true);
					return;
				}

				let settled = false;
				void invokedRead
					.then((diskText) => {
						settled = true;
						tracker.activeReadTokens.delete(token);
						if (this.isDestroyed || tracker.expired) return;
						const current = this.machine.getState();
						if (
							(current.status !== "source_selected" && current.status !== "reconnecting") ||
							current.sessionId !== sessionId
						) {
							return;
						}
						if (tracker.conflictDetected || tracker.validationFailed) {
							this.cancel(tracker.conflictReason ?? "source-modified", true);
							return;
						}
						if (typeof diskText !== "string") {
							tracker.validationFailed = true;
							tracker.conflictReason = "source-modified";
							this.recordDiagnosticEvent(
								"external-validation:invalid-read-result",
								this.activeView ?? undefined,
								{
									operation: "external-validation",
									sessionId,
									exceptionOccurred: false,
									errorCode: "EXTERNAL_READ_INVALID_RESULT"
								}
							);
							this.cancel("source-modified", true);
							return;
						}
						this.revalidateActiveSessionAgainstText(filePath, diskText, true);
						const afterReval = this.machine.getState();
						if (
							(afterReval.status !== "source_selected" && afterReval.status !== "reconnecting") ||
							afterReval.sessionId !== sessionId
						) {
							tracker.conflictDetected = true;
							tracker.conflictReason = "source-modified";
						}
					})
					.catch(() => {
						settled = true;
						tracker.activeReadTokens.delete(token);
						if (this.isDestroyed || tracker.expired) return;
						const current = this.machine.getState();
						if (
							(current.status !== "source_selected" && current.status !== "reconnecting") ||
							current.sessionId !== sessionId
						) {
							return;
						}
						tracker.validationFailed = true;
						tracker.conflictReason = "source-modified";
						this.recordDiagnosticEvent(
							"external-validation:read-rejected",
							this.activeView ?? undefined,
							{
								operation: "external-validation",
								sessionId,
								exceptionOccurred: true,
								errorCode: "EXTERNAL_READ_REJECTED"
							}
						);
						this.cancel("source-modified", true);
					})
					.finally(() => {
						if (!settled) {
							tracker.activeReadTokens.delete(token);
						}
						this.drainWaitingCommitIfReady(sessionId);
					});
			}
		} else if (state.status === "selected" && state.documentId === filePath && activeMd) {
			this.revalidateActiveSessionAgainstText(filePath, this.getMarkdownViewText(activeMd), false);
		}
	}

	private nowMs(): number {
		return this.controllerCallbacks.externalValidationNowMs
			? this.controllerCallbacks.externalValidationNowMs()
			: Date.now();
	}

	private getExternalValidationWaitTimeoutMs(): number {
		const configured = this.controllerCallbacks.externalValidationWaitTimeoutMs;
		return typeof configured === "number" && Number.isFinite(configured) && configured > 0
			? configured
			: EXTERNAL_VALIDATION_WAIT_TIMEOUT_MS;
	}

	private getOrCreateExternalValidationTracker(sessionId: number, filePath: string) {
		let tracker = this.externalValidationBySession.get(sessionId);
		if (!tracker) {
			tracker = {
				filePath,
				activeReadTokens: new Set(),
				conflictDetected: false,
				conflictReason: null,
				validationFailed: false,
				expired: false,
				waitingCommit: null
			};
			this.externalValidationBySession.set(sessionId, tracker);
		}
		return tracker;
	}

	private clearExternalValidationTracker(sessionId: number): void {
		const tracker = this.externalValidationBySession.get(sessionId);
		if (tracker) {
			tracker.expired = true;
			if (tracker.waitingCommit?.timerId !== null && tracker.waitingCommit?.timerId !== undefined) {
				if (typeof window !== "undefined" && typeof window.clearTimeout === "function") {
					window.clearTimeout(tracker.waitingCommit.timerId);
				}
			}
			tracker.waitingCommit = null;
			tracker.activeReadTokens.clear();
		}
		this.externalValidationBySession.delete(sessionId);
		this.committingSessions.delete(sessionId);
	}

	private clearAllExternalValidationTrackers(): void {
		for (const sessionId of Array.from(this.externalValidationBySession.keys())) {
			this.clearExternalValidationTracker(sessionId);
		}
		this.externalValidationBySession.clear();
		this.committingSessions.clear();
	}

	private handleExternalValidationTimeout(sessionId: number): void {
		if (this.isDestroyed) return;
		const tracker = this.externalValidationBySession.get(sessionId);
		if (!tracker || tracker.expired || !tracker.waitingCommit) return;

		const waitingView = tracker.waitingCommit.view;
		tracker.waitingCommit.timerId = null;
		tracker.validationFailed = true;
		tracker.conflictReason = "source-modified";
		this.clearExternalValidationTracker(sessionId);

		const current = this.machine.getState();
		if (
			(current.status === "source_selected" || current.status === "reconnecting") &&
			current.sessionId === sessionId
		) {
			this.recordDiagnosticEvent("external-validation:timeout", waitingView, {
				operation: "external-validation",
				sessionId,
				exceptionOccurred: false,
				errorCode: "EXTERNAL_VALIDATION_TIMEOUT"
			});
			this.cancel("source-modified", true);
		}
	}

	/**
	 * Deadline-vs-completion ordering policy:
	 * 1) Any detected conflict or read failure cancels immediately.
	 * 2) If all tracked reads finish strictly before `deadlineAt` without conflict, clear timer & commit.
	 * 3) If `nowMs() >= deadlineAt` when draining (or timeout timer fires first), expiration wins:
	 *    cancel safely without mutating the document and ignore late settlements.
	 */
	private drainWaitingCommitIfReady(sessionId: number): void {
		if (this.isDestroyed) return;
		const tracker = this.externalValidationBySession.get(sessionId);
		if (!tracker || tracker.expired) return;

		const current = this.machine.getState();
		if (
			(current.status !== "source_selected" && current.status !== "reconnecting") ||
			current.sessionId !== sessionId
		) {
			this.clearExternalValidationTracker(sessionId);
			return;
		}

		const waiting = tracker.waitingCommit;
		if (!waiting) {
			if (tracker.activeReadTokens.size === 0 && !tracker.conflictDetected && !tracker.validationFailed) {
				this.externalValidationBySession.delete(sessionId);
			}
			return;
		}

		if (tracker.conflictDetected || tracker.validationFailed) {
			const reason = tracker.conflictReason ?? "source-modified";
			this.clearExternalValidationTracker(sessionId);
			this.cancel(reason, true);
			return;
		}

		if (this.nowMs() >= waiting.deadlineAt) {
			const waitingView = waiting.view;
			this.clearExternalValidationTracker(sessionId);
			this.recordDiagnosticEvent("external-validation:timeout", waitingView, {
				operation: "external-validation",
				sessionId,
				exceptionOccurred: false,
				errorCode: "EXTERNAL_VALIDATION_TIMEOUT"
			});
			this.cancel("source-modified", true);
			return;
		}

		if (this.activeView !== waiting.view) {
			this.clearExternalValidationTracker(sessionId);
			this.cancel("document-switch", true);
			return;
		}

		const info = this.resolveViewInfo(waiting.view);
		if (!info.markdownView || !info.documentId || info.documentId !== waiting.documentId || !info.isLivePreview) {
			this.clearExternalValidationTracker(sessionId);
			this.cancel("left-live-preview", true);
			return;
		}

		if (waiting.expectedDocRef !== undefined && waiting.expectedDocRef !== null && waiting.view.state.doc !== waiting.expectedDocRef) {
			this.clearExternalValidationTracker(sessionId);
			this.cancel("source-modified", true);
			return;
		}

		if (tracker.activeReadTokens.size > 0) {
			waiting.wavesWaited += 1;
			if (waiting.wavesWaited > MAX_EXTERNAL_VALIDATION_WAIT_WAVES) {
				const waitingView = waiting.view;
				this.clearExternalValidationTracker(sessionId);
				this.recordDiagnosticEvent("external-validation:wait-limit-exceeded", waitingView, {
					operation: "external-validation",
					sessionId,
					exceptionOccurred: false,
					errorCode: "EXTERNAL_VALIDATION_WAIT_LIMIT"
				});
				this.cancel("source-modified", true);
			}
			return;
		}

		this.clearExternalValidationTracker(sessionId);

		if (waiting.kind === "reconnect") {
			this.commitReconnectOnActiveView(waiting.notifySuccess, true);
		} else {
			this.commitOnActiveView(waiting.notifySuccess, true);
		}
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
		const prevState = this.machine.getState();
		const prevView = this.activeView;
		if (prevState.status === "source_selected" || prevState.status === "reconnecting") {
			this.clearExternalValidationTracker(prevState.sessionId);
		}
		const opMdView =
			this.activeOperationMarkdownView ??
			this.activeSelectedMarkdownView ??
			(prevView ? this.resolveViewInfo(prevView).markdownView : null);
		if (prevView) {
			this.clearDebounceTimerForView(prevView);
		}
		const cancelled = this.machine.cancel(reason);
		this.activeView = null;
		this.activeSelectedMarkdownView = null;
		this.activeOperationMarkdownView = null;
		this.syncExternalOverlaySelection(null, null);
		if (prevView) {
			this.scheduleHighlightSync(prevView);
		}
		this.hideAllToolbars();

		const resetModeOnCancel =
			reason === "mode-exit" ||
			reason === "document-switch" ||
			reason === "left-live-preview" ||
			reason === "unload" ||
			(reason === "ownership-failed" &&
				(prevState.status === "source_selected" || prevState.status === "reconnecting") &&
				prevState.originMode === "normal");

		let transition: OwnershipTransitionResult | null = null;
		if (opMdView) {
			transition = this.syncLeafOwnership(
				opMdView,
				resetModeOnCancel ? { desiredMode: "normal" } : undefined
			);
			this.controllerCallbacks.onInteractionModeChanged?.();
		} else if (prevView) {
			transition = this.applyOwnershipToEditorView(prevView, "normal");
		}

		if (transition && !transition.ok && transition.connected) {
			const label = prevState.status === "reconnecting" ? "Reconnect" : "Connect Mode";
			if (notify) {
				new Notice(`${label} cancelled, but editor protection release is pending recovery.`);
			}
			return;
		}

		if (cancelled && notify && prevState.status !== "selected") {
			const prefix = prevState.status === "reconnecting" ? "Reconnect" : "Connect Mode";
			const msg =
				reason === "command" || reason === "escape-key" || reason === "user-cancel"
					? `${prefix} cancelled.`
					: reason === "document-switch"
						? `${prefix} cancelled after switching notes.`
						: `${prefix} cancelled.`;
			new Notice(msg);
		}
	}

	getDebugSnapshot(): ConnectionDebugSnapshot {
		const state = this.machine.getState();
		const activeMd = this.app.workspace.getActiveViewOfType(MarkdownView);
		const targetMd = this.activeOperationMarkdownView ?? this.activeSelectedMarkdownView ?? activeMd;
		const entry = targetMd ? this.leafModes.get(targetMd) : undefined;
		const interactionMode: InteractionMode = entry?.mode ?? "normal";
		const effectiveOwnership: EditorOwnership = targetMd
			? this.getEffectiveOwnership(targetMd)
			: "normal";
		const cm = targetMd
			? ((targetMd.editor as unknown as { cm?: EditorView } | undefined)?.cm ?? null)
			: this.activeView;
		const cmInspection = cm ? this.inspectEditorOwnership(cm) : null;
		const effectiveEditable = cmInspection ? cmInspection.effectiveEditable : null;
		const originMode: InteractionMode | null =
			state.status === "source_selected" || state.status === "reconnecting"
				? state.originMode
				: null;
		const base: ConnectionDebugSnapshot = {
			status: state.status,
			interactionMode,
			effectiveOwnership,
			effectiveEditable,
			compartmentPresent: cmInspection ? cmInspection.compartmentPresent : entry?.compartmentPresent ?? null,
			guardInstalled: cmInspection ? cmInspection.guardInstalled : entry?.guardInstalled ?? null,
			releasePending: Boolean(entry?.releasePending || (cm && this.pendingReleaseViews.has(cm))),
			pendingReleaseCount: this.pendingReleaseViews.size,
			disconnectedUnverifiedCount: this.disconnectedUnverifiedCount,
			lastTransitionOk: entry?.lastTransitionOk ?? null,
			lastFailureReason: entry?.lastFailureReason ?? null,
			originMode,
			documentId: "documentId" in state ? state.documentId : null,
			docRevision: "docRevision" in state ? state.docRevision : null,
			selectedArrowId:
				state.status === "selected" || state.status === "reconnecting"
					? state.arrowId
					: null,
			selectedBranchOrdinal:
				state.status === "selected" || state.status === "reconnecting"
					? state.branchOrdinal
					: null,
			reconnectMode: state.status === "reconnecting" ? state.mode : null,
			reconnectRole: state.status === "reconnecting" ? state.role : null,
			sourceRange:
				state.status === "source_selected"
					? { from: state.sourceFrom, to: state.sourceTo }
					: null,
			targetRange:
				(state.status === "source_selected" || state.status === "reconnecting") &&
				state.targetFrom !== null &&
				state.targetTo !== null
					? { from: state.targetFrom, to: state.targetTo }
					: null,
			targetValid:
				state.status === "source_selected" || state.status === "reconnecting"
					? state.targetValid
					: false,
			style: state.status === "source_selected" ? { ...state.style } : null,
			diagnosticsTelemetry: { ...this.passiveTelemetry }
		};
		return base;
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

		const targetMd = info.markdownView ?? activeMarkdown ?? null;
		const readingHost =
			targetMd?.getMode?.() === "preview"
				? ((targetMd.containerEl?.querySelector?.(".markdown-reading-view") as HTMLElement | null) ?? null)
				: null;
		const editorHost = view ? this.findHostForView(view) : null;
		const host =
			(readingHost && this.toolbarsByHost.has(readingHost) ? readingHost : null) ??
			(editorHost && this.toolbarsByHost.has(editorHost) ? editorHost : null) ??
			readingHost ??
			editorHost ??
			null;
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

		const leafEntry = targetMd ? this.leafModes.get(targetMd) : undefined;
		const interactionMode: InteractionMode = leafEntry?.mode ?? "normal";
		const cmInspection = view ? this.inspectEditorOwnership(view) : null;
		const effectiveOwnership: EditorOwnership = targetMd
			? this.getEffectiveOwnership(targetMd)
			: cmInspection
				? cmInspection.installedOwnership
				: "normal";
		const effectiveEditable = cmInspection ? cmInspection.effectiveEditable : null;

		let mobileLayout: MobileLayoutDiagnosticSnapshot | null = toolbar?.getMobileLayoutSnapshot() ?? null;
		if (Platform.isMobile && !mobileLayout && host) {
			const hostRect =
				typeof host.getBoundingClientRect === "function"
					? toMobileLayoutRectSnapshot(host.getBoundingClientRect())
					: null;
			const winInnerH =
				typeof window !== "undefined" && typeof window.innerHeight === "number"
					? Math.round(window.innerHeight)
					: null;
			mobileLayout = {
				hostClass: summarizeDomClassName(host),
				hostRect,
				containingBlockClass: summarizeDomClassName(host) || null,
				containingBlockRect: hostRect,
				visualViewport: visualViewport
					? {
							width: Math.round(visualViewport.width),
							height: Math.round(visualViewport.height),
							offsetTop: Math.round(visualViewport.offsetTop),
							offsetLeft: Math.round(visualViewport.offsetLeft)
						}
					: null,
				windowInnerHeight: winInnerH,
				detectedObstructions: [],
				cssInsets: readMobileCssInsets(host),
				fallbackSource: null,
				appliedDockBottom: null
			};
		}

		return {
			timestamp: new Date().toISOString(),
			stage1NativeSelection: {
				domHasSelection,
				domRangeCount: sanitizeDiagnosticRequiredCount(domRangeCount),
				domCollapsed: sanitizeDiagnosticRequiredBoolean(domCollapsed),
				domTextLength: sanitizeDiagnosticRequiredCount(domTextLength),
				domInActiveEditor: sanitizeDiagnosticBoolean(domInActiveEditor)
			},
			stage2Cm6Sync: {
				hasEditorView: Boolean(view),
				cmFrom: sanitizeDiagnosticNumber(cmFrom, { nonNegative: true, integer: true }),
				cmTo: sanitizeDiagnosticNumber(cmTo, { nonNegative: true, integer: true }),
				cmEmpty: sanitizeDiagnosticBoolean(cmEmpty),
				cmTextLength: sanitizeDiagnosticNumber(cmTextLength, { nonNegative: true, integer: true }),
				cmMatchesDomLength: sanitizeDiagnosticBoolean(cmMatchesDomLength)
			},
			stage3ToolbarEligibility: {
				platformIsMobile: Boolean(Platform.isMobile),
				documentId: info.documentId,
				viewMode: info.markdownView ? info.markdownView.getMode() : null,
				isLivePreview: info.isLivePreview,
				isActiveLeaf,
				hasFocus: sanitizeDiagnosticRequiredBoolean(hasFocus),
				isDragging: sanitizeDiagnosticRequiredBoolean(isDragging),
				idleEligible: sanitizeDiagnosticRequiredBoolean(idleEligible),
				validationOk: sanitizeDiagnosticBoolean(validationOk),
				validationReason: sanitizeDiagnosticValidationReason(validationReason),
				validationMessage,
				pillHidden: sanitizeDiagnosticBoolean(visibility?.pillHidden),
				dockHidden: sanitizeDiagnosticBoolean(visibility?.dockHidden),
				pillRect: visibility?.pillRect ?? null,
				visualViewport,
				pillInVisualViewport: sanitizeDiagnosticBoolean(pillInVisualViewport)
			},
			stage4InteractionCounters: {
				sessionStatus: sanitizeDiagnosticSessionStatus(state.status),
				activeSessionDocId: state.status === "source_selected" ? state.documentId : null,
				pointerDownCount: sanitizeDiagnosticRequiredCount(this.diagCounters.pointerDownCount),
				pointerUpCount: sanitizeDiagnosticRequiredCount(this.diagCounters.pointerUpCount),
				pointerCancelCount: sanitizeDiagnosticRequiredCount(this.diagCounters.pointerCancelCount),
				lastPointerType: sanitizePointerType(this.diagCounters.lastPointerType),
				selectionUpdateCount: sanitizeDiagnosticRequiredCount(this.diagCounters.selectionUpdateCount),
				focusCount: sanitizeDiagnosticRequiredCount(this.diagCounters.focusCount),
				blurCount: sanitizeDiagnosticRequiredCount(this.diagCounters.blurCount),
				toolbarTapCount: sanitizeDiagnosticRequiredCount(this.diagCounters.toolbarTapCount),
				commandCount: sanitizeDiagnosticRequiredCount(this.diagCounters.commandCount),
				lastEvent: sanitizeDiagnosticOptionalEventName(this.diagCounters.lastEvent)
			},
			interactionState: {
				interactionMode,
				effectiveOwnership,
				effectiveEditable,
				beforeEditable: leafEntry?.beforeEditable ?? null,
				afterEditable: leafEntry?.afterEditable ?? null,
				compartmentPresent: cmInspection ? cmInspection.compartmentPresent : leafEntry?.compartmentPresent ?? null,
				guardInstalled: cmInspection ? cmInspection.guardInstalled : leafEntry?.guardInstalled ?? null,
				releasePending: Boolean(
					leafEntry?.releasePending || (view && this.pendingReleaseViews.has(view))
				),
				pendingReleaseCount: this.pendingReleaseViews.size,
				disconnectedUnverifiedCount: this.disconnectedUnverifiedCount,
				lastTransitionOk: leafEntry?.lastTransitionOk ?? null,
				lastFailureReason: leafEntry?.lastFailureReason ?? null
			},
			mobileLayout: Platform.isMobile ? mobileLayout : null
		};
	}

	private buildMutationDiagnosticMeta(
		outcome: AtomicMutationOutcome,
		operation: DiagnosticOperationKind,
		sessionId?: number
	): ConnectDiagnosticEventMetadata {
		return {
			mutationOutcome: outcome.status,
			mutationReason: outcome.reason,
			authoritativeSource: outcome.authoritativeSource,
			authoritativeAvailable: outcome.authoritativeAvailable,
			exceptionOccurred: outcome.threw,
			...(outcome.errorCode
				? { errorCode: outcome.errorCode }
				: outcome.threw
					? { errorCode: "DISPATCH_EXCEPTION" as const }
					: {}),
			operation,
			...(sessionId !== undefined ? { sessionId } : {})
		};
	}

	private recordDiagnosticEvent(
		event: string,
		viewOverride?: EditorView | null,
		meta?: ConnectDiagnosticEventMetadata
	): void {
		if (this.isDestroyed) return;
		const point = this.buildDiagnosticPointSnapshot(viewOverride);
		const cleanMeta = sanitizeDiagnosticEventMetadata(meta);
		const entry = sanitizeDiagnosticEventEntry({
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
			sessionStatus: point.stage4InteractionCounters.sessionStatus,
			...(cleanMeta.mutationOutcome !== undefined ? { mutationOutcome: cleanMeta.mutationOutcome } : {}),
			...(cleanMeta.mutationReason !== undefined ? { mutationReason: cleanMeta.mutationReason } : {}),
			...(cleanMeta.authoritativeSource !== undefined
				? { authoritativeSource: cleanMeta.authoritativeSource }
				: {}),
			...(cleanMeta.authoritativeAvailable !== undefined
				? { authoritativeAvailable: cleanMeta.authoritativeAvailable }
				: {}),
			...(cleanMeta.exceptionOccurred !== undefined
				? { exceptionOccurred: cleanMeta.exceptionOccurred }
				: {}),
			...(cleanMeta.errorCode !== undefined ? { errorCode: cleanMeta.errorCode } : {}),
			...(cleanMeta.operation !== undefined ? { operation: cleanMeta.operation } : {}),
			...(cleanMeta.sessionId !== undefined ? { sessionId: cleanMeta.sessionId } : {})
		});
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
		if (this.windowListenersAttached && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
			window.removeEventListener("pointerup", this.handleWindowPointerEnd, true);
			window.removeEventListener("pointercancel", this.handleWindowPointerEnd, true);
			this.windowListenersAttached = false;
		}
		if (this.documentListenersAttached && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
			document.removeEventListener("selectionchange", this.handleDocumentSelectionChange);
			document.removeEventListener("more-arrows-overlay-select", this.handleOverlaySelectEvent);
			document.removeEventListener("more-arrows-overlay-clear", this.handleOverlayClearEvent);
			document.removeEventListener("more-arrows-dot-select", this.handleDotSelectEvent);
			this.documentListenersAttached = false;
		}
		this.activeDragViews.clear();
		this.diagnosticEvents = [];
		this.lastActiveSelection = null;
		this.structuralCacheByDoc.clear();
		this.clearAllDebounceTimers();
		this.cancel("unload", false);
		for (const [view, entry] of Array.from(this.leafModes.entries())) {
			const res = entry.editorView
				? this.applyOwnershipToEditorView(entry.editorView, "normal")
				: null;
			this.applyLeafDomModeClasses(
				view,
				entry.editorView,
				res ? res.verifiedOwnership : "normal"
			);
		}
		this.retryPendingReleases("destroy");
		for (const restricted of Array.from(this.restrictedViews)) {
			this.applyOwnershipToEditorView(restricted, "normal");
		}
		this.leafModes.clear();
		this.clearAllExternalValidationTrackers();
		this.isDestroyed = true;
		for (const toolbar of this.toolbarsByHost.values()) {
			toolbar.destroy();
		}
		this.toolbarsByHost.clear();
	}

	private handleEditorUpdate(update: ViewUpdate): void {
		if (this.isDestroyed) return;
		const view = update.view;
		if (this.pendingReleaseViews.size > 0) {
			this.retryPendingReleases("update");
		}
		const state = this.machine.getState();

		if (update.docChanged) {
			this.scheduleDiagnosticsForView(view, 350);
		} else if (update.selectionSet) {
			// Layer 2: O(D) filter refresh without rescanning unchanged docText
			this.refreshVisibleDiagnosticsForView(view, view.hasFocus);
		}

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
			if (!update.state.selection.main.empty || state.status === "source_selected" || state.status === "reconnecting") {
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
		if (
			(state.status === "source_selected" || state.status === "reconnecting" || state.status === "selected") &&
			(view === this.activeView ||
				(state.status === "selected" && info.documentId === state.documentId && !state.isReadingView))
		) {
			if (
				state.status !== "selected" &&
				(!info.markdownView || !info.isLivePreview || info.documentId !== state.documentId)
			) {
				this.cancel(info.documentId !== state.documentId ? "document-switch" : "left-live-preview", true);
				return;
			}

			if (update.docChanged) {
				const docText = update.state.doc.toString();
				const mapped = this.machine.handleDocumentChange(update.changes, docText, (f, t) =>
					rangeWithinExcludedContext(f, t, update.state)
				);
				if (!mapped.ok) {
					const opMdView = this.activeOperationMarkdownView ?? info.markdownView;
					this.clearDebounceTimerForView(view);
					this.activeView = null;
					this.activeOperationMarkdownView = null;
					this.syncExternalOverlaySelection(null, null);
					this.scheduleHighlightSync(view);
					this.hideAllToolbars();
					if (opMdView) {
						this.syncLeafOwnership(opMdView);
						this.controllerCallbacks.onInteractionModeChanged?.();
					}
					new Notice(mapped.message);
					return;
				}
				if (mapped.session.status === "source_selected") {
					this.scheduleHighlightSync(view);
					this.syncToolbarForView(view);
				} else if (mapped.session.status === "reconnecting" || mapped.session.status === "selected") {
					this.syncToolbarForView(view);
				} else if (mapped.session.status === "idle") {
					this.activeSelectedMarkdownView = null;
					this.syncExternalOverlaySelection(null, null);
					this.hideAllToolbars();
					if (info.markdownView) {
						this.syncLeafOwnership(info.markdownView);
					}
				}
			}
		}

		if (state.status === "selected") {
			this.syncToolbarForView(view);
			return;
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
		for (const timerId of this.diagnosticsTimers.values()) {
			window.clearTimeout(timerId);
		}
		this.diagnosticsTimers.clear();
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

		if (state.status === "reconnecting") {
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

			const res = this.machine.updateReconnectTargetSelection({
				documentId: info.documentId,
				docText,
				from: sel.from,
				to: sel.to,
				isLivePreview: info.isLivePreview,
				targetExcluded
			});
			if (!res.ok) {
				const opMdView = this.activeOperationMarkdownView ?? info.markdownView;
				this.syncExternalOverlaySelection(null, null);
				this.activeView = null;
				this.activeOperationMarkdownView = null;
				this.hideAllToolbars();
				if (opMdView) {
					this.syncLeafOwnership(opMdView);
					this.controllerCallbacks.onInteractionModeChanged?.();
				}
				return;
			}

			const current = this.machine.getState();
			if (current.status === "reconnecting") {
				const toolbar = this.ensureToolbarForView(view);
				toolbar?.showReconnectDock(current);
			}
			return;
		}

		if (state.status === "selected") {
			const toolbar = this.ensureToolbarForView(view);
			toolbar?.showSelectedDock(state);
			return;
		}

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
				const opMdView = this.activeOperationMarkdownView ?? info.markdownView;
				this.clearHighlight(view);
				this.activeView = null;
				this.activeOperationMarkdownView = null;
				this.hideAllToolbars();
				if (opMdView) {
					this.syncLeafOwnership(opMdView);
					this.controllerCallbacks.onInteractionModeChanged?.();
				}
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
			(info.markdownView && this.getInteractionMode(info.markdownView) !== "normal") ||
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
		const multiline = docText.slice(sel.from, sel.to).includes("\n");
		const check = validateConnectRange(
			docText,
			{ from: sel.from, to: sel.to },
			{
				isBox: !multiline && isBoxStyle(defaultStyle),
				extraExcluded: rangeWithinExcludedContext(sel.from, sel.to, view.state)
			}
		);
		if (!check.ok) {
			existingToolbar?.hideAll();
			this.recordDiagnosticEvent("syncToolbar:invalid", view);
			return;
		}

		const toolbar = this.ensureToolbarForView(view);
		toolbar?.showIdlePill(view, sel.from, sel.to, multiline, !multiline || !isBoxStyle(defaultStyle));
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
		const info = this.resolveViewInfo(view);
		const originMode = info.markdownView ? this.getInteractionMode(info.markdownView) : "normal";
		const style = resolveDefaultConnectStyle(this.getSettings());
		const excluded = from < to ? rangeWithinExcludedContext(from, to, view.state) : false;
		const res = this.machine.start({
			documentId,
			docText,
			from,
			to,
			isLivePreview: info.isLivePreview,
			style,
			sourceExcluded: excluded,
			originMode
		});

		if (!res.ok) {
			if (notifyOnFailure) {
				new Notice(res.message);
			}
			return;
		}

		// Verify anchor_select ownership & mutation guard BEFORE exposing dock or mutating selection
		const ownRes = this.applyOwnershipToEditorView(view, "anchor_select");
		if (!ownRes.ok) {
			this.machine.cancel("ownership-failed");
			if (info.markdownView) {
				this.syncLeafOwnership(info.markdownView, { desiredMode: originMode });
			} else if (originMode === "normal" && (ownRes.verifiedOwnership !== "normal" || ownRes.guardInstalled)) {
				this.applyOwnershipToEditorView(view, "normal");
			}
			this.controllerCallbacks.onInteractionModeChanged?.();
			new Notice("Could not start Connect Mode: editor protection could not be verified.");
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
		this.activeOperationMarkdownView = info.markdownView;

		// Collapse selection cleanly to end of source and apply highlight without forcing scroll jump
		try {
			view.dispatch({
				selection: { anchor: to, head: to },
				effects: setConnectHighlightEffect.of({ from, to })
			});
		} catch {
			this.cancel("ownership-failed", false);
			new Notice("Could not start Connect Mode: selection update failed.");
			return;
		}

		if (info.markdownView) {
			this.syncLeafOwnership(info.markdownView);
			this.controllerCallbacks.onInteractionModeChanged?.();
		}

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

	private commitOnActiveView(notifySuccess: boolean, fromPendingReadWait = false): void {
		const view = this.activeView;
		const state = this.machine.getState();
		if (!view || state.status !== "source_selected") return;
		if (this.committingSessions.has(state.sessionId)) return;

		if (!fromPendingReadWait) {
			this.diagCounters.toolbarTapCount += 1;
			this.diagCounters.lastEvent = "toolbar:commit";
		}

		const tracker = this.externalValidationBySession.get(state.sessionId);
		if (tracker) {
			if (tracker.conflictDetected || tracker.validationFailed || tracker.expired) {
				const reason = tracker.conflictReason ?? "source-modified";
				this.clearExternalValidationTracker(state.sessionId);
				this.cancel(reason, true);
				return;
			}
			if (tracker.activeReadTokens.size > 0) {
				const infoCheck = this.resolveViewInfo(view);
				if (!infoCheck.markdownView || !infoCheck.documentId || !infoCheck.isLivePreview) {
					this.clearExternalValidationTracker(state.sessionId);
					this.cancel("left-live-preview", true);
					return;
				}
				const timeoutMs = this.getExternalValidationWaitTimeoutMs();
				const deadlineAt = this.nowMs() + timeoutMs;
				const sid = state.sessionId;
				const timerId =
					typeof window !== "undefined" && typeof window.setTimeout === "function"
						? window.setTimeout(() => this.handleExternalValidationTimeout(sid), timeoutMs)
						: null;
				this.committingSessions.add(sid);
				tracker.waitingCommit = {
					kind: "connect",
					notifySuccess,
					view,
					documentId: infoCheck.documentId,
					expectedDocRef: view.state.doc,
					wavesWaited: 0,
					deadlineAt,
					timerId
				};
				return;
			}
		}

		this.clearDebounceTimerForView(view);

		const info = this.resolveViewInfo(view);
		if (!info.markdownView || !info.documentId || !info.isLivePreview) {
			this.cancel("left-live-preview", true);
			return;
		}

		const sel = view.state.selection.main;
		const docRef = view.state.doc;
		const docText = docRef.toString();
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
			defaultLabelOrientation: getDefaultOrientationForStyle(state.style, this.getSettings()),
			identity: {
				expectedCm: view,
				expectedDocumentId: info.documentId,
				getDocumentId: () =>
					info.markdownView ? this.getMarkdownDocId(info.markdownView) : null,
				expectedDocRef: docRef,
				expectedDocText: docText,
				requireNotComposing: true
			}
		});

		if (!result.ok) {
			const outcomeMeta = result.mutationOutcome
				? this.buildMutationDiagnosticMeta(result.mutationOutcome, "connect", state.sessionId)
				: undefined;
			if (result.cancelled) {
				const opMdView = this.activeOperationMarkdownView ?? info.markdownView;
				this.clearExternalValidationTracker(state.sessionId);
				if (result.reason === "mutation-indeterminate") {
					this.recordDiagnosticEvent("commit:indeterminate", view, outcomeMeta);
				}
				this.clearHighlight(view);
				this.activeView = null;
				this.activeOperationMarkdownView = null;
				this.hideAllToolbars();
				if (opMdView) {
					this.syncLeafOwnership(opMdView);
					this.controllerCallbacks.onInteractionModeChanged?.();
				}
				if (result.reason === "mutation-indeterminate") {
					this.evaluateDiagnosticsForEditor(view);
				}
			} else {
				if (outcomeMeta) {
					this.recordDiagnosticEvent("commit:not-committed", view, outcomeMeta);
				}
				this.syncToolbarForView(view);
			}
			new Notice(result.message);
			return;
		}

		if (result.mutationOutcome?.threw) {
			this.recordDiagnosticEvent(
				"commit:committed-with-dispatch-error",
				view,
				this.buildMutationDiagnosticMeta(result.mutationOutcome, "connect", state.sessionId)
			);
		}
		this.clearExternalValidationTracker(state.sessionId);
		const opMdView = this.activeOperationMarkdownView ?? info.markdownView;
		this.clearHighlight(view);
		this.activeView = null;
		this.activeOperationMarkdownView = null;
		this.hideAllToolbars();
		const transition = opMdView
			? this.syncLeafOwnership(opMdView)
			: this.applyOwnershipToEditorView(view, "normal");
		this.controllerCallbacks.onInteractionModeChanged?.();
		this.onArrowInserted({ id: result.arrowId, isBox: result.isBox });
		this.evaluateDiagnosticsForEditor(view);
		if (!transition.ok && transition.connected) {
			new Notice(
				`Connected arrow: ${result.arrowId} (note updated; editor mode restore pending recovery)`
			);
		} else if (result.mutationOutcome?.threw) {
			new Notice(`Connected arrow: ${result.arrowId} (note updated; host dispatch reported an error)`);
		} else if (notifySuccess) {
			new Notice(`Connected arrow: ${result.arrowId}`);
		}
	}

	private commitReconnectOnActiveView(notifySuccess: boolean, fromPendingReadWait = false): void {
		const view = this.activeView;
		const state = this.machine.getState();
		if (!view || state.status !== "reconnecting") return;
		if (this.committingSessions.has(state.sessionId)) return;

		if (!fromPendingReadWait) {
			this.diagCounters.toolbarTapCount += 1;
			this.diagCounters.lastEvent = "toolbar:reconnect-commit";
		}

		const tracker = this.externalValidationBySession.get(state.sessionId);
		if (tracker) {
			if (tracker.conflictDetected || tracker.validationFailed || tracker.expired) {
				const reason = tracker.conflictReason ?? "source-modified";
				this.clearExternalValidationTracker(state.sessionId);
				this.cancel(reason, true);
				return;
			}
			if (tracker.activeReadTokens.size > 0) {
				const infoCheck = this.resolveViewInfo(view);
				if (!infoCheck.markdownView || !infoCheck.documentId || !infoCheck.isLivePreview) {
					this.clearExternalValidationTracker(state.sessionId);
					this.cancel("left-live-preview", true);
					return;
				}
				const timeoutMs = this.getExternalValidationWaitTimeoutMs();
				const deadlineAt = this.nowMs() + timeoutMs;
				const sid = state.sessionId;
				const timerId =
					typeof window !== "undefined" && typeof window.setTimeout === "function"
						? window.setTimeout(() => this.handleExternalValidationTimeout(sid), timeoutMs)
						: null;
				this.committingSessions.add(sid);
				tracker.waitingCommit = {
					kind: "reconnect",
					notifySuccess,
					view,
					documentId: infoCheck.documentId,
					expectedDocRef: view.state.doc,
					wavesWaited: 0,
					deadlineAt,
					timerId
				};
				return;
			}
		}

		this.clearDebounceTimerForView(view);
		const info = this.resolveViewInfo(view);
		if (!info.markdownView || !info.documentId || !info.isLivePreview) {
			this.cancel("left-live-preview", true);
			return;
		}

		const sel = view.state.selection.main;
		const docRef = view.state.doc;
		const docText = docRef.toString();
		const targetExcluded =
			sel.from < sel.to ? rangeWithinExcludedContext(sel.from, sel.to, view.state) : false;
		const defaultStyle = resolveDefaultConnectStyle(this.getSettings());

		this.machine.updateReconnectTargetSelection({
			documentId: info.documentId,
			docText,
			from: sel.from,
			to: sel.to,
			isLivePreview: info.isLivePreview,
			targetExcluded
		});

		const liveState = this.machine.getState();
		const expectedRev =
			liveState.status === "reconnecting" ? liveState.docRevision : undefined;

		const result = executeReconnectCommit(this.machine, info.markdownView.editor, {
			documentId: info.documentId,
			docText,
			isLivePreview: info.isLivePreview,
			targetFrom: sel.from,
			targetTo: sel.to,
			expectedRevision: expectedRev,
			targetExcluded,
			identity: {
				expectedCm: view,
				expectedDocumentId: info.documentId,
				getDocumentId: () =>
					info.markdownView ? this.getMarkdownDocId(info.markdownView) : null,
				expectedDocRef: docRef,
				expectedDocText: docText,
				requireNotComposing: true
			},
			styleFallback: {
				arrowType: state.isBox ? "margin,box" : "margin",
				color: defaultStyle.color,
				boxColor: defaultStyle.boxColor,
				lineStyle: defaultStyle.lineStyle,
				arrowhead: defaultStyle.arrowhead,
				labelOrientation: defaultStyle.labelOrientation,
				defaultLabelOrientation: getDefaultOrientationForStyle(defaultStyle, this.getSettings())
			}
		});

		if (!result.ok) {
			const outcomeMeta = result.mutationOutcome
				? this.buildMutationDiagnosticMeta(result.mutationOutcome, "reconnect", state.sessionId)
				: undefined;
			if (result.cancelled) {
				const opMdView = this.activeOperationMarkdownView ?? info.markdownView;
				this.clearExternalValidationTracker(state.sessionId);
				if (result.reason === "mutation-indeterminate") {
					this.recordDiagnosticEvent("reconnect-commit:indeterminate", view, outcomeMeta);
				}
				this.syncExternalOverlaySelection(null, null);
				this.activeView = null;
				this.activeOperationMarkdownView = null;
				this.hideAllToolbars();
				if (opMdView) {
					this.syncLeafOwnership(opMdView);
					this.controllerCallbacks.onInteractionModeChanged?.();
				}
				if (result.reason === "mutation-indeterminate") {
					this.evaluateDiagnosticsForEditor(view);
				}
			} else {
				if (outcomeMeta) {
					this.recordDiagnosticEvent("reconnect-commit:not-committed", view, outcomeMeta);
				}
				this.syncToolbarForView(view);
			}
			new Notice(result.message);
			return;
		}

		if (result.mutationOutcome?.threw) {
			this.recordDiagnosticEvent(
				"reconnect-commit:committed-with-dispatch-error",
				view,
				this.buildMutationDiagnosticMeta(result.mutationOutcome, "reconnect", state.sessionId)
			);
		}
		this.clearExternalValidationTracker(state.sessionId);
		const opMdView = this.activeOperationMarkdownView ?? info.markdownView;
		this.evaluateDiagnosticsForEditor(view);
		this.syncExternalOverlaySelection(null, null);
		this.activeView = null;
		this.activeSelectedMarkdownView = null;
		this.activeOperationMarkdownView = null;
		this.hideAllToolbars();
		const transition = opMdView
			? this.syncLeafOwnership(opMdView)
			: this.applyOwnershipToEditorView(view, "normal");
		this.controllerCallbacks.onInteractionModeChanged?.();

		if (!transition.ok && transition.connected) {
			const actionLabel =
				result.mode === "attach-missing"
					? `Attached endpoint for "${result.arrowId}"`
					: result.mode === "reselect-unclosed-box"
						? `Repaired box "${result.arrowId}"`
						: `Reconnected ${result.role} of "${result.arrowId}"`;
			new Notice(`${actionLabel} (note updated; editor mode restore pending recovery)`);
		} else if (result.mutationOutcome?.threw) {
			const actionLabel =
				result.mode === "attach-missing"
					? `Attached endpoint for "${result.arrowId}"`
					: result.mode === "reselect-unclosed-box"
						? `Repaired box "${result.arrowId}"`
						: `Reconnected ${result.role} of "${result.arrowId}"`;
			new Notice(`${actionLabel} (note updated; host dispatch reported an error)`);
		} else if (notifySuccess) {
			const msg =
				result.mode === "attach-missing"
					? `Attached endpoint for "${result.arrowId}"`
					: result.mode === "reselect-unclosed-box"
						? `Repaired box "${result.arrowId}"`
						: `Reconnected ${result.role} of "${result.arrowId}"`;
			new Notice(msg);
		}
	}

	// ========================================================================
	// Phase 2: Hybrid Selection, Navigation, Reconnect & Group/Branch Management
	// ========================================================================

	clearSelectionState(): void {
		const prevMdView = this.activeSelectedMarkdownView;
		if (this.machine.getState().status === "selected") {
			this.machine.cancel("user-cancel");
		}
		this.activeSelectedMarkdownView = null;
		this.syncExternalOverlaySelection(null, null);
		this.hideAllToolbars();
		if (prevMdView) {
			this.syncLeafOwnership(prevMdView);
		}
	}

	handleOverlaySelection(
		matches: Array<{ arrowId: string; branchIndex: number | null }>,
		clientX: number,
		clientY: number,
		viewOverride?: MarkdownView | null
	): void {
		if (this.isDestroyed || matches.length === 0) return;
		const state = this.machine.getState();
		if (state.status === "source_selected" || state.status === "reconnecting") {
			return;
		}

		const mdView = viewOverride ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!mdView || this.getEffectiveOwnership(mdView) !== "connection_browse") return;

		const applyPick = (pick: { arrowId: string; branchIndex: number | null }) => {
			if (
				state.status === "selected" &&
				state.arrowId === pick.arrowId &&
				state.branchOrdinal === pick.branchIndex
			) {
				this.clearSelectionState();
				return;
			}
			this.selectConnectionInView(mdView, pick.arrowId, pick.branchIndex);
		};

		if (matches.length === 1) {
			applyPick(matches[0]);
			return;
		}

		// Overlapping paths -> native Obsidian Menu disambiguation
		const docText = this.getMarkdownViewText(mdView);
		const report = this.resolveSnapshotForMdView(mdView, docText).diagnosticsReport;

		const menu = new Menu();
		for (const candidate of matches) {
			const group = report.groups.find((g) => g.arrowId === candidate.arrowId);
			const endCount = group?.ends.length ?? 0;
			const label = group?.start?.data.label;
			const branchText =
				endCount > 1 && candidate.branchIndex !== null
					? ` · Branch ${candidate.branchIndex + 1}/${endCount}`
					: "";
			const labelText = label ? ` ("${label}")` : "";
			menu.addItem((item) => {
				item.setTitle(`${candidate.arrowId}${branchText}${labelText}`).onClick(() => {
					applyPick(candidate);
				});
			});
		}
		menu.showAtPosition({ x: clientX, y: clientY });
	}

	handleDotSelect(
		detail: {
			arrowId: string;
			role: "start" | "end";
			branchOrdinal: number | null;
			clientX: number;
			clientY: number;
		},
		viewOverride?: MarkdownView | null
	): void {
		if (this.isDestroyed) return;
		const state = this.machine.getState();
		if (state.status === "source_selected" || state.status === "reconnecting") {
			return;
		}
		const mdView = viewOverride ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!mdView || this.getEffectiveOwnership(mdView) !== "connection_browse") return;

		if (
			state.status === "selected" &&
			state.arrowId === detail.arrowId &&
			state.branchOrdinal === detail.branchOrdinal
		) {
			this.clearSelectionState();
			return;
		}

		this.selectConnectionInView(
			mdView,
			detail.arrowId,
			detail.role === "start" ? null : detail.branchOrdinal
		);
	}

	getInspectorPick(view: MarkdownView) {
		const selected = this.machine.getState();
		if (this.activeSelectedMarkdownView !== view || selected.status !== "selected" ||
			selected.documentId !== this.getMarkdownDocId(view)) return null;
		return {id:selected.arrowId, ordinal:selected.branchOrdinal};
	}

	selectConnectionInView(
		mdView: MarkdownView,
		arrowId: string,
		branchOrdinal: number | null
	): boolean {
		const documentId = this.getMarkdownDocId(mdView);
		const docText = this.getMarkdownViewText(mdView);
		const isReadingView = mdView.getMode() === "preview";
		const res = this.machine.selectConnection({
			documentId,
			docText,
			arrowId,
			branchOrdinal,
			isReadingView
		});
		if (!res.ok) {
			new Notice(res.message);
			return false;
		}

		this.activeSelectedMarkdownView = mdView;
		this.activeView =
			((mdView.editor as unknown as { cm?: EditorView } | undefined)?.cm) ?? null;
		this.syncExternalOverlaySelection(arrowId, null);
		this.controllerCallbacks.onInspectorPick?.(mdView,arrowId,branchOrdinal);

		const host = isReadingView
			? (mdView.containerEl.querySelector(".markdown-reading-view") as HTMLElement | null) ??
				(mdView.containerEl.querySelector(".markdown-preview-view") as HTMLElement | null) ??
				mdView.containerEl
			: this.activeView
				? this.findHostForView(this.activeView)
				: (mdView.containerEl.querySelector(".markdown-source-view") as HTMLElement | null);
		if (host) {
			const toolbar = this.ensureToolbarForContainer(host, isReadingView ? null : this.activeView);
			toolbar?.showSelectedDock(res.session);
		}
		return true;
	}

	handleSelectAtCursorCommand(editor: Editor): void {
		const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!mdView) return;
		const docText = editor.getValue();
		const offset = editor.posToOffset(editor.getCursor());
		const cm = (editor as unknown as { cm?: EditorView }).cm;
		const cachedSnap =
			cm?.state && cm.state.doc.toString() === docText
				? getCachedLivePreviewScan(cm.state)?.snapshot
				: undefined;
		const ids = findAllArrowIdsAtOffset(docText, offset, cachedSnap);
		if (ids.length === 0) {
			new Notice("No arrow found at cursor.");
			return;
		}
		if (ids.length === 1) {
			this.selectConnectionInView(mdView, ids[0], null);
			return;
		}
		const menu = new Menu();
		for (const id of ids) {
			menu.addItem((item) => {
				item.setTitle(`Select arrow: ${id}`).onClick(() => {
					this.selectConnectionInView(mdView, id, null);
				});
			});
		}
		const coords = cm?.coordsAtPos(offset);
		menu.showAtPosition({ x: coords?.left ?? 160, y: coords?.bottom ?? 160 });
	}

	handleReconnectCommand(editor: Editor, role: "source" | "target"): void {
		const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
		const cm = (editor as unknown as { cm?: EditorView }).cm;
		if (!mdView || !cm) {
			new Notice("Reconnect is only available in Live Preview.");
			return;
		}
		const state = this.machine.getState();
		if (state.status === "selected") {
			if (role === "source") {
				this.handleMoveSourceSelected();
			} else {
				this.handleMoveTargetSelected();
			}
			return;
		}
		const docText = editor.getValue();
		const offset = editor.posToOffset(editor.getCursor());
		const cachedSnap =
			cm.state && cm.state.doc.toString() === docText
				? getCachedLivePreviewScan(cm.state)?.snapshot
				: undefined;
		const ids = findAllArrowIdsAtOffset(docText, offset, cachedSnap);
		if (ids.length === 0) {
			new Notice("Place cursor inside or select an arrow first.");
			return;
		}
		if (ids.length === 1) {
			if (this.selectConnectionInView(mdView, ids[0], null)) {
				if (role === "source") {
					this.handleMoveSourceSelected();
				} else {
					this.handleMoveTargetSelected();
				}
			}
			return;
		}
		const menu = new Menu();
		for (const id of ids) {
			menu.addItem((item) => {
				item.setTitle(`Reconnect ${role}: ${id}`).onClick(() => {
					if (this.selectConnectionInView(mdView, id, null)) {
						if (role === "source") {
							this.handleMoveSourceSelected();
						} else {
							this.handleMoveTargetSelected();
						}
					}
				});
			});
		}
		const coords = cm.coordsAtPos(offset);
		menu.showAtPosition({ x: coords?.left ?? 160, y: coords?.bottom ?? 160 });
	}

	handleJumpSelected(): void {
		const state = this.machine.getState();
		if (state.status !== "selected") return;
		const offset = this.machine.nextJumpOffset();
		if (offset === null) return;

		const mdView =
			this.activeSelectedMarkdownView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!mdView) return;

		if (state.isReadingView) {
			const previewView = mdView.containerEl.querySelector(".markdown-preview-view");
			if (previewView instanceof HTMLElement) {
				const stops = Array.from(
					previewView.querySelectorAll(`[data-arrow-id="${state.arrowId}"].${"arrow-identifier-prettified-circle"}, [data-arrow-id="${state.arrowId}"].arrow-box`)
				);
				if (stops.length > 0) {
					const idx = state.jumpCursor % stops.length;
					const el = stops[idx];
					if (el instanceof HTMLElement) {
						el.scrollIntoView({ behavior: "smooth", block: "center" });
						return;
					}
				}
			}
		}

		const cm = (mdView.editor as unknown as { cm?: EditorView })?.cm ?? this.activeView;
		if (cm) {
			const clamped = Math.max(0, Math.min(offset, cm.state.doc.length));
			cm.dispatch({
				selection: { anchor: clamped, head: clamped },
				effects: EditorView.scrollIntoView(clamped, { y: "center" })
			});
		}
	}

	handleMoveSourceSelected(): void {
		const state = this.machine.getState();
		if (state.status !== "selected") return;
		this.enterReconnectFlow(state.arrowId, "source", null);
	}

	handleMoveTargetSelected(): void {
		const state = this.machine.getState();
		if (state.status !== "selected") return;
		const mdView =
			this.activeSelectedMarkdownView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!mdView) return;
		const docText = this.getMarkdownViewText(mdView);
		const documentId = this.getMarkdownDocId(mdView);
		const liveSnap = this.resolveSnapshotForMdView(mdView, docText);
		const resolved = resolveGroupBranchRefs(docText, state.arrowId, documentId, 0, {
			tokens: liveSnap.tokens,
			blockInfo: liveSnap.blockInfo,
			snapshot: liveSnap
		});
		if (!resolved.group || !resolved.valid || resolved.branches.length === 0) {
			new Notice(`Cannot move target: repair "${state.arrowId}" structure first.`);
			return;
		}

		if (state.branchOrdinal !== null) {
			// Guardrail #2: verify live branchRef before entering reconnect
			const candidateRef = state.branchRef ?? resolved.branches[state.branchOrdinal];
			if (
				!candidateRef ||
				!validateBranchRefAgainstDoc(docText, candidateRef, {
					tokens: liveSnap.tokens,
					blockInfo: liveSnap.blockInfo,
					snapshot: liveSnap
				}).valid
			) {
				new Notice("Selected branch is stale; re-select the target.");
				this.selectConnectionInView(mdView, state.arrowId, null);
				return;
			}
			this.enterReconnectFlow(state.arrowId, "target", candidateRef.branchOrdinal);
			return;
		}

		if (resolved.branches.length === 1) {
			this.enterReconnectFlow(state.arrowId, "target", 0);
			return;
		}

		// Guardrail #3: never guess target when branchOrdinal === null on multi-target arrow
		const menu = new Menu();
		resolved.branches.forEach((b, idx) => {
			const snippet = this.describeBranchSnippet(docText, b);
			menu.addItem((item) => {
				item.setTitle(`Move Target ${idx + 1}: ${snippet}`).onClick(() => {
					this.enterReconnectFlow(state.arrowId, "target", idx);
				});
			});
		});
		menu.showAtPosition({ x: 180, y: 180 });
	}

	private enterReconnectFlow(
		arrowId: string,
		role: "source" | "target",
		branchOrdinal: number | null,
		mode: ReconnectMode = "reconnect-endpoint",
		unclosedToken: TokenAnchorSnapshot | null = null
	): boolean {
		const mdView =
			this.activeSelectedMarkdownView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		const cm = (mdView?.editor as unknown as { cm?: EditorView } | undefined)?.cm;
		if (!mdView || !cm) {
			new Notice("Switch to Live Preview mode to reconnect endpoints.");
			return false;
		}
		const info = this.resolveViewInfo(cm);
		if (!info.isLivePreview || !info.documentId) {
			new Notice("Switch to Live Preview mode to reconnect endpoints.");
			return false;
		}

		const docText = cm.state.doc.toString();
		const originMode = this.getInteractionMode(mdView);
		const started = this.machine.startReconnect({
			documentId: info.documentId,
			docText,
			arrowId,
			role,
			branchOrdinal,
			mode,
			unclosedToken,
			isLivePreview: info.isLivePreview,
			originMode
		});
		if (!started.ok) {
			new Notice(started.message);
			return false;
		}

		// Verify anchor_select ownership & mutation guard BEFORE activating reconnect session
		const ownRes = this.applyOwnershipToEditorView(cm, "anchor_select");
		if (!ownRes.ok) {
			this.machine.cancel("ownership-failed");
			this.syncLeafOwnership(mdView, { desiredMode: originMode });
			this.controllerCallbacks.onInteractionModeChanged?.();
			new Notice("Could not start Reconnect: editor protection could not be verified.");
			return false;
		}

		this.activeView = cm;
		this.activeSelectedMarkdownView = mdView;
		this.activeOperationMarkdownView = mdView;
		this.syncExternalOverlaySelection(arrowId, role === "target" ? branchOrdinal : null);
		this.syncLeafOwnership(mdView);
		this.controllerCallbacks.onInteractionModeChanged?.();
		const toolbar = this.ensureToolbarForView(cm);
		toolbar?.showReconnectDock(started.session);
		return true;
	}

	startAttachMissing(
		mdView: MarkdownView,
		params: {
			arrowId: string;
			role: "source" | "target";
			mode?: ReconnectMode;
			unclosedToken?: TokenAnchorSnapshot | null;
		}
	): boolean {
		this.activeSelectedMarkdownView = mdView;
		return this.enterReconnectFlow(
			params.arrowId,
			params.role,
			null,
			params.mode ?? "attach-missing",
			params.unclosedToken ?? null
		);
	}

	handleEditSelected(): void {
		const state = this.machine.getState();
		if (state.status !== "selected") return;
		const mdView =
			this.activeSelectedMarkdownView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!mdView || mdView.getMode() !== "source") {
			new Notice("Switch to Live Preview mode to edit arrows.");
			return;
		}
		const arrowId = state.arrowId;
		this.clearSelectionState();
		this.controllerCallbacks.onEditArrow?.(arrowId, mdView.editor);
	}

	handleDeleteSelected(): void {
		const state = this.machine.getState();
		if (state.status !== "selected") return;
		const mdView =
			this.activeSelectedMarkdownView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!mdView || mdView.getMode() !== "source") {
			new Notice("Switch to Live Preview mode to delete arrows.");
			return;
		}

		const capturedRev = captureAuthoritativeEditorRevision(mdView.editor, mdView);
		const docText = capturedRev.docText;
		const documentId = capturedRev.documentId ?? this.getMarkdownDocId(mdView);
		if (!documentId || documentId !== state.documentId) {
			this.clearSelectionState();
			return;
		}
		const liveSnap = this.resolveSnapshotForMdView(mdView, docText);
		const resolved = resolveGroupBranchRefs(docText, state.arrowId, documentId, 0, {
			tokens: liveSnap.tokens,
			blockInfo: liveSnap.blockInfo,
			snapshot: liveSnap
		});
		if (!resolved.group || !resolved.group.start) {
			this.clearSelectionState();
			return;
		}
		const sameAnchor = (a: TokenAnchorSnapshot | null, b: TokenAnchorSnapshot | null): boolean =>
			a === null
				? b === null
				: b !== null && a.from === b.from && a.to === b.to && a.raw === b.raw;
		const liveStartClose = resolved.group.startClose
			? toTokenAnchorSnapshot(resolved.group.startClose)
			: null;
		const sourceIntentOk =
			sameAnchor(state.sourceToken, toTokenAnchorSnapshot(resolved.group.start)) &&
			sameAnchor(state.sourceCloseToken, liveStartClose);
		const branchIntentOk =
			state.branchRef === null
				? resolved.group.ends.length === state.targetTokens.length &&
					state.targetTokens.every((t, idx) => {
						const live = resolved.group!.ends[idx];
						const liveClose = live.close ? toTokenAnchorSnapshot(live.close) : null;
						return (
							sameAnchor(t.open, toTokenAnchorSnapshot(live.open)) &&
							sameAnchor(t.close, liveClose)
						);
					})
				: resolved.valid &&
					resolved.branches.some(
						(b) =>
							sameAnchor(b.endOpen, state.branchRef!.endOpen) &&
							sameAnchor(b.endClose, state.branchRef!.endClose)
					);
		if (!sourceIntentOk || !branchIntentOk) {
			this.clearSelectionState();
			return;
		}

		// Last-Branch Rule: N <= 1 deletes whole 1-to-1 connection cleanly
		const cmView = (capturedRev.cm as EditorView | null) ?? null;
		const deleteIdentity: AtomicMutationIdentityCheck = {
			...(cmView ? { expectedCm: cmView } : {}),
			expectedDocumentId: documentId,
			getDocumentId: () => this.getMarkdownDocId(mdView),
			...(capturedRev.docRef !== null && capturedRev.docRef !== undefined
				? { expectedDocRef: capturedRev.docRef }
				: {}),
			expectedDocText: docText,
			requireNotComposing: true
		};
		const buildDeleteMeta = (outcome: AtomicMutationOutcome): ConnectDiagnosticEventMetadata =>
			this.buildMutationDiagnosticMeta(outcome, "delete");
		if (resolved.group.ends.length <= 1) {
			const changes = buildDeleteArrowChanges(docText, state.arrowId, {
				precomputedSnapshot: liveSnap
			});
			if (changes.length > 0) {
				const outcome = applyAtomicTextChangesWithOutcome(mdView.editor, changes, deleteIdentity);
				if (outcome.status === "COMMITTED") {
					if (outcome.threw) {
						this.recordDiagnosticEvent("delete-arrow:committed-with-dispatch-error", cmView, buildDeleteMeta(outcome));
					}
					this.clearSelectionState();
					this.refreshActiveDiagnosticsNow();
					new Notice(`Deleted arrow group: ${state.arrowId}`);
				} else if (outcome.status === "INDETERMINATE") {
					this.recordDiagnosticEvent("delete-arrow:indeterminate", cmView, buildDeleteMeta(outcome));
					this.clearSelectionState();
					this.refreshActiveDiagnosticsNow();
					new Notice(
						`Delete outcome for "${state.arrowId}" could not be verified; please review the note.`
					);
				} else if (
					outcome.reason === "stale-revision" ||
					outcome.reason === "authoritative-identity-changed" ||
					outcome.reason === "ime-composing"
				) {
					this.recordDiagnosticEvent("delete-arrow:not-committed", cmView, buildDeleteMeta(outcome));
					if (outcome.reason !== "ime-composing") {
						this.clearSelectionState();
					}
					new Notice(
						outcome.reason === "ime-composing"
							? "Finish IME composition before deleting arrow."
							: `Note changed before deleting arrow "${state.arrowId}"; cancelled cleanly.`
					);
				} else {
					this.recordDiagnosticEvent("delete-arrow:not-committed", cmView, buildDeleteMeta(outcome));
					new Notice(`Cannot delete arrow "${state.arrowId}": atomic editor transaction unavailable.`);
				}
			}
			return;
		}

		const performDeleteBranch = (ref: SnapshotBranchRef) => {
			const revCheck = isCapturedRevisionCurrent(mdView.editor, capturedRev, false);
			if (!revCheck.ok) {
				if (revCheck.reason !== "ime-composing") {
					this.clearSelectionState();
				}
				new Notice(
					revCheck.reason === "ime-composing"
						? "Finish IME composition before deleting branch."
						: `Note changed while delete menu was open; branch delete of "${ref.arrowId}" cancelled cleanly.`
				);
				return;
			}
			const built = buildDeleteBranchChanges(docText, ref, liveSnap);
			if (!built.ok || !built.changes) {
				new Notice(built.message ?? "Cannot delete branch: selection is stale.");
				this.clearSelectionState();
				return;
			}
			const outcome = applyAtomicTextChangesWithOutcome(mdView.editor, built.changes, deleteIdentity);
			if (outcome.status === "COMMITTED") {
				if (outcome.threw) {
					this.recordDiagnosticEvent("delete-branch:committed-with-dispatch-error", cmView, buildDeleteMeta(outcome));
				}
				this.refreshActiveDiagnosticsNow();
				if (built.scope === "group") {
					this.clearSelectionState();
					new Notice(`Deleted arrow group: ${ref.arrowId}`);
				} else {
					this.selectConnectionInView(mdView, ref.arrowId, null);
					new Notice(`Deleted Target ${ref.branchOrdinal + 1} of "${ref.arrowId}"`);
				}
			} else if (outcome.status === "INDETERMINATE") {
				this.recordDiagnosticEvent("delete-branch:indeterminate", cmView, buildDeleteMeta(outcome));
				this.clearSelectionState();
				this.refreshActiveDiagnosticsNow();
				new Notice(
					`Branch delete outcome for "${ref.arrowId}" could not be verified; please review the note.`
				);
			} else if (
				outcome.reason === "stale-revision" ||
				outcome.reason === "authoritative-identity-changed" ||
				outcome.reason === "ime-composing"
			) {
				this.recordDiagnosticEvent("delete-branch:not-committed", cmView, buildDeleteMeta(outcome));
				if (outcome.reason !== "ime-composing") {
					this.clearSelectionState();
				}
				new Notice(
					outcome.reason === "ime-composing"
						? "Finish IME composition before deleting branch."
						: `Note changed before deleting branch of "${ref.arrowId}"; cancelled cleanly.`
				);
			} else {
				this.recordDiagnosticEvent("delete-branch:not-committed", cmView, buildDeleteMeta(outcome));
				new Notice("Cannot delete branch: atomic editor transaction unavailable.");
			}
		};

		const performDeleteGroup = () => {
			const revCheck = isCapturedRevisionCurrent(mdView.editor, capturedRev, false);
			if (!revCheck.ok) {
				if (revCheck.reason !== "ime-composing") {
					this.clearSelectionState();
				}
				new Notice(
					revCheck.reason === "ime-composing"
						? "Finish IME composition before deleting arrow group."
						: `Note changed while delete menu was open; delete of "${state.arrowId}" cancelled cleanly.`
				);
				return;
			}
			const changes = buildDeleteArrowChanges(docText, state.arrowId, {
				precomputedSnapshot: liveSnap
			});
			if (changes.length > 0) {
				const outcome = applyAtomicTextChangesWithOutcome(mdView.editor, changes, deleteIdentity);
				if (outcome.status === "COMMITTED") {
					if (outcome.threw) {
						this.recordDiagnosticEvent("delete-arrow:committed-with-dispatch-error", cmView, buildDeleteMeta(outcome));
					}
					this.clearSelectionState();
					this.refreshActiveDiagnosticsNow();
					new Notice(`Deleted entire arrow group: ${state.arrowId}`);
				} else if (outcome.status === "INDETERMINATE") {
					this.recordDiagnosticEvent("delete-arrow:indeterminate", cmView, buildDeleteMeta(outcome));
					this.clearSelectionState();
					this.refreshActiveDiagnosticsNow();
					new Notice(
						`Delete outcome for "${state.arrowId}" could not be verified; please review the note.`
					);
				} else if (
					outcome.reason === "stale-revision" ||
					outcome.reason === "authoritative-identity-changed" ||
					outcome.reason === "ime-composing"
				) {
					this.recordDiagnosticEvent("delete-arrow:not-committed", cmView, buildDeleteMeta(outcome));
					if (outcome.reason !== "ime-composing") {
						this.clearSelectionState();
					}
					new Notice(
						outcome.reason === "ime-composing"
							? "Finish IME composition before deleting arrow group."
							: `Note changed before deleting arrow group "${state.arrowId}"; cancelled cleanly.`
					);
				} else {
					this.recordDiagnosticEvent("delete-arrow:not-committed", cmView, buildDeleteMeta(outcome));
					new Notice(`Cannot delete arrow group "${state.arrowId}": atomic editor transaction unavailable.`);
				}
			}
		};

		const menu = new Menu();
		if (state.branchOrdinal !== null && state.branchOrdinal < resolved.branches.length) {
			const ref = state.branchRef ?? resolved.branches[state.branchOrdinal];
			if (
				!ref ||
				!validateBranchRefAgainstDoc(docText, ref, {
					tokens: liveSnap.tokens,
					blockInfo: liveSnap.blockInfo,
					snapshot: liveSnap
				}).valid
			) {
				new Notice("Selected branch changed; re-select before deleting.");
				this.selectConnectionInView(mdView, state.arrowId, null);
				return;
			}
			menu.addItem((item) => {
				item
					.setTitle(
						`Delete This Target (${ref.branchOrdinal + 1} of ${resolved.group!.ends.length})`
					)
					.onClick(() => performDeleteBranch(ref));
			});
		} else {
			// Guardrail #3: branchOrdinal === null on N > 1 MUST offer explicit target list, never guess!
			resolved.branches.forEach((b, idx) => {
				const snippet = this.describeBranchSnippet(docText, b, liveSnap.blockInfo);
				menu.addItem((item) => {
					item.setTitle(`Delete Target ${idx + 1}: ${snippet}`).onClick(() =>
						performDeleteBranch(b)
					);
				});
			});
		}
		menu.addSeparator();
		menu.addItem((item) => {
			item
				.setTitle(`Delete Entire Group (${state.arrowId} — all ${resolved.group!.ends.length} targets)`)
				.onClick(() => performDeleteGroup());
		});
		menu.showAtPosition({ x: 180, y: 180 });
	}

	handleDiagnosticsRepairCommit(
		editor: Editor,
		action: GuidedRepairAction,
		capturedRevision?: CapturedEditorRevision,
		precomputedSnapshot?: DocumentAnalysisSnapshot
	): { ok: boolean; message: string; allocatedNewId?: string; stale?: boolean } {
		const rev = capturedRevision ?? captureAuthoritativeEditorRevision(editor);
		const revCheck = isCapturedRevisionCurrent(editor, rev, false);
		if (!revCheck.ok) {
			return {
				ok: false,
				stale: revCheck.reason !== "ime-composing",
				message:
					revCheck.reason === "ime-composing"
						? "Finish IME composition before applying repair."
						: "Note changed before applying repair; cancelled cleanly."
			};
		}
		const cm = (rev.cm as EditorView | null) ?? null;
		const lpCached = cm?.state ? getCachedLivePreviewScan(cm.state)?.snapshot : undefined;
		const repairSnap =
			precomputedSnapshot ??
			(lpCached && cm?.state?.doc === rev.docRef ? lpCached : undefined);
		const built = buildGuidedRepairChanges(rev.docText, action, repairSnap);
		if (!built.ok || !built.changes) {
			return {
				ok: false,
				message: built.message ?? "Cannot apply repair safely."
			};
		}
		const repairMeta = (outcome: AtomicMutationOutcome): ConnectDiagnosticEventMetadata =>
			this.buildMutationDiagnosticMeta(outcome, "repair");
		const outcome = applyAtomicTextChangesWithOutcome(editor, built.changes, {
			expectedCm: rev.cm ?? undefined,
			expectedDocumentId: rev.documentId,
			getDocumentId: rev.getDocumentId,
			expectedDocRef: rev.docRef ?? undefined,
			expectedDocText: rev.docText,
			requireNotComposing: true
		});
		if (outcome.status === "INDETERMINATE") {
			this.recordDiagnosticEvent("repair:indeterminate", cm, repairMeta(outcome));
			if (cm) {
				this.evaluateDiagnosticsForEditor(cm);
			} else {
				this.refreshActiveDiagnosticsNow();
			}
			return {
				ok: false,
				message:
					"Repair outcome could not be verified; operation stopped without retrying. Please review the note."
			};
		}
		if (outcome.status !== "COMMITTED") {
			this.recordDiagnosticEvent("repair:not-committed", cm, repairMeta(outcome));
			if (
				outcome.reason === "stale-revision" ||
				outcome.reason === "authoritative-identity-changed" ||
				outcome.reason === "ime-composing"
			) {
				return {
					ok: false,
					stale: outcome.reason !== "ime-composing",
					message:
						outcome.reason === "ime-composing"
							? "Finish IME composition before applying repair."
							: "Note changed before applying repair; cancelled cleanly."
				};
			}
			return {
				ok: false,
				message: "Cannot apply repair: atomic CM6 transaction unavailable."
			};
		}
		if (outcome.threw) {
			this.recordDiagnosticEvent("repair:committed-with-dispatch-error", cm, repairMeta(outcome));
		}
		if (cm) {
			this.evaluateDiagnosticsForEditor(cm);
		} else {
			this.refreshActiveDiagnosticsNow();
		}
		return {
			ok: true,
			message: built.scopePreview ?? "Repair applied.",
			allocatedNewId: built.allocatedNewId
		};
	}

	// ========================================================================
	// Phase 2: Two-Layer Passive Diagnostics Coordinator (Refinement E)
	// ========================================================================

	getStructuralReport(): StructuralDiagnosticsReport | null {
		return this.currentStructuralReport;
	}

	getVisibleDiagnosticsReport(): StructuralDiagnostic[] {
		return [...this.currentVisibleDiagnostics];
	}

	getDiagnosticsTelemetry(): PassiveDiagnosticsTelemetry {
		return { ...this.passiveTelemetry };
	}

	private scheduleDiagnosticsForView(view: EditorView, delayMs: number): void {
		const info = this.resolveViewInfo(view);
		const key = info.documentId ?? "__active__";
		const prev = this.diagnosticsTimers.get(key);
		if (prev !== undefined) {
			window.clearTimeout(prev);
		}
		const timerId = window.setTimeout(() => {
			this.diagnosticsTimers.delete(key);
			if (!this.isDestroyed && view.dom.isConnected) {
				this.evaluateDiagnosticsForEditor(view);
			}
		}, delayMs);
		this.diagnosticsTimers.set(key, timerId);
	}

	evaluateDiagnosticsForEditor(view: EditorView): StructuralDiagnostic[] {
		if (!view || !view.state || typeof view.state.doc?.toString !== "function") {
			return [];
		}
		const info = this.resolveViewInfo(view);
		const docId = info.documentId ?? "active";
		const docRef = view.state.doc;
		const docText = view.state.doc.toString();

		const existing = this.structuralCacheByDoc.get(docId);
		let report: StructuralDiagnosticsReport;

		if (existing && existing.docRef === docRef) {
			report = existing.report;
		} else {
			const cachedScan = getCachedLivePreviewScan(view.state);
			if (cachedScan) {
				this.passiveTelemetry.scanReuseHits += 1;
				this.passiveTelemetry.lastScanMs = cachedScan.scanMs;
				const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
				report = cachedScan.snapshot.diagnosticsReport;
				const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
				this.passiveTelemetry.lastDiagnosticsMs = Math.max(0, t1 - t0);
			} else {
				this.passiveTelemetry.scanFullRuns += 1;
				const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
				const snapshot = analyzeDocumentSnapshot(docText);
				const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
				report = snapshot.diagnosticsReport;
				this.passiveTelemetry.lastScanMs = Math.max(0, t1 - t0);
				this.passiveTelemetry.lastDiagnosticsMs = 0;
			}
			this.structuralCacheByDoc.set(docId, { docRef, docText, report });
		}

		this.activeDocumentDiagnosticsKey = docId;
		const sel = view.state.selection.main;
		return this.applyLayer2Filter(report, sel.from, sel.to, Boolean(view.hasFocus));
	}

	evaluateDiagnosticsForDocument(
		documentId: string,
		docText: string
	): StructuralDiagnostic[] {
		const existing = this.structuralCacheByDoc.get(documentId);
		let report: StructuralDiagnosticsReport;
		if (existing && existing.docText === docText) {
			report = existing.report;
		} else {
			this.passiveTelemetry.scanFullRuns += 1;
			const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
			const snapshot = analyzeDocumentSnapshot(docText);
			const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
			report = snapshot.diagnosticsReport;
			this.passiveTelemetry.lastScanMs = Math.max(0, t1 - t0);
			this.passiveTelemetry.lastDiagnosticsMs = 0;
			this.structuralCacheByDoc.set(documentId, {
				docRef: null,
				docText,
				report
			});
		}

		this.activeDocumentDiagnosticsKey = documentId;
		return this.applyLayer2Filter(report, 0, 0, false);
	}

	refreshVisibleDiagnosticsForView(view: EditorView, hasFocus: boolean): StructuralDiagnostic[] {
		if (!view || !view.state?.doc) {
			return [];
		}
		const info = this.resolveViewInfo(view);
		const docId = info.documentId ?? "active";
		const existing = this.structuralCacheByDoc.get(docId);
		if (!existing || existing.docRef !== view.state.doc) {
			return this.evaluateDiagnosticsForEditor(view);
		}
		this.activeDocumentDiagnosticsKey = docId;
		const sel = view.state.selection.main;
		return this.applyLayer2Filter(existing.report, sel.from, sel.to, hasFocus);
	}

	refreshActiveDiagnosticsNow(): void {
		if (this.isDestroyed) return;
		const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!mdView) {
			this.activeDocumentDiagnosticsKey = null;
			this.currentStructuralReport = null;
			this.currentVisibleDiagnostics = [];
			this.passiveTelemetry.structuralDiagnosticCount = 0;
			this.passiveTelemetry.visibleDiagnosticCount = 0;
			this.controllerCallbacks.onDiagnosticsChanged?.([], null);
			return;
		}

		const cm = (mdView.editor as unknown as { cm?: EditorView } | undefined)?.cm;
		if (cm && cm.state?.doc && mdView.getMode() === "source") {
			this.evaluateDiagnosticsForEditor(cm);
		} else {
			this.evaluateDiagnosticsForDocument(
				this.getMarkdownDocId(mdView),
				this.getMarkdownViewText(mdView)
			);
		}
	}

	private applyLayer2Filter(
		report: StructuralDiagnosticsReport,
		cursorFrom: number,
		cursorTo: number,
		hasFocus: boolean
	): StructuralDiagnostic[] {
		const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
		const visible = getVisibleDiagnostics(report, cursorFrom, cursorTo, hasFocus);
		const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
		this.passiveTelemetry.lastFilterMs = Math.max(0, t1 - t0);
		this.passiveTelemetry.structuralDiagnosticCount = report.diagnostics.length;
		this.passiveTelemetry.visibleDiagnosticCount = visible.length;
		this.currentStructuralReport = report;
		this.currentVisibleDiagnostics = visible;
		this.controllerCallbacks.onDiagnosticsChanged?.(visible, report);
		return visible;
	}

	private syncExternalOverlaySelection(
		arrowId: string | null,
		reconnectBranchOrdinal: number | null
	): void {
		const state = this.machine.getState();
		if (this.activeView) {
			const mgr =
				typeof (this.activeView as unknown as { plugin?: unknown }).plugin === "function"
					? this.activeView.plugin(arrowsViewPlugin)?.arrowsManager
					: undefined;
			mgr?.setExternalSelection(arrowId);
			mgr?.setReconnectOrigin(
				state.status === "reconnecting" ? arrowId : null,
				reconnectBranchOrdinal
			);
		}
		this.controllerCallbacks.onSetExternalSelection?.(arrowId);
		this.controllerCallbacks.onSetReconnectOrigin?.(
			state.status === "reconnecting" ? arrowId : null,
			reconnectBranchOrdinal
		);
	}

	private findMarkdownViewForEventTarget(target: EventTarget | null): MarkdownView | null {
		let matched: MarkdownView | null = null;
		if (target instanceof Node) {
			this.app.workspace.iterateAllLeaves((leaf) => {
				if (matched) return;
				if (leaf?.view instanceof MarkdownView && leaf.view.containerEl.contains(target)) {
					matched = leaf.view;
				}
			});
		}
		return matched ?? this.app.workspace.getActiveViewOfType(MarkdownView);
	}

	private getMarkdownDocId(mdView: MarkdownView): string {
		const leafId = (mdView.leaf as unknown as { id?: string })?.id ?? "leaf";
		return mdView.file?.path ?? `untitled:${leafId}`;
	}

	private getMarkdownViewText(mdView: MarkdownView): string {
		if (typeof mdView.getViewData === "function") {
			return mdView.getViewData();
		}
		if (mdView.editor && typeof mdView.editor.getValue === "function") {
			return mdView.editor.getValue();
		}
		return "";
	}

	private describeBranchSnippet(
		docText: string,
		branch: SnapshotBranchRef,
		blockInfo?: MarkdownBlockInfo
	): string {
		if (branch.endClose) {
			return `"${summarizeSelectionPreview(
				docText.slice(branch.endOpen.to, branch.endClose.from)
			)}" (L${getLineNumberAtOffset(docText, branch.endOpen.from, blockInfo)})`;
		}
		return `L${getLineNumberAtOffset(docText, branch.endOpen.from, blockInfo)}`;
	}

	private resolveSnapshotForMdView(
		mdView: MarkdownView,
		docText: string
	): DocumentAnalysisSnapshot {
		const cm = (mdView.editor as unknown as { cm?: EditorView })?.cm;
		if (cm?.state && cm.state.doc.toString() === docText) {
			const cached = getCachedLivePreviewScan(cm.state);
			if (cached) return cached.snapshot;
		}
		return analyzeDocumentSnapshot(docText);
	}

	private resolveViewInfo(editorView: EditorView): {
		markdownView: MarkdownView | null;
		documentId: string | null;
		isLivePreview: boolean;
	} {
		const cmLivePreview = Boolean(
			editorView?.state && typeof editorView.state.field === "function"
				? editorView.state.field(editorLivePreviewField, false)
				: false
		);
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
		const sourceView =
			typeof view?.dom?.closest === "function"
				? view.dom.closest(".markdown-source-view")
				: null;
		if (sourceView instanceof HTMLElement) {
			return sourceView;
		}
		return view?.dom?.parentElement instanceof HTMLElement ? view.dom.parentElement : null;
	}

	private ensureToolbarForView(view: EditorView): FloatingConnectToolbar | null {
		const host = this.findHostForView(view);
		if (!host || !host.isConnected) return null;
		return this.ensureToolbarForContainer(host, view);
	}

	private ensureToolbarForContainer(
		host: HTMLElement,
		view: EditorView | null
	): FloatingConnectToolbar | null {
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
				onAnnotate: (target, kind) => {
					const info = this.resolveViewInfo(target);
					if (this.machine.getState().status !== "idle" || !info.isLivePreview ||
						!info.markdownView || !info.documentId || target.state.selection.main.empty) return;
					if (info.markdownView !== this.app.workspace.getActiveViewOfType(MarkdownView) ||
						this.getInteractionMode(info.markdownView) !== "normal") return;
					this.controllerCallbacks.onAnnotate?.(info.markdownView.editor, target, kind);
				},
				onSelectPreset: (preset) => this.handlePresetSelect(preset),
				onUseMarginBox: () => this.handleUseMarginBox(),
				onCommitConnect: () => {
					const st = this.machine.getState();
					if (st.status === "reconnecting") {
						this.commitReconnectOnActiveView(true);
					} else {
						this.commitOnActiveView(true);
					}
				},
				onCancelConnect: () => this.cancel("user-cancel", false),
				onJumpSelected: () => this.handleJumpSelected(),
				onMoveSourceSelected: () => this.handleMoveSourceSelected(),
				onMoveTargetSelected: () => this.handleMoveTargetSelected(),
				onEditSelected: () => this.handleEditSelected(),
				onDeleteSelected: () => this.handleDeleteSelected(),
				onOpenManagerSelected: () => {
					this.controllerCallbacks.onOpenManager?.("connections");
				},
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
			try {
				view.dispatch({
					effects: setConnectHighlightEffect.of(effectVal)
				});
			} catch {
				// Ignore transient/failed highlight sync after commit or failure
			}
		});
	}

	private clearHighlight(view: EditorView): void {
		this.scheduleHighlightSync(view);
	}
}
