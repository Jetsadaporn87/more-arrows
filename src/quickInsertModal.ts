import { App, Editor, MarkdownView, Menu, Modal, Notice, Setting } from "obsidian";
import { Annotation } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";

export const MORE_ARROWS_TX_ANNOTATION = Annotation.define<string>();
import ArrowsPlugin from "./main";
import { getCachedLivePreviewScan, getOrComputeLivePreviewScan } from "./arrowsViewPlugin";
import { ArrowPreset, LabelOrientation } from "./settings";
import {
	ArrowLineStyle,
	ArrowStartTagInput,
	arrowSourceToArrowIdentifierData,
	colorToEffectiveColor,
	serializeArrowBoxClosingTag,
	serializeArrowEndTag,
	serializeArrowStartTag
} from "./utils";
import {
	AmbiguousDollarQuickFixTarget,
	DocumentAnalysisSnapshot,
	GuidedRepairAction,
	ResolvedConnectionGroup,
	StructuralDiagnostic,
	TextChangeSpec,
	allocateNextArrowIdFromSnapshot,
	analyzeDocumentSnapshot,
	applyTextChanges,
	buildAmbiguousDollarQuickFixChanges,
	buildDeleteArrowChanges,
	buildDeleteBranchChanges,
	buildEditArrowChanges,
	buildGuidedRepairChanges,
	buildInsertMatchingEndChanges,
	buildQuickInsertArrowChanges,
	findAmbiguousDollarQuickFixTargets,
	getArrowEditInitialState,
	getLineNumberAtOffset,
	getVisibleDiagnostics,
	resolveGroupBranchRefs
} from "./arrowDocumentOps";

export interface LastInsertedArrowInfo {
	id: string;
	isBox: boolean;
}

export interface ScannedArrowIds {
	allIds: ReadonlySet<string>;
	starts: Map<string, { isBox: boolean }>;
	pendingStartIds: string[];
	allStartIds: string[];
	nextAutoId: string | null;
	inventoryComplete: boolean;
	analysisIncomplete: boolean;
	uncertainArrowIds: ReadonlySet<string>;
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

export function scanNoteArrowIds(
	docText: string,
	precomputedSnapshot?: DocumentAnalysisSnapshot
): ScannedArrowIds {
	const snapshot = precomputedSnapshot ?? analyzeDocumentSnapshot(docText);
	const tokens = snapshot.tokens;
	const allIds = snapshot.lexicalIdInventory;
	const starts = new Map<string, { isBox: boolean }>();
	const endedIds = new Set<string>();

	for (const token of tokens) {
		const { data } = token;
		if (!data.identifier) continue;

		if (data.isBoxClosing) continue;

		if (data.isStart) {
			if (!starts.has(data.identifier)) {
				starts.set(data.identifier, { isBox: Boolean(data.isBox) });
			} else {
				endedIds.add(data.identifier);
			}
		} else {
			endedIds.add(data.identifier);
		}
	}

	const allStartIds = Array.from(starts.keys());
	const pendingStartIds = allStartIds.filter((id) => !endedIds.has(id));
	const nextAutoId = allocateNextArrowIdFromSnapshot(snapshot);

	return {
		allIds,
		starts,
		pendingStartIds,
		allStartIds,
		nextAutoId,
		inventoryComplete: snapshot.inventoryComplete,
		analysisIncomplete: snapshot.analysisIncomplete,
		uncertainArrowIds: snapshot.uncertainArrowIds
	};
}

export interface CapturedEditorRevision {
	cm: unknown;
	docRef: unknown;
	docText: string;
	selectionFrom: number;
	selectionTo: number;
	documentId: string | null;
	composing: boolean;
	getDocumentId?: () => string | null;
}

function readSelectionBoundsForRevision(editor: Editor, docText: string): { from: number; to: number } {
	try {
		const cm = (editor as unknown as { cm?: EditorView })?.cm;
		const main = cm?.state?.selection?.main;
		if (main && typeof main.from === "number" && typeof main.to === "number") {
			return {
				from: Math.min(main.from, main.to),
				to: Math.max(main.from, main.to)
			};
		}
	} catch {
		// Fall through to Obsidian Editor wrapper cursor API when cm.state is unavailable
	}
	try {
		if (typeof editor?.posToOffset === "function" && typeof editor?.getCursor === "function") {
			const a = editor.posToOffset(editor.getCursor("from"));
			const b = editor.posToOffset(editor.getCursor("to"));
			if (Number.isInteger(a) && Number.isInteger(b)) {
				return { from: Math.min(a, b), to: Math.max(a, b) };
			}
		}
	} catch {
		// Fall back safely
	}
	return { from: 0, to: Math.min(0, docText.length) };
}

export function captureAuthoritativeEditorRevision(
	editor: Editor,
	markdownView?: MarkdownView | null
): CapturedEditorRevision {
	const cm = (editor as unknown as { cm?: EditorView })?.cm ?? null;
	let docRef: unknown = null;
	let docText = "";
	try {
		if (cm?.state && typeof cm.state.doc?.toString === "function") {
			docRef = cm.state.doc;
			docText = cm.state.doc.toString();
		} else if (typeof editor?.getValue === "function") {
			docText = editor.getValue();
		}
	} catch {
		docRef = null;
	}
	const sel = readSelectionBoundsForRevision(editor, docText);
	const leafId = (markdownView?.leaf as unknown as { id?: string } | undefined)?.id;
	const documentId = markdownView
		? markdownView.file?.path ?? (leafId ? `untitled:${leafId}` : "active")
		: null;
	const getDocumentId = markdownView
		? () => {
				const lId = (markdownView.leaf as unknown as { id?: string } | undefined)?.id;
				return markdownView.file?.path ?? (lId ? `untitled:${lId}` : "active");
			}
		: undefined;
	return {
		cm,
		docRef,
		docText,
		selectionFrom: sel.from,
		selectionTo: sel.to,
		documentId,
		composing: Boolean((cm as unknown as { composing?: boolean } | null)?.composing),
		getDocumentId
	};
}

export function isCapturedRevisionCurrent(
	editor: Editor,
	expected: CapturedEditorRevision,
	requireSelectionMatch = false
): { ok: boolean; reason?: "ime-composing" | "authoritative-identity-changed" | "stale-revision" | "selection-changed" } {
	let liveCm: unknown = null;
	try {
		liveCm = (editor as unknown as { cm?: EditorView })?.cm ?? null;
	} catch {
		return { ok: false, reason: "authoritative-identity-changed" };
	}
	if ((liveCm as { composing?: boolean } | null)?.composing) {
		return { ok: false, reason: "ime-composing" };
	}
	if (expected.cm !== null && expected.cm !== undefined && liveCm !== expected.cm) {
		return { ok: false, reason: "authoritative-identity-changed" };
	}
	if (expected.documentId !== null && expected.documentId !== undefined && expected.getDocumentId) {
		try {
			if (expected.getDocumentId() !== expected.documentId) {
				return { ok: false, reason: "authoritative-identity-changed" };
			}
		} catch {
			return { ok: false, reason: "authoritative-identity-changed" };
		}
	}
	const cmState = (liveCm as { state?: { doc?: { toString?: () => string } } } | null)?.state;
	if (cmState?.doc) {
		if (expected.docRef !== null && expected.docRef !== undefined && cmState.doc !== expected.docRef) {
			return { ok: false, reason: "stale-revision" };
		}
		const liveText = typeof cmState.doc.toString === "function" ? cmState.doc.toString() : null;
		if (liveText !== expected.docText) {
			return { ok: false, reason: "stale-revision" };
		}
	} else {
		let liveText: string | null = null;
		try {
			liveText = typeof editor?.getValue === "function" ? editor.getValue() : null;
		} catch {
			liveText = null;
		}
		if (liveText !== expected.docText) {
			return { ok: false, reason: "stale-revision" };
		}
	}
	if (requireSelectionMatch) {
		const liveSel = readSelectionBoundsForRevision(editor, expected.docText);
		if (liveSel.from !== expected.selectionFrom || liveSel.to !== expected.selectionTo) {
			return { ok: false, reason: "selection-changed" };
		}
	}
	return { ok: true };
}

export function insertMatchingArrowEnd(
	editor: Editor,
	plugin: ArrowsPlugin,
	capturedRevision?: CapturedEditorRevision
): boolean {
	const rev = capturedRevision ?? captureAuthoritativeEditorRevision(editor);
	const currentCheck = isCapturedRevisionCurrent(editor, rev, true);
	if (!currentCheck.ok) {
		new Notice(
			currentCheck.reason === "ime-composing"
				? "Finish IME composition before inserting arrow end."
				: "Note changed before inserting matching arrow end; cancelled cleanly."
		);
		return false;
	}

	const cm = rev.cm as EditorView | null;
	const lpCached = cm?.state ? getCachedLivePreviewScan(cm.state)?.snapshot : undefined;
	const preSnapshot = lpCached && cm?.state?.doc === rev.docRef ? lpCached : undefined;
	const built = buildInsertMatchingEndChanges(rev.docText, {
		selectionFrom: rev.selectionFrom,
		selectionTo: rev.selectionTo,
		preferredArrowId: plugin.lastInsertedArrow?.id ?? null,
		precomputedSnapshot: preSnapshot
	});
	if (!built.ok) {
		new Notice(built.message);
		return false;
	}

	const outcome = applyAtomicTextChangesWithOutcome(editor, built.changes, {
		expectedCm: rev.cm ?? undefined,
		expectedDocumentId: rev.documentId,
		getDocumentId: rev.getDocumentId,
		expectedDocRef: rev.docRef ?? undefined,
		expectedDocText: rev.docText,
		requireNotComposing: true,
		selectionAfterDispatch: built.selectionAfterDispatch
	});
	if (outcome.status === "INDETERMINATE") {
		new Notice(
			`Insert matching end outcome for "${built.arrowId}" could not be verified; please review the note without retrying.`
		);
		return false;
	}
	if (outcome.status !== "COMMITTED") {
		new Notice(
			outcome.reason === "stale-revision" || outcome.reason === "authoritative-identity-changed"
				? "Note changed before inserting matching arrow end; cancelled cleanly."
				: `Cannot insert matching arrow end "${built.arrowId}": atomic editor transaction unavailable.`
		);
		return false;
	}

	plugin.lastInsertedArrow = { id: built.arrowId, isBox: built.isBox };
	new Notice(`Inserted arrow end: ${built.arrowId}`);
	return true;
}

export type AtomicMutationStatus = "COMMITTED" | "NOT_COMMITTED" | "INDETERMINATE";
export type AuthoritativeDocSource = "cm6" | "editor-wrapper" | "none";
export type AtomicMutationErrorCode =
	| "DISPATCH_EXCEPTION"
	| "AUTHORITATIVE_STATE_UNAVAILABLE"
	| "AUTHORITATIVE_IDENTITY_CHANGED"
	| "DOCUMENT_DIVERGED"
	| "DISPATCH_UNAVAILABLE"
	| "UNMODIFIED_AFTER_DISPATCH"
	| "PRE_DISPATCH_VALIDATION_EXCEPTION";

export interface AtomicMutationIdentityCheck {
	expectedCm?: unknown;
	expectedDocumentId?: string | null;
	getDocumentId?: () => string | null;
	expectedDocRef?: unknown;
	expectedDocText?: string;
	requireNotComposing?: boolean;
	selectionAfterDispatch?: { anchor: number; head?: number };
}

export interface AtomicMutationOutcome {
	status: AtomicMutationStatus;
	threw: boolean;
	errorCode?: AtomicMutationErrorCode;
	beforeDocLength: number | null;
	afterDocLength: number | null;
	expectedAfterDocLength: number | null;
	authoritativeSource: AuthoritativeDocSource;
	authoritativeAvailable: boolean;
	reason:
		| "verified-doc-match"
		| "empty-changes"
		| "dispatch-unavailable"
		| "unmodified-after-dispatch"
		| "unmodified-after-throw"
		| "doc-diverged"
		| "doc-unreadable-after-dispatch"
		| "doc-unreadable-before-dispatch"
		| "authoritative-identity-changed"
		| "stale-revision"
		| "ime-composing";
}

export function applyAtomicTextChangesWithOutcome(
	editor: Editor,
	changes: TextChangeSpec[],
	identityCheck?: AtomicMutationIdentityCheck
): AtomicMutationOutcome {
	if (changes.length === 0) {
		return {
			status: "NOT_COMMITTED",
			threw: false,
			beforeDocLength: null,
			afterDocLength: null,
			expectedAfterDocLength: null,
			authoritativeSource: "none",
			authoritativeAvailable: false,
			reason: "empty-changes"
		};
	}

	let cm: any;
	try {
		cm = (editor as any)?.cm;
	} catch {
		return {
			status: "NOT_COMMITTED",
			threw: true,
			errorCode: "DISPATCH_UNAVAILABLE",
			beforeDocLength: null,
			afterDocLength: null,
			expectedAfterDocLength: null,
			authoritativeSource: "none",
			authoritativeAvailable: false,
			reason: "dispatch-unavailable"
		};
	}

	if (identityCheck?.expectedCm !== undefined && cm !== identityCheck.expectedCm) {
		return {
			status: "NOT_COMMITTED",
			threw: false,
			errorCode: "AUTHORITATIVE_IDENTITY_CHANGED",
			beforeDocLength: null,
			afterDocLength: null,
			expectedAfterDocLength: null,
			authoritativeSource: "none",
			authoritativeAvailable: false,
			reason: "authoritative-identity-changed"
		};
	}

	if (!cm || typeof cm.dispatch !== "function") {
		return {
			status: "NOT_COMMITTED",
			threw: false,
			errorCode: "DISPATCH_UNAVAILABLE",
			beforeDocLength: null,
			afterDocLength: null,
			expectedAfterDocLength: null,
			authoritativeSource: "none",
			authoritativeAvailable: false,
			reason: "dispatch-unavailable"
		};
	}

	if (identityCheck?.requireNotComposing && Boolean(cm?.composing)) {
		return {
			status: "NOT_COMMITTED",
			threw: false,
			beforeDocLength: null,
			afterDocLength: null,
			expectedAfterDocLength: null,
			authoritativeSource: "cm6",
			authoritativeAvailable: true,
			reason: "ime-composing"
		};
	}

	let authoritativeSource: AuthoritativeDocSource = "none";
	let beforeDoc: string | null = null;
	let beforeDocRef: unknown = null;
	let beforeReadThrew = false;

	try {
		const preState = cm.state;
		if (preState !== undefined && preState !== null) {
			authoritativeSource = "cm6";
			beforeDocRef = preState?.doc ?? null;
			if (typeof preState?.doc?.toString === "function") {
				const raw = preState.doc.toString();
				if (typeof raw === "string") {
					beforeDoc = raw;
				}
			}
		}
	} catch {
		authoritativeSource = "cm6";
		beforeReadThrew = true;
	}

	// Non-CM6 compatibility path: only when cm.state is absent (minimal wrapper mocks like { cm: { dispatch }, getValue }).
	// Never mix CM6 state and editor wrapper sources within the same transaction.
	if (authoritativeSource === "none" && !beforeReadThrew && typeof editor?.getValue === "function") {
		authoritativeSource = "editor-wrapper";
		try {
			const raw = editor.getValue();
			if (typeof raw === "string") {
				beforeDoc = raw;
			}
		} catch {
			beforeReadThrew = true;
		}
	}

	if (beforeDoc === null) {
		return {
			status: "NOT_COMMITTED",
			threw: beforeReadThrew,
			errorCode: "AUTHORITATIVE_STATE_UNAVAILABLE",
			beforeDocLength: null,
			afterDocLength: null,
			expectedAfterDocLength: null,
			authoritativeSource,
			authoritativeAvailable: false,
			reason: "doc-unreadable-before-dispatch"
		};
	}

	const expectedCm = cm;
	const beforeDom = cm.dom;
	const expectedDocumentId = identityCheck?.expectedDocumentId;
	if (expectedDocumentId !== undefined && expectedDocumentId !== null && identityCheck?.getDocumentId) {
		try {
			if (identityCheck.getDocumentId() !== expectedDocumentId) {
				return {
					status: "NOT_COMMITTED",
					threw: false,
					errorCode: "AUTHORITATIVE_IDENTITY_CHANGED",
					beforeDocLength: beforeDoc.length,
					afterDocLength: null,
					expectedAfterDocLength: null,
					authoritativeSource,
					authoritativeAvailable: false,
					reason: "authoritative-identity-changed"
				};
			}
		} catch {
			return {
				status: "NOT_COMMITTED",
				threw: true,
				errorCode: "AUTHORITATIVE_IDENTITY_CHANGED",
				beforeDocLength: beforeDoc.length,
				afterDocLength: null,
				expectedAfterDocLength: null,
				authoritativeSource,
				authoritativeAvailable: false,
				reason: "authoritative-identity-changed"
			};
		}
	}

	if (
		authoritativeSource === "cm6" &&
		identityCheck?.expectedDocRef !== undefined &&
		identityCheck.expectedDocRef !== null &&
		beforeDocRef !== identityCheck.expectedDocRef
	) {
		return {
			status: "NOT_COMMITTED",
			threw: false,
			beforeDocLength: beforeDoc.length,
			afterDocLength: beforeDoc.length,
			expectedAfterDocLength: null,
			authoritativeSource,
			authoritativeAvailable: true,
			reason: "stale-revision"
		};
	}

	if (identityCheck?.expectedDocText !== undefined && beforeDoc !== identityCheck.expectedDocText) {
		return {
			status: "NOT_COMMITTED",
			threw: false,
			beforeDocLength: beforeDoc.length,
			afterDocLength: beforeDoc.length,
			expectedAfterDocLength: null,
			authoritativeSource,
			authoritativeAvailable: true,
			reason: "stale-revision"
		};
	}

	let expectedAfterDoc: string;
	try {
		expectedAfterDoc = applyTextChanges(beforeDoc, changes);
	} catch {
		return {
			status: "NOT_COMMITTED",
			threw: true,
			errorCode: "PRE_DISPATCH_VALIDATION_EXCEPTION",
			beforeDocLength: beforeDoc.length,
			afterDocLength: beforeDoc.length,
			expectedAfterDocLength: null,
			authoritativeSource,
			authoritativeAvailable: true,
			reason: "unmodified-after-throw"
		};
	}

	const annotations = [MORE_ARROWS_TX_ANNOTATION.of("atomic-edit")];
	if (isolateHistory?.of) {
		annotations.push(isolateHistory.of("full"));
	}

	let threw = false;
	try {
		cm.dispatch({
			changes,
			...(identityCheck?.selectionAfterDispatch
				? { selection: identityCheck.selectionAfterDispatch }
				: {}),
			annotations
		});
	} catch {
		threw = true;
	}

	// Post-dispatch identity verification
	try {
		const postCm = (editor as any)?.cm;
		if (postCm !== expectedCm) {
			return {
				status: "INDETERMINATE",
				threw,
				errorCode: "AUTHORITATIVE_IDENTITY_CHANGED",
				beforeDocLength: beforeDoc.length,
				afterDocLength: null,
				expectedAfterDocLength: expectedAfterDoc.length,
				authoritativeSource,
				authoritativeAvailable: false,
				reason: "authoritative-identity-changed"
			};
		}
		if (beforeDom !== undefined && expectedCm.dom !== beforeDom) {
			return {
				status: "INDETERMINATE",
				threw,
				errorCode: "AUTHORITATIVE_IDENTITY_CHANGED",
				beforeDocLength: beforeDoc.length,
				afterDocLength: null,
				expectedAfterDocLength: expectedAfterDoc.length,
				authoritativeSource,
				authoritativeAvailable: false,
				reason: "authoritative-identity-changed"
			};
		}
		if (expectedDocumentId !== undefined && expectedDocumentId !== null && identityCheck?.getDocumentId) {
			if (identityCheck.getDocumentId() !== expectedDocumentId) {
				return {
					status: "INDETERMINATE",
					threw,
					errorCode: "AUTHORITATIVE_IDENTITY_CHANGED",
					beforeDocLength: beforeDoc.length,
					afterDocLength: null,
					expectedAfterDocLength: expectedAfterDoc.length,
					authoritativeSource,
					authoritativeAvailable: false,
					reason: "authoritative-identity-changed"
				};
			}
		}
	} catch {
		return {
			status: "INDETERMINATE",
			threw: true,
			errorCode: "AUTHORITATIVE_IDENTITY_CHANGED",
			beforeDocLength: beforeDoc.length,
			afterDocLength: null,
			expectedAfterDocLength: expectedAfterDoc.length,
			authoritativeSource,
			authoritativeAvailable: false,
			reason: "authoritative-identity-changed"
		};
	}

	// Strictly read post-dispatch document from the SAME authoritative source used before dispatch.
	// When authoritativeSource === "cm6", NEVER fall back to editor.getValue().
	let afterDoc: string | null = null;
	let afterReadThrew = false;
	if (authoritativeSource === "cm6") {
		try {
			const postState = expectedCm.state;
			if (postState && typeof postState?.doc?.toString === "function") {
				const raw = postState.doc.toString();
				if (typeof raw === "string") {
					afterDoc = raw;
				}
			}
		} catch {
			afterReadThrew = true;
		}
	} else if (authoritativeSource === "editor-wrapper") {
		try {
			if (expectedCm.state != null) {
				afterReadThrew = true;
			} else if (typeof editor?.getValue === "function") {
				const raw = editor.getValue();
				if (typeof raw === "string") {
					afterDoc = raw;
				}
			}
		} catch {
			afterReadThrew = true;
		}
	}

	if (afterDoc === null) {
		return {
			status: "INDETERMINATE",
			threw: threw || afterReadThrew,
			errorCode: "AUTHORITATIVE_STATE_UNAVAILABLE",
			beforeDocLength: beforeDoc.length,
			afterDocLength: null,
			expectedAfterDocLength: expectedAfterDoc.length,
			authoritativeSource,
			authoritativeAvailable: false,
			reason: "doc-unreadable-after-dispatch"
		};
	}

	if (afterDoc === expectedAfterDoc) {
		if (expectedAfterDoc === beforeDoc && threw) {
			return {
				status: "NOT_COMMITTED",
				threw: true,
				errorCode: "DISPATCH_EXCEPTION",
				beforeDocLength: beforeDoc.length,
				afterDocLength: afterDoc.length,
				expectedAfterDocLength: expectedAfterDoc.length,
				authoritativeSource,
				authoritativeAvailable: true,
				reason: "unmodified-after-throw"
			};
		}
		return {
			status: "COMMITTED",
			threw,
			...(threw ? { errorCode: "DISPATCH_EXCEPTION" as const } : {}),
			beforeDocLength: beforeDoc.length,
			afterDocLength: afterDoc.length,
			expectedAfterDocLength: expectedAfterDoc.length,
			authoritativeSource,
			authoritativeAvailable: true,
			reason: "verified-doc-match"
		};
	}

	if (afterDoc === beforeDoc) {
		return {
			status: "NOT_COMMITTED",
			threw,
			errorCode: threw ? "DISPATCH_EXCEPTION" : "UNMODIFIED_AFTER_DISPATCH",
			beforeDocLength: beforeDoc.length,
			afterDocLength: afterDoc.length,
			expectedAfterDocLength: expectedAfterDoc.length,
			authoritativeSource,
			authoritativeAvailable: true,
			reason: threw ? "unmodified-after-throw" : "unmodified-after-dispatch"
		};
	}

	return {
		status: "INDETERMINATE",
		threw,
		errorCode: "DOCUMENT_DIVERGED",
		beforeDocLength: beforeDoc.length,
		afterDocLength: afterDoc.length,
		expectedAfterDocLength: expectedAfterDoc.length,
		authoritativeSource,
		authoritativeAvailable: true,
		reason: "doc-diverged"
	};
}

export function applyAtomicTextChanges(editor: Editor, changes: TextChangeSpec[]): boolean {
	return applyAtomicTextChangesWithOutcome(editor, changes).status === "COMMITTED";
}

export type AtomicEditResult = "applied" | "no-changes" | "unavailable" | "indeterminate" | "stale";

export function executeEditArrow(
	editor: Editor,
	oldId: string,
	updatedStart: ArrowStartTagInput,
	newId: string,
	defaultOrientation?: LabelOrientation,
	capturedRevision?: CapturedEditorRevision,
	precomputedSnapshot?: DocumentAnalysisSnapshot
): AtomicEditResult {
	const rev = capturedRevision ?? captureAuthoritativeEditorRevision(editor);
	const currentCheck = isCapturedRevisionCurrent(editor, rev, false);
	if (!currentCheck.ok) {
		return "stale";
	}

	const changes = buildEditArrowChanges(
		rev.docText,
		oldId,
		updatedStart,
		newId,
		defaultOrientation,
		precomputedSnapshot ? { precomputedSnapshot } : undefined
	);
	if (changes.length === 0) {
		return "no-changes";
	}

	const outcome = applyAtomicTextChangesWithOutcome(editor, changes, {
		expectedCm: rev.cm ?? undefined,
		expectedDocumentId: rev.documentId,
		getDocumentId: rev.getDocumentId,
		expectedDocRef: rev.docRef ?? undefined,
		expectedDocText: rev.docText,
		requireNotComposing: true
	});
	if (outcome.status === "COMMITTED") return "applied";
	if (outcome.status === "INDETERMINATE") return "indeterminate";
	if (
		outcome.reason === "stale-revision" ||
		outcome.reason === "authoritative-identity-changed" ||
		outcome.reason === "ime-composing"
	) {
		return "stale";
	}
	return "unavailable";
}

export function executeDeleteArrow(
	editor: Editor,
	targetId: string,
	capturedRevision?: CapturedEditorRevision,
	precomputedSnapshot?: DocumentAnalysisSnapshot
): boolean {
	const rev = capturedRevision ?? captureAuthoritativeEditorRevision(editor);
	const currentCheck = isCapturedRevisionCurrent(editor, rev, false);
	if (!currentCheck.ok) {
		new Notice(
			currentCheck.reason === "ime-composing"
				? "Finish IME composition before deleting arrow."
				: `Note changed before deleting arrow "${targetId}"; cancelled without changes.`
		);
		return false;
	}

	const changes = buildDeleteArrowChanges(
		rev.docText,
		targetId,
		precomputedSnapshot ? { precomputedSnapshot } : undefined
	);
	if (changes.length === 0) {
		new Notice(`Cannot delete arrow "${targetId}" safely (no eligible tags or unverified region).`);
		return false;
	}

	const outcome = applyAtomicTextChangesWithOutcome(editor, changes, {
		expectedCm: rev.cm ?? undefined,
		expectedDocumentId: rev.documentId,
		getDocumentId: rev.getDocumentId,
		expectedDocRef: rev.docRef ?? undefined,
		expectedDocText: rev.docText,
		requireNotComposing: true
	});
	if (outcome.status === "INDETERMINATE") {
		new Notice(
			`Delete outcome for arrow "${targetId}" could not be verified; please review the note without retrying.`
		);
		return false;
	}
	if (outcome.status !== "COMMITTED") {
		new Notice(
			outcome.reason === "stale-revision" || outcome.reason === "authoritative-identity-changed"
				? `Note changed before deleting arrow "${targetId}"; cancelled without changes.`
				: `Cannot delete arrow "${targetId}": atomic editor transaction unavailable.`
		);
		return false;
	}
	new Notice(`Deleted arrow: ${targetId}`);
	return true;
}

export class QuickInsertArrowModal extends Modal {
	private editor: Editor;
	private plugin: ArrowsPlugin;
	private scanned: ScannedArrowIds;
	private capturedRev: CapturedEditorRevision;
	private initialSnapshot: DocumentAnalysisSnapshot;

	private isEditMode: boolean;
	private editTargetId: string | null = null;
	private editEndCount = 0;
	private editNotFound = false;

	private role: "start" | "end";
	private arrowId: string;
	private arrowType: string;
	private color: string;
	private boxColor: string;
	private label: string;
	private labelOrientation: LabelOrientation;
	private labelOrientationTouched = false;
	private track: string;
	private lineStyle: ArrowLineStyle = "solid";
	private activePresetId: string | null = null;
	private arrowhead: "default" | "double" | "no-arrow";
	private endIsBox: boolean;

	constructor(
		app: App,
		editor: Editor,
		plugin: ArrowsPlugin,
		presetMode: "auto" | "box" | "edit" = "auto",
		editTargetId?: string,
		capturedRevision?: CapturedEditorRevision
	) {
		super(app);
		this.editor = editor;
		this.plugin = plugin;
		this.capturedRev = capturedRevision ?? captureAuthoritativeEditorRevision(editor);
		const cm = this.capturedRev.cm as EditorView | null;
		const cached = cm?.state ? getCachedLivePreviewScan(cm.state)?.snapshot : undefined;
		this.initialSnapshot =
			cached && cm?.state?.doc === this.capturedRev.docRef
				? cached
				: analyzeDocumentSnapshot(this.capturedRev.docText);
		this.scanned = scanNoteArrowIds(this.capturedRev.docText, this.initialSnapshot);

		this.isEditMode = presetMode === "edit" || Boolean(editTargetId);
		this.editTargetId = editTargetId ?? null;

		const hasSelection = this.capturedRev.selectionFrom < this.capturedRev.selectionTo;
		this.role = "start";
		this.arrowId = this.scanned.nextAutoId ?? "";
		this.arrowType = presetMode === "box" || hasSelection ? "straight,box" : "margin";
		this.color = "#1e90ff";
		this.boxColor = "";
		this.label = "";
		this.labelOrientation = this.getDefaultLabelOrientationForType(this.arrowType);
		this.labelOrientationTouched = false;
		this.track = "";
		this.lineStyle = "solid";
		this.arrowhead = "default";
		this.endIsBox = presetMode === "box" || hasSelection;

		if (this.isEditMode) {
			const initial = this.editTargetId
				? getArrowEditInitialState(this.capturedRev.docText, this.editTargetId, this.initialSnapshot)
				: null;
			if (initial) {
				this.role = "start";
				this.arrowId = initial.identifier;
				this.arrowType = initial.arrowType;
				this.color = initial.color || this.plugin.settings.defaultArrowColor || "#1e90ff";
				this.boxColor = initial.boxColor;
				this.track = initial.track;
				this.lineStyle = initial.lineStyle;
				this.arrowhead = initial.arrowhead;
				this.label = initial.label;
				this.labelOrientation =
					initial.labelOrientation ?? this.getDefaultLabelOrientationForType(initial.arrowType);
				this.labelOrientationTouched = Boolean(initial.labelOrientation);
				this.endIsBox = initial.isBox;
				this.editEndCount = initial.endCount;
			} else {
				this.editNotFound = true;
			}
		}
	}

	private getDefaultLabelOrientationForType(arrowType: string): LabelOrientation {
		if (arrowType === "margin" || arrowType === "box") {
			return this.plugin.settings.marginLabelOrientation ?? "vertical";
		}
		return "horizontal";
	}

	private applyPreset(preset: ArrowPreset) {
		this.activePresetId = preset.id;
		this.arrowType = preset.arrowType;
		this.color = preset.color;
		this.boxColor = preset.boxColor ?? "";
		this.lineStyle = preset.lineStyle ?? "solid";
		this.arrowhead = preset.arrowhead === "double" ? "double" : "default";
		if (preset.labelOrientation) {
			this.labelOrientation = preset.labelOrientation;
			this.labelOrientationTouched = true;
		} else {
			this.labelOrientation = this.getDefaultLabelOrientationForType(this.arrowType);
			this.labelOrientationTouched = false;
		}
		this.renderForm();
	}

	onOpen() {
		if (this.isEditMode && this.editNotFound) {
			new Notice(`Arrow start tag not found for "${this.editTargetId ?? ""}".`);
			this.close();
			return;
		}
		this.renderForm();
	}

	onClose() {
		this.contentEl.empty();
	}

	private renderForm() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("more-arrows-quick-modal");

		contentEl.createEl("h3", {
			text: this.isEditMode ? "MoreArrows — Edit Arrow" : "MoreArrows — Quick Insert"
		});

		const showStartFields = this.isEditMode || this.role === "start";

		if (showStartFields) {
			const presets = this.plugin.settings.presets ?? [];
			if (presets.length > 0) {
				const chipsBar = contentEl.createDiv({
					cls: "more-arrows-preset-chips",
					attr: {
						role: "group",
						"aria-label": "Arrow Presets"
					}
				});

				for (const preset of presets) {
					const chip = chipsBar.createEl("button", {
						cls: "more-arrows-preset-chip",
						attr: {
							type: "button",
							title: `${preset.name} (${preset.arrowType}, ${preset.lineStyle})`
						}
					});
					if (this.activePresetId === preset.id) {
						chip.addClass("is-active");
					}
					const dot = chip.createSpan({ cls: "more-arrows-preset-chip-dot" });
					dot.style.backgroundColor = preset.color;
					chip.createSpan({ text: preset.name });
					chip.onclick = () => {
						this.applyPreset(preset);
					};
				}
			}
		}

		if (!this.isEditMode) {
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
								this.arrowId = this.scanned.nextAutoId ?? "";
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
		}

		new Setting(contentEl)
			.setName("Arrow ID")
			.setDesc(
				this.isEditMode
					? `Rename ID to update start and ${this.editEndCount} matching end(s).`
					: "Unique name linking start and end (e.g. a1, flow1)."
			)
			.addText((text) =>
				text
					.setPlaceholder("a1")
					.setValue(this.arrowId)
					.onChange((val) => {
						this.arrowId = val.replace(/[{}|]/g, "").trim();
					})
			);

		if (showStartFields) {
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
							this.activePresetId = null;
							if (!this.labelOrientationTouched) {
								this.labelOrientation = this.getDefaultLabelOrientationForType(val);
							}
							this.renderForm();
						})
				);

			// Line Style segmented control
			const lineStyleSetting = new Setting(contentEl)
				.setName("Line Style")
				.setDesc("Stroke pattern of the arrow line.");

			const lineStyleGroup = lineStyleSetting.controlEl.createDiv({
				cls: "more-arrows-segmented",
				attr: {
					role: "group",
					"aria-label": "Line Style"
				}
			});

			const lineStyleOptions: Array<{ value: ArrowLineStyle; label: string }> = [
				{ value: "solid", label: "Solid" },
				{ value: "dashed", label: "Dashed" },
				{ value: "dotted", label: "Dotted" }
			];

			const lineStyleButtons: Array<{ value: ArrowLineStyle; el: HTMLButtonElement }> = [];
			for (const opt of lineStyleOptions) {
				const btn = lineStyleGroup.createEl("button", {
					text: opt.label,
					cls: "more-arrows-segmented-btn",
					attr: { type: "button" }
				});
				lineStyleButtons.push({ value: opt.value, el: btn });
			}

			const syncLineStyleActive = () => {
				for (const item of lineStyleButtons) {
					const isActive = this.lineStyle === item.value;
					item.el.toggleClass("is-active", isActive);
					item.el.setAttribute("aria-pressed", String(isActive));
				}
			};
			syncLineStyleActive();

			for (const item of lineStyleButtons) {
				item.el.onclick = () => {
					this.lineStyle = item.value;
					this.activePresetId = null;
					contentEl.querySelectorAll(".more-arrows-preset-chip.is-active").forEach((el) => {
						el.removeClass("is-active");
					});
					syncLineStyleActive();
				};
			}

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
					this.activePresetId = null;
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
					.setDesc("Horizontal lane offset for parallel margin arrows (leave empty for Auto-Track).")
					.addText((text) =>
						text
							.setPlaceholder("Auto")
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
					.setButtonText(this.isEditMode ? "Save Changes" : "Insert")
					.setCta()
					.onClick(() => this.submit())
			)
			.addButton((btn) =>
				btn.setButtonText("Cancel").onClick(() => this.close())
			);
	}

	private buildStartTagInput(id: string): { input: ArrowStartTagInput; isBox: boolean } {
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
		const input: ArrowStartTagInput = {
			identifier: id,
			color: effectiveColor,
			boxColor: isBox ? this.boxColor.trim() || undefined : undefined,
			type: this.arrowType,
			isBox,
			track: parsedTrack,
			lineStyle: this.lineStyle,
			arrowArrowhead: this.arrowhead === "double" ? "arrow" : undefined,
			label: trimmedLabel || undefined,
			labelOrientation: trimmedLabel ? this.labelOrientation : undefined
		};

		return { input, isBox };
	}

	private submit() {
		const revCheck = isCapturedRevisionCurrent(this.editor, this.capturedRev, !this.isEditMode);
		if (!revCheck.ok) {
			new Notice(
				revCheck.reason === "ime-composing"
					? "Finish IME composition before applying changes."
					: "Note or selection changed since modal opened; cancelled without changes."
			);
			this.close();
			return;
		}

		if (this.isEditMode && this.editTargetId) {
			const newId = this.arrowId.trim() || this.editTargetId;
			if (newId !== this.editTargetId && this.scanned.allIds.has(newId)) {
				new Notice(`Arrow ID "${newId}" already exists in this note. Please choose a different ID.`);
				return;
			}
			const { input, isBox } = this.buildStartTagInput(newId);
			const result = executeEditArrow(
				this.editor,
				this.editTargetId,
				input,
				newId,
				this.getDefaultLabelOrientationForType(this.arrowType),
				this.capturedRev,
				this.initialSnapshot
			);

			if (result === "no-changes") {
				new Notice(`No changes made to arrow: ${this.editTargetId}`);
			} else if (result === "stale") {
				new Notice(`Note changed while editing "${this.editTargetId}"; cancelled without changes.`);
			} else if (result === "unavailable") {
				new Notice(`Cannot update arrow "${this.editTargetId}": atomic editor transaction unavailable.`);
			} else if (result === "indeterminate") {
				new Notice(
					`Edit outcome for arrow "${this.editTargetId}" could not be verified; please review the note.`
				);
			} else {
				this.plugin.lastInsertedArrow = { id: newId, isBox };
				if (newId !== this.editTargetId) {
					new Notice(`Updated arrow: ${this.editTargetId} → ${newId}`);
				} else {
					new Notice(`Updated arrow: ${newId}`);
				}
			}

			this.close();
			return;
		}

		const requestedId = this.arrowId.trim() || (this.scanned.nextAutoId ?? "");
		const defaultOrient =
			this.role === "start" ? this.getDefaultLabelOrientationForType(this.arrowType) : undefined;
		const startBuilt =
			this.role === "start" ? this.buildStartTagInput(requestedId || "a1") : null;
		const isBox = this.role === "start" ? Boolean(startBuilt?.isBox) : this.endIsBox;

		const built = buildQuickInsertArrowChanges(this.capturedRev.docText, {
			role: this.role,
			selectionFrom: this.capturedRev.selectionFrom,
			selectionTo: this.capturedRev.selectionTo,
			arrowId: this.role === "start" ? (this.arrowId.trim() || undefined) : requestedId,
			isBox,
			style: startBuilt?.input,
			endArrowhead: this.role === "end" && this.arrowhead === "no-arrow" ? "no-arrow" : undefined,
			defaultLabelOrientation: defaultOrient,
			precomputedSnapshot: this.initialSnapshot
		});

		if (!built.ok) {
			new Notice(built.message);
			return;
		}

		const outcome = applyAtomicTextChangesWithOutcome(this.editor, built.changes, {
			expectedCm: this.capturedRev.cm ?? undefined,
			expectedDocumentId: this.capturedRev.documentId,
			getDocumentId: this.capturedRev.getDocumentId,
			expectedDocRef: this.capturedRev.docRef ?? undefined,
			expectedDocText: this.capturedRev.docText,
			requireNotComposing: true,
			selectionAfterDispatch: built.selectionAfterDispatch
		});

		if (outcome.status === "INDETERMINATE") {
			new Notice(
				`Insert outcome for arrow "${built.arrowId}" could not be verified; please review the note without retrying.`
			);
			this.close();
			return;
		}
		if (outcome.status !== "COMMITTED") {
			new Notice(
				outcome.reason === "stale-revision" || outcome.reason === "authoritative-identity-changed"
					? "Note changed since modal opened; cancelled without changes."
					: `Cannot insert arrow "${built.arrowId}": atomic editor transaction unavailable.`
			);
			this.close();
			return;
		}

		this.plugin.lastInsertedArrow = { id: built.arrowId, isBox: built.isBox };
		new Notice(
			this.role === "start"
				? `Inserted arrow start: ${built.arrowId}`
				: `Inserted arrow end: ${built.arrowId}`
		);
		this.close();
	}
}

interface ArrowPickerEntry {
	id: string;
	arrowType: string;
	color: string;
	lineStyle: ArrowLineStyle;
	label?: string;
	hasStart: boolean;
	endCount: number;
}

export class ArrowPickerModal extends Modal {
	private editor: Editor;
	private plugin: ArrowsPlugin;
	private action: "edit" | "delete";
	private onSelect: (arrowId: string, capturedRevision?: CapturedEditorRevision) => void;
	private capturedRev: CapturedEditorRevision;
	private capturedSnapshot: DocumentAnalysisSnapshot;

	constructor(
		app: App,
		editor: Editor,
		plugin: ArrowsPlugin,
		action: "edit" | "delete",
		onSelect: (arrowId: string, capturedRevision?: CapturedEditorRevision) => void
	) {
		super(app);
		this.editor = editor;
		this.plugin = plugin;
		this.action = action;
		this.onSelect = onSelect;
		this.capturedRev = captureAuthoritativeEditorRevision(editor);
		const cm = this.capturedRev.cm as EditorView | null;
		const cached = cm?.state ? getCachedLivePreviewScan(cm.state)?.snapshot : undefined;
		this.capturedSnapshot =
			cached && cm?.state?.doc === this.capturedRev.docRef
				? cached
				: analyzeDocumentSnapshot(this.capturedRev.docText);
	}

	private collectArrows(): ArrowPickerEntry[] {
		const groups = this.capturedSnapshot.diagnosticsReport.groups;
		const entries: ArrowPickerEntry[] = [];
		for (const group of groups) {
			const id = group.arrowId;
			const info = {
				startData: group.start?.data ?? null,
				endCount: group.ends.length
			};
			const hasStart = Boolean(info.startData);
			if (this.action === "edit" && !hasStart) {
				continue;
			}

			const data = info.startData;
			let arrowType = "end-only";
			if (data) {
				const baseType = data.type || "margin";
				arrowType = data.isBox
					? baseType === "margin"
						? "box"
						: `${baseType},box`
					: baseType;
			}

			entries.push({
				id,
				arrowType,
				color: colorToEffectiveColor(data?.color, this.plugin.settings),
				lineStyle: data?.lineStyle ?? "solid",
				label: data?.label,
				hasStart,
				endCount: info.endCount
			});
		}

		return entries;
	}

	onOpen() {
		const check = isCapturedRevisionCurrent(this.editor, this.capturedRev, false);
		if (!check.ok) {
			new Notice("Note changed before arrow picker opened; cancelled cleanly.");
			this.close();
			return;
		}
		const entries = this.collectArrows();
		if (entries.length === 0) {
			new Notice(
				this.action === "edit"
					? "No editable arrows found in this note."
					: "No arrows found in this note."
			);
			this.close();
			return;
		}

		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("more-arrows-quick-modal");

		contentEl.createEl("h3", {
			text:
				this.action === "edit"
					? "MoreArrows — Select Arrow to Edit"
					: "MoreArrows — Select Arrow to Delete"
		});

		for (const item of entries) {
			const descParts = [item.arrowType];
			if (item.lineStyle !== "solid") {
				descParts.push(item.lineStyle);
			}
			if (item.label) {
				descParts.push(`"${item.label}"`);
			}
			descParts.push(`${item.endCount} end${item.endCount === 1 ? "" : "s"}`);

			const rowSetting = new Setting(contentEl)
				.setDesc(descParts.join(" · "))
				.addButton((btn) => {
					btn.setButtonText(this.action === "edit" ? "Edit" : "Delete");
					if (this.action === "edit") {
						btn.setCta();
					} else {
						btn.setWarning();
					}
					btn.onClick(() => {
						const check = isCapturedRevisionCurrent(this.editor, this.capturedRev, false);
						this.close();
						if (!check.ok) {
							new Notice(
								check.reason === "ime-composing"
									? "Finish IME composition before modifying arrow."
									: "Note changed since arrow picker opened; cancelled without changes."
							);
							return;
						}
						this.onSelect(item.id, this.capturedRev);
					});
				});

			rowSetting.nameEl.empty();
			const titleRow = rowSetting.nameEl.createDiv({ cls: "more-arrows-preset-row" });
			const dot = titleRow.createSpan({ cls: "more-arrows-preset-chip-dot" });
			dot.style.backgroundColor = item.color;
			titleRow.createSpan({ text: item.id });
		}

		new Setting(contentEl).addButton((btn) =>
			btn.setButtonText("Cancel").onClick(() => this.close())
		);
	}

	onClose() {
		this.contentEl.empty();
	}
}

export class ConnectionManagerModal extends Modal {
	private markdownView: MarkdownView;
	private plugin: ArrowsPlugin;
	private activeTab: "connections" | "diagnostics";
	private filterQuery = "";
	private pendingRepair: {
		action: GuidedRepairAction;
		preview: string;
		capturedRev: CapturedEditorRevision;
		analysisSnap: DocumentAnalysisSnapshot;
	} | null = null;
	private cachedManagerSnapshot: {
		documentId: string;
		docRef: unknown;
		docText: string;
		analysisSnap: DocumentAnalysisSnapshot;
	} | null = null;

	private tabConnBtn!: HTMLButtonElement;
	private tabDiagBtn!: HTMLButtonElement;
	private connPanelEl!: HTMLDivElement;
	private diagPanelEl!: HTMLDivElement;
	private connListEl!: HTMLDivElement;
	private diagListEl!: HTMLDivElement;
	private confirmBannerEl!: HTMLDivElement;

	constructor(
		app: App,
		markdownView: MarkdownView,
		plugin: ArrowsPlugin,
		initialTab: "connections" | "diagnostics" = "connections"
	) {
		super(app);
		this.markdownView = markdownView;
		this.plugin = plugin;
		this.activeTab = initialTab;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("more-arrows-quick-modal");
		contentEl.addClass("more-arrows-manager-modal");

		contentEl.createEl("h3", { text: "MoreArrows — Connection & Diagnostics Manager" });

		// Persistent header tabs toggled strictly with CSS `.is-hidden` for iOS keyboard safety (Coding Standard #4)
		const tabsRow = contentEl.createDiv({ cls: "more-arrows-manager-tabs" });
		this.tabConnBtn = tabsRow.createEl("button", {
			text: "Connections",
			cls: "more-arrows-manager-tab"
		});
		this.tabConnBtn.type = "button";
		this.tabConnBtn.addEventListener("click", () => this.switchTab("connections"));

		this.tabDiagBtn = tabsRow.createEl("button", {
			text: "Diagnostics",
			cls: "more-arrows-manager-tab"
		});
		this.tabDiagBtn.type = "button";
		this.tabDiagBtn.addEventListener("click", () => this.switchTab("diagnostics"));

		this.connPanelEl = contentEl.createDiv({ cls: "more-arrows-manager-panel" });
		const filterSetting = new Setting(this.connPanelEl)
			.setName("Filter connections")
			.addText((text) =>
				text
					.setPlaceholder("ID, label, or type…")
					.setValue(this.filterQuery)
					.onChange((val) => {
						this.filterQuery = val.trim().toLowerCase();
						this.renderConnectionsList();
					})
			);
		filterSetting.controlEl.addClass("more-arrows-manager-filter");
		this.connListEl = this.connPanelEl.createDiv({ cls: "more-arrows-manager-list" });

		this.diagPanelEl = contentEl.createDiv({ cls: "more-arrows-manager-panel" });
		this.confirmBannerEl = this.diagPanelEl.createDiv({
			cls: "more-arrows-repair-confirm is-hidden"
		});
		this.diagListEl = this.diagPanelEl.createDiv({ cls: "more-arrows-manager-list" });

		this.refreshData();
		this.applyTabVisibility();
	}

	onClose() {
		this.contentEl.empty();
	}

	private switchTab(tab: "connections" | "diagnostics"): void {
		this.activeTab = tab;
		this.applyTabVisibility();
	}

	private applyTabVisibility(): void {
		const isConn = this.activeTab === "connections";
		this.connPanelEl.classList.toggle("is-hidden", !isConn);
		this.diagPanelEl.classList.toggle("is-hidden", isConn);
		this.tabConnBtn.classList.toggle("is-active", isConn);
		this.tabDiagBtn.classList.toggle("is-active", !isConn);
	}

	private getDocSnapshot(): {
		docText: string;
		documentId: string;
		isSourceMode: boolean;
		cursorFrom: number;
		cursorTo: number;
		hasFocus: boolean;
		capturedRev: CapturedEditorRevision;
	} {
		const isSourceMode = this.markdownView.getMode() === "source";
		const editor = this.markdownView.editor;
		const capturedRev = captureAuthoritativeEditorRevision(editor, this.markdownView);
		const docText = editor && isSourceMode ? capturedRev.docText : this.markdownView.getViewData();
		const cm = (editor as unknown as { cm?: EditorView } | undefined)?.cm;
		const sel = cm?.state?.selection?.main;
		const leafId = (this.markdownView.leaf as unknown as { id?: string })?.id ?? "leaf";
		const documentId = this.markdownView.file?.path ?? `untitled:${leafId}`;
		return {
			docText,
			documentId,
			isSourceMode,
			cursorFrom: sel ? sel.from : 0,
			cursorTo: sel ? sel.to : 0,
			hasFocus: Boolean(cm?.hasFocus),
			capturedRev
		};
	}

	private assertModalRevisionCurrent(
		snap: ReturnType<ConnectionManagerModal["getDocSnapshot"]>,
		actionLabel: string
	): boolean {
		const check = isCapturedRevisionCurrent(this.markdownView.editor, snap.capturedRev, false);
		if (!check.ok) {
			new Notice(
				check.reason === "ime-composing"
					? `Finish IME composition before ${actionLabel}.`
					: `Note changed since manager loaded; ${actionLabel} cancelled cleanly.`
			);
			this.close();
			return false;
		}
		return true;
	}

	private buildIdentityCheckFromRevision(rev: CapturedEditorRevision): AtomicMutationIdentityCheck {
		return {
			expectedCm: rev.cm ?? undefined,
			expectedDocumentId: rev.documentId,
			getDocumentId: rev.getDocumentId,
			expectedDocRef: rev.docRef ?? undefined,
			expectedDocText: rev.docText,
			requireNotComposing: true
		};
	}

	private jumpToOffset(offset: number): void {
		const editor = this.markdownView.editor;
		const cm = (editor as unknown as { cm?: EditorView } | undefined)?.cm;
		if (this.markdownView.getMode() === "source" && cm) {
			const clamped = Math.max(0, Math.min(offset, cm.state.doc.length));
			cm.dispatch({
				selection: { anchor: clamped, head: clamped },
				effects: EditorView.scrollIntoView(clamped, { y: "center" })
			});
			this.close();
			return;
		}
		this.close();
	}

	private resolveAnalysisForSnapshot(snap: ReturnType<ConnectionManagerModal["getDocSnapshot"]>): DocumentAnalysisSnapshot {
		if (
			this.cachedManagerSnapshot &&
			this.cachedManagerSnapshot.documentId === snap.documentId &&
			this.cachedManagerSnapshot.docRef === snap.capturedRev.docRef &&
			this.cachedManagerSnapshot.docText === snap.docText
		) {
			return this.cachedManagerSnapshot.analysisSnap;
		}
		const cm = (this.markdownView.editor as unknown as { cm?: EditorView } | undefined)?.cm;
		const lpCached = cm?.state ? getCachedLivePreviewScan(cm.state)?.snapshot : undefined;
		const analysisSnap =
			lpCached && cm?.state?.doc === snap.capturedRev.docRef && cm?.state?.doc?.toString() === snap.docText
				? lpCached
				: analyzeDocumentSnapshot(snap.docText);
		this.cachedManagerSnapshot = {
			documentId: snap.documentId,
			docRef: snap.capturedRev.docRef,
			docText: snap.docText,
			analysisSnap
		};
		return analysisSnap;
	}

	private refreshData(): void {
		this.cachedManagerSnapshot = null;
		this.pendingRepair = null;
		const snap = this.getDocSnapshot();
		const analysisSnap = this.resolveAnalysisForSnapshot(snap);
		this.renderConnectionsList(snap, analysisSnap);
		this.renderDiagnosticsList(snap, analysisSnap);
	}

	private renderConnectionsList(
		providedSnap?: ReturnType<ConnectionManagerModal["getDocSnapshot"]>,
		providedAnalysis?: DocumentAnalysisSnapshot
	): void {
		this.connListEl.empty();
		const snap = providedSnap ?? this.getDocSnapshot();
		const analysisSnap = providedAnalysis ?? this.resolveAnalysisForSnapshot(snap);
		const report = analysisSnap.diagnosticsReport;
		const groups = report.groups.filter((g) => g.start !== null);

		const filtered = groups.filter((g) => {
			if (!this.filterQuery) return true;
			const label = g.start?.data.label?.toLowerCase() ?? "";
			const typeStr = g.start?.data.type?.toLowerCase() ?? "";
			return (
				g.arrowId.toLowerCase().includes(this.filterQuery) ||
				label.includes(this.filterQuery) ||
				typeStr.includes(this.filterQuery)
			);
		});

		this.tabConnBtn.textContent = `Connections (${groups.length})`;

		if (filtered.length === 0) {
			this.connListEl.createEl("p", {
				text: groups.length === 0 ? "No resolved connections in this note." : "No matching connections.",
				cls: "more-arrows-manager-empty"
			});
			return;
		}

		for (const group of filtered) {
			this.renderGroupRow(group, snap, analysisSnap);
		}
	}

	private renderGroupRow(
		group: ResolvedConnectionGroup,
		snap: ReturnType<ConnectionManagerModal["getDocSnapshot"]>,
		analysisSnap: DocumentAnalysisSnapshot
	): void {
		const data = group.start!.data;
		const baseType = data.type || "margin";
		const arrowType = data.isBox
			? baseType === "margin"
				? "box"
				: `${baseType},box`
			: baseType;
		const descParts = [arrowType];
		if (data.lineStyle && data.lineStyle !== "solid") descParts.push(data.lineStyle);
		if (data.label) descParts.push(`"${data.label}"`);
		descParts.push(`${group.ends.length} target${group.ends.length === 1 ? "" : "s"}`);
		if (group.hasErrors) descParts.push("has diagnostics");

		const row = new Setting(this.connListEl).setDesc(descParts.join(" · "));
		row.nameEl.empty();
		const titleRow = row.nameEl.createDiv({ cls: "more-arrows-preset-row" });
		const dot = titleRow.createSpan({ cls: "more-arrows-preset-chip-dot" });
		dot.style.backgroundColor = colorToEffectiveColor(data.color, this.plugin.settings);
		titleRow.createSpan({ text: group.arrowId });

		row.addButton((btn) =>
			btn.setButtonText("Select").onClick(() => {
				if (snap.isSourceMode && !this.assertModalRevisionCurrent(snap, "selecting connection")) {
					return;
				}
				this.close();
				this.plugin.connectionController.selectConnectionInView(
					this.markdownView,
					group.arrowId,
					null
				);
			})
		);

		row.addButton((btn) =>
			btn.setButtonText("Jump").onClick(() => {
				if (snap.isSourceMode && !this.assertModalRevisionCurrent(snap, "jumping to arrow")) {
					return;
				}
				if (group.start) {
					this.jumpToOffset(group.start.from);
				}
			})
		);

		if (snap.isSourceMode) {
			row.addButton((btn) =>
				btn.setButtonText("Edit").onClick(() => {
					if (!this.assertModalRevisionCurrent(snap, `editing "${group.arrowId}"`)) {
						return;
					}
					this.close();
					new QuickInsertArrowModal(
						this.app,
						this.markdownView.editor,
						this.plugin,
						"edit",
						group.arrowId,
						snap.capturedRev
					).open();
				})
			);

			row.addButton((btn) =>
				btn.setButtonText("Reconnect…").onClick((ev) => {
					if (!this.assertModalRevisionCurrent(snap, `reconnecting "${group.arrowId}"`)) {
						return;
					}
					const menu = new Menu();
					menu.addItem((item) =>
						item
							.setTitle(
								group.ends.length > 1
									? `Move Shared Source (all ${group.ends.length} targets)`
									: "Move Source"
							)
							.onClick(() => {
								if (!this.assertModalRevisionCurrent(snap, `moving source of "${group.arrowId}"`)) {
									return;
								}
								this.close();
								if (
									this.plugin.connectionController.selectConnectionInView(
										this.markdownView,
										group.arrowId,
										null
									)
								) {
									this.plugin.connectionController.handleMoveSourceSelected();
								}
							})
					);
					const resolved = resolveGroupBranchRefs(
						snap.docText,
						group.arrowId,
						snap.documentId,
						0,
						{
							tokens: analysisSnap.tokens,
							blockInfo: analysisSnap.blockInfo,
							snapshot: analysisSnap
						}
					);
					resolved.branches.forEach((b, idx) => {
						const line = getLineNumberAtOffset(snap.docText, b.endOpen.from, analysisSnap.blockInfo);
						menu.addItem((item) =>
							item
								.setTitle(`Move Target ${idx + 1} (Line ${line})`)
								.onClick(() => {
									if (!this.assertModalRevisionCurrent(snap, `moving target of "${group.arrowId}"`)) {
										return;
									}
									this.close();
									if (
										this.plugin.connectionController.selectConnectionInView(
											this.markdownView,
											group.arrowId,
											idx
										)
									) {
										this.plugin.connectionController.handleMoveTargetSelected();
									}
								})
						);
					});
					menu.showAtMouseEvent(ev as MouseEvent);
				})
			);

			row.addButton((btn) =>
				btn
					.setButtonText(group.ends.length > 1 ? "Delete…" : "Delete")
					.setWarning()
					.onClick((ev) => {
						if (!this.assertModalRevisionCurrent(snap, `deleting "${group.arrowId}"`)) {
							return;
						}
						if (group.ends.length <= 1) {
							const changes = buildDeleteArrowChanges(snap.docText, group.arrowId, {
								precomputedSnapshot: analysisSnap
							});
							if (changes.length === 0) {
								new Notice(`Cannot delete arrow "${group.arrowId}": unverified or missing tags.`);
								return;
							}
							const outcome = applyAtomicTextChangesWithOutcome(
								this.markdownView.editor,
								changes,
								this.buildIdentityCheckFromRevision(snap.capturedRev)
							);
							if (outcome.status === "COMMITTED") {
								this.plugin.connectionController.refreshActiveDiagnosticsNow();
								new Notice(`Deleted arrow: ${group.arrowId}`);
								this.refreshData();
							} else if (outcome.status === "INDETERMINATE") {
								this.plugin.connectionController.refreshActiveDiagnosticsNow();
								new Notice(`Delete outcome for "${group.arrowId}" could not be verified; please review the note.`);
								this.refreshData();
							} else if (
								outcome.reason === "stale-revision" ||
								outcome.reason === "authoritative-identity-changed" ||
								outcome.reason === "ime-composing"
							) {
								new Notice(`Note changed since manager loaded; delete of "${group.arrowId}" cancelled cleanly.`);
								this.close();
							} else {
								new Notice(`Cannot delete arrow "${group.arrowId}": atomic editor transaction unavailable.`);
							}
							return;
						}
						const resolved = resolveGroupBranchRefs(
							snap.docText,
							group.arrowId,
							snap.documentId,
							0,
							{
								tokens: analysisSnap.tokens,
								blockInfo: analysisSnap.blockInfo,
								snapshot: analysisSnap
							}
						);
						const menu = new Menu();
						resolved.branches.forEach((b, idx) => {
							const line = getLineNumberAtOffset(snap.docText, b.endOpen.from, analysisSnap.blockInfo);
							menu.addItem((item) =>
								item.setTitle(`Delete Target ${idx + 1} (Line ${line})`).onClick(() => {
									if (!this.assertModalRevisionCurrent(snap, `deleting branch of "${group.arrowId}"`)) {
										return;
									}
									const built = buildDeleteBranchChanges(snap.docText, b, analysisSnap);
									if (built.ok && built.changes) {
										const outcome = applyAtomicTextChangesWithOutcome(
											this.markdownView.editor,
											built.changes,
											this.buildIdentityCheckFromRevision(snap.capturedRev)
										);
										if (outcome.status === "COMMITTED") {
											this.plugin.connectionController.refreshActiveDiagnosticsNow();
											new Notice(`Deleted Target ${idx + 1} of "${group.arrowId}"`);
											this.refreshData();
										} else if (outcome.status === "INDETERMINATE") {
											this.plugin.connectionController.refreshActiveDiagnosticsNow();
											new Notice(`Branch delete outcome for "${group.arrowId}" could not be verified; please review the note.`);
											this.refreshData();
										} else if (
											outcome.reason === "stale-revision" ||
											outcome.reason === "authoritative-identity-changed" ||
											outcome.reason === "ime-composing"
										) {
											new Notice(`Note changed since manager loaded; branch delete of "${group.arrowId}" cancelled cleanly.`);
											this.close();
										} else {
											new Notice("Cannot delete branch: atomic editor transaction unavailable.");
										}
									} else {
										new Notice(built.message ?? "Cannot delete branch.");
									}
								})
							);
						});
						menu.addSeparator();
						menu.addItem((item) =>
							item
								.setTitle(`Delete Entire Group (${group.arrowId})`)
								.onClick(() => {
									if (!this.assertModalRevisionCurrent(snap, `deleting group "${group.arrowId}"`)) {
										return;
									}
									const changes = buildDeleteArrowChanges(snap.docText, group.arrowId, {
										precomputedSnapshot: analysisSnap
									});
									if (changes.length === 0) {
										new Notice(`Cannot delete arrow group "${group.arrowId}": unverified or missing tags.`);
										return;
									}
									const outcome = applyAtomicTextChangesWithOutcome(
										this.markdownView.editor,
										changes,
										this.buildIdentityCheckFromRevision(snap.capturedRev)
									);
									if (outcome.status === "COMMITTED") {
										this.plugin.connectionController.refreshActiveDiagnosticsNow();
										new Notice(`Deleted arrow group: ${group.arrowId}`);
										this.refreshData();
									} else if (outcome.status === "INDETERMINATE") {
										this.plugin.connectionController.refreshActiveDiagnosticsNow();
										new Notice(`Delete outcome for "${group.arrowId}" could not be verified; please review the note.`);
										this.refreshData();
									} else if (
										outcome.reason === "stale-revision" ||
										outcome.reason === "authoritative-identity-changed" ||
										outcome.reason === "ime-composing"
									) {
										new Notice(`Note changed since manager loaded; delete of "${group.arrowId}" cancelled cleanly.`);
										this.close();
									} else {
										new Notice(`Cannot delete arrow group "${group.arrowId}": atomic editor transaction unavailable.`);
									}
								})
						);
						menu.showAtMouseEvent(ev as MouseEvent);
					})
			);
		}
	}

	private renderDiagnosticsList(
		providedSnap?: ReturnType<ConnectionManagerModal["getDocSnapshot"]>,
		providedAnalysis?: DocumentAnalysisSnapshot
	): void {
		this.diagListEl.empty();
		this.renderPendingRepairConfirm();

		const snap = providedSnap ?? this.getDocSnapshot();
		const analysisSnap = providedAnalysis ?? this.resolveAnalysisForSnapshot(snap);
		const report = analysisSnap.diagnosticsReport;
		const visible = getVisibleDiagnostics(
			report,
			snap.cursorFrom,
			snap.cursorTo,
			snap.hasFocus
		);

		this.tabDiagBtn.textContent = `Diagnostics (${visible.length})`;

		if (visible.length === 0) {
			this.diagListEl.createEl("p", {
				text: "No structural arrow issues detected in this note.",
				cls: "more-arrows-manager-empty"
			});
			return;
		}

		for (const diag of visible) {
			this.renderDiagnosticCard(diag, snap, analysisSnap);
		}
	}

	private renderPendingRepairConfirm(): void {
		this.confirmBannerEl.empty();
		if (!this.pendingRepair) {
			this.confirmBannerEl.classList.add("is-hidden");
			return;
		}
		this.confirmBannerEl.classList.remove("is-hidden");
		this.confirmBannerEl.createEl("div", {
			text: this.pendingRepair.preview,
			cls: "more-arrows-repair-confirm-text"
		});
		const btns = this.confirmBannerEl.createDiv({ cls: "more-arrows-repair-confirm-actions" });
		const confirmBtn = btns.createEl("button", { text: "Confirm Repair", cls: "mod-cta" });
		confirmBtn.type = "button";
		confirmBtn.addEventListener("click", () => {
			const pending = this.pendingRepair;
			this.pendingRepair = null;
			if (!pending) return;
			const revCheck = isCapturedRevisionCurrent(this.markdownView.editor, pending.capturedRev, false);
			if (!revCheck.ok) {
				new Notice(
					revCheck.reason === "ime-composing"
						? "Finish IME composition before applying repair."
						: "Note changed before repair confirmation; cancelled cleanly."
				);
				this.close();
				return;
			}
			const res = this.plugin.connectionController.handleDiagnosticsRepairCommit(
				this.markdownView.editor,
				pending.action,
				pending.capturedRev,
				pending.analysisSnap
			);
			new Notice(res.message);
			if (!res.ok) {
				this.close();
				return;
			}
			this.refreshData();
		});
		const cancelBtn = btns.createEl("button", { text: "Cancel" });
		cancelBtn.type = "button";
		cancelBtn.addEventListener("click", () => {
			this.pendingRepair = null;
			this.renderPendingRepairConfirm();
		});
	}

	private runOrConfirmRepair(
		action: GuidedRepairAction,
		snap: ReturnType<ConnectionManagerModal["getDocSnapshot"]>,
		analysisSnap: DocumentAnalysisSnapshot
	): void {
		if (!this.assertModalRevisionCurrent(snap, "applying repair")) {
			return;
		}
		const previewResult = buildGuidedRepairChanges(snap.docText, action, analysisSnap);
		if (!previewResult.ok || !previewResult.changes) {
			new Notice(previewResult.message ?? "Cannot repair this diagnostic automatically.");
			return;
		}
		if (previewResult.requiresConfirmation) {
			this.pendingRepair = {
				action,
				preview: previewResult.scopePreview ?? "Confirm repair?",
				capturedRev: snap.capturedRev,
				analysisSnap
			};
			this.renderPendingRepairConfirm();
			return;
		}
		const res = this.plugin.connectionController.handleDiagnosticsRepairCommit(
			this.markdownView.editor,
			action,
			snap.capturedRev,
			analysisSnap
		);
		new Notice(res.message);
		if (!res.ok) {
			this.close();
			return;
		}
		this.refreshData();
	}

	private renderDiagnosticCard(
		diag: StructuralDiagnostic,
		snap: ReturnType<ConnectionManagerModal["getDocSnapshot"]>,
		analysisSnap: DocumentAnalysisSnapshot
	): void {
		const card = this.diagListEl.createDiv({ cls: "more-arrows-diag-card" });
		const header = card.createDiv({ cls: "more-arrows-diag-header" });
		header.createSpan({
			text: diag.code,
			cls: `more-arrows-diag-badge is-${diag.severity}`
		});
		header.createSpan({
			text: `${diag.arrowId} · Line ${diag.line}`,
			cls: "more-arrows-diag-title"
		});
		card.createDiv({ text: diag.message, cls: "more-arrows-diag-message" });

		const actions = card.createDiv({ cls: "more-arrows-diag-actions" });
		const addBtn = (label: string, onClick: () => void, cls = "") => {
			const b = actions.createEl("button", { text: label, cls });
			b.type = "button";
			b.addEventListener("click", onClick);
		};

		addBtn("Jump", () => {
			if (snap.isSourceMode && !this.assertModalRevisionCurrent(snap, "jumping to diagnostic")) {
				return;
			}
			this.jumpToOffset(diag.from);
		});

		if (!snap.isSourceMode) {
			actions.createSpan({
				text: "Switch to Live Preview to repair.",
				cls: "more-arrows-diag-ro-hint"
			});
			return;
		}

		switch (diag.code) {
			case "unpaired-start": {
				addBtn(
					"Attach Destination…",
					() => {
						if (!this.assertModalRevisionCurrent(snap, "starting attach")) return;
						this.close();
						this.plugin.connectionController.startAttachMissing(this.markdownView, {
							arrowId: diag.arrowId,
							role: "target",
							mode: "attach-missing"
						});
					},
					"mod-cta"
				);
				if (diag.tokens[0]) {
					addBtn(
						"Delete Source Tag",
						() =>
							this.runOrConfirmRepair(
								{
									kind: "delete-unpaired-start",
									arrowId: diag.arrowId,
									token: diag.tokens[0]
								},
								snap,
								analysisSnap
							),
						"mod-warning"
					);
				}
				break;
			}
			case "orphan-end": {
				addBtn(
					diag.tokens.length > 1
						? `Attach Shared Source (${diag.tokens.length} targets)…`
						: "Attach Source…",
					() => {
						if (!this.assertModalRevisionCurrent(snap, "starting attach")) return;
						this.close();
						this.plugin.connectionController.startAttachMissing(this.markdownView, {
							arrowId: diag.arrowId,
							role: "source",
							mode: "attach-missing"
						});
					},
					"mod-cta"
				);
				if (diag.tokens.length === 1) {
					addBtn("Remove Orphan Tag", () =>
						this.runOrConfirmRepair(
							{
								kind: "remove-orphan-end",
								arrowId: diag.arrowId,
								token: diag.tokens[0]
							},
							snap,
							analysisSnap
						)
					);
				} else {
					diag.tokens.forEach((tok, idx) => {
						const ln = getLineNumberAtOffset(snap.docText, tok.from, analysisSnap.blockInfo);
						addBtn(`Remove #${idx + 1} (L${ln})`, () =>
							this.runOrConfirmRepair(
								{
									kind: "remove-orphan-end",
									arrowId: diag.arrowId,
									token: tok
								},
								snap,
								analysisSnap
							)
						);
					});
					addBtn(
						`Remove All ${diag.tokens.length} Orphans`,
						() =>
							this.runOrConfirmRepair(
								{
									kind: "remove-all-orphans",
									arrowId: diag.arrowId
								},
								snap,
								analysisSnap
							),
						"mod-warning"
					);
				}
				break;
			}
			case "duplicate-start": {
				diag.tokens.forEach((tok, idx) => {
					const ln = getLineNumberAtOffset(snap.docText, tok.from, analysisSnap.blockInfo);
					const labelPrefix = `S${idx + 1} (L${ln})`;
					addBtn(`Jump ${labelPrefix}`, () => {
						if (!this.assertModalRevisionCurrent(snap, "jumping to duplicate start")) return;
						this.jumpToOffset(tok.from);
					});
					addBtn(`Convert ${labelPrefix} → End`, () =>
						this.runOrConfirmRepair(
							{
								kind: "convert-duplicate-start-to-end",
								arrowId: diag.arrowId,
								token: tok
							},
							snap,
							analysisSnap
						)
					);
					addBtn(`Split ${labelPrefix} → New ID`, () =>
						this.runOrConfirmRepair(
							{
								kind: "split-duplicate-start-to-new-id",
								arrowId: diag.arrowId,
								token: tok
							},
							snap,
							analysisSnap
						)
					);
				});
				break;
			}
			case "unclosed-box": {
				if (diag.tokens[0]) {
					addBtn("Jump After Opening", () => {
						if (!this.assertModalRevisionCurrent(snap, "jumping after unclosed box")) return;
						this.jumpToOffset(diag.tokens[0].to);
					});
					if (!diag.ambiguous) {
						addBtn(
							"Re-select Box Text…",
							() => {
								if (!this.assertModalRevisionCurrent(snap, "starting box re-select")) return;
								this.close();
								this.plugin.connectionController.startAttachMissing(this.markdownView, {
									arrowId: diag.arrowId,
									role: "target",
									mode: "reselect-unclosed-box",
									unclosedToken: diag.tokens[0]
								});
							},
							"mod-cta"
						);
						addBtn(
							"Remove Broken Opening",
							() =>
								this.runOrConfirmRepair(
									{
										kind: "remove-unclosed-box-open",
										arrowId: diag.arrowId,
										token: diag.tokens[0]
									},
									snap,
									analysisSnap
								),
							"mod-warning"
						);
					} else {
						actions.createSpan({
							text: "Ambiguous nested/interleaved same-ID box; edit manually.",
							cls: "more-arrows-diag-ro-hint"
						});
					}
				}
				break;
			}
			case "stray-box-closing": {
				if (diag.tokens[0]) {
					addBtn("Remove Stray Closing Tag", () =>
						this.runOrConfirmRepair(
							{
								kind: "remove-stray-closing",
								arrowId: diag.arrowId,
								token: diag.tokens[0]
							},
							snap,
							analysisSnap
						)
					);
				}
				break;
			}
			case "empty-box": {
				if (diag.emptyInnerRange) {
					addBtn("Place Cursor Inside", () => {
						if (!this.assertModalRevisionCurrent(snap, "moving cursor into empty box")) return;
						this.jumpToOffset(diag.emptyInnerRange!.from);
					});
				}
				addBtn(
					"Delete Group",
					() => {
						if (!this.assertModalRevisionCurrent(snap, `deleting empty box "${diag.arrowId}"`)) {
							return;
						}
						const changes = buildDeleteArrowChanges(snap.docText, diag.arrowId, {
							precomputedSnapshot: analysisSnap
						});
						if (changes.length === 0) {
							new Notice(`Cannot delete arrow "${diag.arrowId}": unverified or missing tags.`);
							return;
						}
						const outcome = applyAtomicTextChangesWithOutcome(
							this.markdownView.editor,
							changes,
							this.buildIdentityCheckFromRevision(snap.capturedRev)
						);
						if (outcome.status === "COMMITTED") {
							this.plugin.connectionController.refreshActiveDiagnosticsNow();
							this.refreshData();
						} else if (outcome.status === "INDETERMINATE") {
							this.plugin.connectionController.refreshActiveDiagnosticsNow();
							new Notice(`Delete outcome for "${diag.arrowId}" could not be verified; please review the note.`);
							this.refreshData();
						} else if (
							outcome.reason === "stale-revision" ||
							outcome.reason === "authoritative-identity-changed" ||
							outcome.reason === "ime-composing"
						) {
							new Notice(`Note changed since manager loaded; delete of "${diag.arrowId}" cancelled cleanly.`);
							this.close();
						} else {
							new Notice(`Cannot delete arrow "${diag.arrowId}": atomic editor transaction unavailable.`);
						}
					},
					"mod-warning"
				);
				break;
			}
		}
	}
}

export interface AmbiguousDollarQuickFixParams {
	targetOffset: number;
	expectedDocText: string;
	userConfirmed: boolean;
	isComposing?: boolean;
	expectedCm?: unknown;
	expectedDocumentId?: string | null;
	getDocumentId?: () => string | null;
	expectedDocRef?: unknown;
	precomputedSnapshot?: DocumentAnalysisSnapshot;
}

export interface AmbiguousDollarQuickFixResult {
	ok: boolean;
	applied: boolean;
	reason?: string;
	outcome?: AtomicMutationOutcome;
	postSnapshot?: DocumentAnalysisSnapshot;
}

function readLiveEditorDoc(editor: Editor): string | null {
	try {
		const cm = (editor as unknown as { cm?: EditorView })?.cm;
		if (cm?.state && typeof cm.state.doc?.toString === "function") {
			return cm.state.doc.toString();
		}
		if (typeof editor?.getValue === "function") {
			return editor.getValue();
		}
	} catch {
		return null;
	}
	return null;
}

/**
 * Applies a source-native literal `$` backslash escape ONLY after explicit user
 * confirmation, checking IME composition state, revision identity, target offset
 * validity, atomic CM6 transaction commit, and post-edit re-analysis.
 */
export function executeAmbiguousDollarQuickFix(
	editor: Editor,
	params: AmbiguousDollarQuickFixParams
): AmbiguousDollarQuickFixResult {
	if (params.userConfirmed !== true) {
		return { ok: false, applied: false, reason: "user-cancelled" };
	}

	const cm = (editor as unknown as { cm?: { composing?: boolean; state?: { doc?: unknown } } })?.cm;
	if (params.isComposing || Boolean(cm?.composing)) {
		return { ok: false, applied: false, reason: "ime-composing" };
	}
	if (params.expectedCm !== undefined && params.expectedCm !== null && cm !== params.expectedCm) {
		return { ok: false, applied: false, reason: "authoritative-identity-changed" };
	}
	if (params.expectedDocumentId !== undefined && params.expectedDocumentId !== null && params.getDocumentId) {
		try {
			if (params.getDocumentId() !== params.expectedDocumentId) {
				return { ok: false, applied: false, reason: "authoritative-identity-changed" };
			}
		} catch {
			return { ok: false, applied: false, reason: "authoritative-identity-changed" };
		}
	}
	if (
		params.expectedDocRef !== undefined &&
		params.expectedDocRef !== null &&
		cm?.state?.doc !== params.expectedDocRef
	) {
		return { ok: false, applied: false, reason: "stale-revision" };
	}

	const liveText = readLiveEditorDoc(editor);
	if (liveText === null || liveText !== params.expectedDocText) {
		return { ok: false, applied: false, reason: "stale-revision" };
	}

	const built = buildAmbiguousDollarQuickFixChanges(
		liveText,
		params.targetOffset,
		params.precomputedSnapshot
	);
	if (!built.ok || !built.changes || built.changes.length === 0) {
		return { ok: false, applied: false, reason: built.reason ?? "invalid-target" };
	}

	const outcome = applyAtomicTextChangesWithOutcome(editor, built.changes, {
		expectedCm: params.expectedCm ?? (cm ?? undefined),
		expectedDocumentId: params.expectedDocumentId,
		getDocumentId: params.getDocumentId,
		expectedDocRef: params.expectedDocRef,
		expectedDocText: params.expectedDocText,
		requireNotComposing: true
	});
	if (outcome.status !== "COMMITTED") {
		return {
			ok: false,
			applied: false,
			reason: outcome.reason ?? "commit-failed",
			outcome
		};
	}

	const afterText = readLiveEditorDoc(editor);
	const postSnapshot = afterText !== null ? analyzeDocumentSnapshot(afterText) : undefined;
	return {
		ok: true,
		applied: true,
		outcome,
		postSnapshot
	};
}

export class AmbiguousDollarQuickFixModal extends Modal {
	private editor: Editor;
	private plugin: ArrowsPlugin;

	constructor(app: App, editor: Editor, plugin: ArrowsPlugin) {
		super(app);
		this.editor = editor;
		this.plugin = plugin;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();

		const capturedRev = captureAuthoritativeEditorRevision(this.editor);
		const docText = capturedRev.docText;
		const cm = capturedRev.cm as EditorView | null;
		const lpCached = cm?.state ? getCachedLivePreviewScan(cm.state)?.snapshot : undefined;
		const snapshot =
			lpCached && cm?.state?.doc === capturedRev.docRef
				? lpCached
				: analyzeDocumentSnapshot(docText);
		const targets: AmbiguousDollarQuickFixTarget[] = findAmbiguousDollarQuickFixTargets(
			docText,
			snapshot
		);

		contentEl.createEl("h3", { text: "Resolve Ambiguous '$' Delimiter" });
		if (targets.length === 0) {
			contentEl.createEl("p", {
				text: "No suitable ambiguous literal '$' delimiter conflicts found in this note."
			});
			const closeBtn = contentEl.createEl("button", { text: "Close" });
			closeBtn.addEventListener("click", () => this.close());
			return;
		}

		contentEl.createEl("p", {
			text: "Confirm escaping a literal '$' with a backslash (\\$) to resolve math-vs-code delimiter ambiguity:"
		});

		for (const target of targets) {
			const row = new Setting(contentEl)
				.setName(`Line ${target.line} (offset ${target.offset})`)
				.setDesc(target.snippet);
			row.addButton((btn) =>
				btn
					.setButtonText("Escape literal '$' (\\$)")
					.setCta()
					.onClick(() => {
						const res = executeAmbiguousDollarQuickFix(this.editor, {
							targetOffset: target.offset,
							expectedDocText: capturedRev.docText,
							userConfirmed: true,
							expectedCm: capturedRev.cm ?? undefined,
							expectedDocumentId: capturedRev.documentId,
							getDocumentId: capturedRev.getDocumentId,
							expectedDocRef: capturedRev.docRef ?? undefined,
							precomputedSnapshot: snapshot
						});
						if (res.applied) {
							new Notice(`Escaped literal '$' at Line ${target.line}.`);
							this.plugin.connectionController.refreshActiveDiagnosticsNow();
							this.close();
						} else {
							new Notice(`Quick Fix aborted safely (${res.reason ?? "unknown"}).`);
							this.close();
						}
					})
			);
		}

		new Setting(contentEl).addButton((btn) =>
			btn.setButtonText("Cancel").onClick(() => this.close())
		);
	}

	onClose() {
		this.contentEl.empty();
	}
}
