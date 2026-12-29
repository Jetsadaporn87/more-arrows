import {
	analyzeDocumentSnapshot,
	buildDeleteBranchChanges,
	DocumentAnalysisSnapshot,
	DocumentArrowToken,
	getLineNumberAtOffset,
	resolveGroupBranchRefs,
	TextChangeSpec
} from "./arrowDocumentOps";
import { serializeArrowEndTag } from "./utils";

export interface BranchPoint {
	line: number;
	offset: number;
	text: string;
	ordinal: number | null;
}

export interface InspectorGroup {
	id: string;
	color?: string;
	label?: string;
	source: BranchPoint;
	ends: BranchPoint[];
	reverse: boolean;
	canAppend: boolean;
}

export function inspectorGroups(doc: string, snapshot: DocumentAnalysisSnapshot): InspectorGroup[] {
	const lines = snapshot.blockInfo.lineStarts;
	const byLine = new Map<number, DocumentArrowToken[]>();
	const lineOf = (at: number) => getLineNumberAtOffset(doc, at, snapshot.blockInfo) - 1;
	for (const token of snapshot.tokens) {
		const line = lineOf(token.from);
		const list = byLine.get(line) ?? [];
		list.push(token);
		byLine.set(line, list);
	}
	function point(open: DocumentArrowToken, close: DocumentArrowToken | null, ordinal: number | null) {
		const line = lineOf(open.from);
		const tokens = byLine.get(line)!;
		const i = tokens.indexOf(open);
		const start = tokens[i - 1]?.to ?? lines[line];
		const end = tokens[i + 1]?.from ?? lines[line + 1] ?? doc.length;
		const trim = (str: string) => str.replace(/^\s*(?:[-+*#>]+|\d+[.)])\s+/, "").trim();
		const before = trim(doc.slice(start, open.from));
		const after = trim(doc.slice(open.to, end));
		const raw = close
			? doc.slice(open.to, close.from)
			: before && !/^[-→+>.,:]+$/.test(before)
				? before
				: after;
		const text = raw.replace(/\s+/g, " ").trim().slice(0, 160) || "บรรทัด " + (line + 1);
		return { line, offset: open.from, text, ordinal };
	}
	const result: InspectorGroup[] = [];
	for (const g of snapshot.diagnosticsReport.groups) {
		if (
			!g.start ||
			g.hasErrors ||
			g.duplicateStarts.length ||
			!g.ends.length ||
			snapshot.uncertainArrowIds.has(g.arrowId)
		)
			continue;
		const data = g.start.data;
		result.push({
			id: g.arrowId,
			label: data.label,
			color: data.color,
			source: point(g.start, g.startClose, null),
			ends: g.ends.map((e) => point(e.open, e.close, e.branchOrdinal)),
			reverse:
				data.arrowArrowhead === "arrow" &&
				g.ends.every((e) => e.open.data.arrowArrowhead === "no-arrow"),
			canAppend:
				!data.isBox &&
				!!insertionAnchor(doc, snapshot, g.ends[g.ends.length - 1].open) &&
				data.arrowArrowhead !== "arrow" &&
				g.ends.every(
					(e) => !e.open.data.isBox && !e.close && e.open.data.arrowArrowhead !== "no-arrow"
				)
		});
	}
	return result;
}

// The proposal is valid only for this exact snapshot. Recheck the CM document
// identity when the user confirms. Never infer an editable range from the DOM.
export function proposeBranchChange(
	doc: string,
	snapshot: DocumentAnalysisSnapshot,
	id: string,
	ordinal: number | null,
	idea?: string
): TextChangeSpec[] | null {
	if (snapshot.analysisIncomplete || !snapshot.inventoryComplete || snapshot.uncertainArrowIds.has(id))
		return null;
	const { valid, group, branches } = resolveGroupBranchRefs(doc, id, "inspector", 0, {
		snapshot,
		tokens: snapshot.tokens,
		blockInfo: snapshot.blockInfo
	});
	if (!valid || !group?.start || group.hasErrors) return null;
	if (idea === undefined) {
		if (ordinal === null || !branches[ordinal] || branches.length < 2) return null;
		const built = buildDeleteBranchChanges(doc, branches[ordinal], snapshot);
		return built.ok && built.scope === "branch" ? (built.changes ?? null) : null;
	}
	const text = idea.trim();
	if (
		!text ||
		text.length > 120 ||
		/[\r\n{}<>$*_`|\[\]\\~\u0000-\u001f]/.test(idea) ||
		/^(?:[-+>#]|\d+[.)])\s/.test(text)
	)
		return null;
	const item = inspectorGroups(doc, snapshot).find((g) => g.id === id);
	if (!item?.canAppend) return null;
	const last = group.ends[group.ends.length - 1].open;
	const anchor = insertionAnchor(doc, snapshot, last);
	if (!anchor) return null;
	const { at, bullet, prior } = anchor;
	const marker = serializeArrowEndTag({ identifier: id });
	const insert =
		(doc.includes("\r\n") ? "\r\n" : "\n") +
		bullet[0] +
		(prior.trim() === bullet[1] ? marker + text : text + " " + marker);
	const next = analyzeDocumentSnapshot(doc.slice(0, at) + insert + doc.slice(at));
	const updated = next.diagnosticsReport.groups.find((g) => g.arrowId === id);
	if (
		!updated ||
		updated.hasErrors ||
		next.analysisIncomplete ||
		!next.inventoryComplete ||
		next.uncertainArrowIds.has(id) ||
		updated.ends.length !== branches.length + 1 ||
		updated.ends[branches.length].open.from !== at + insert.indexOf(marker) ||
		next.tokens.length !== snapshot.tokens.length + 1
	)
		return null;
	const untouched = next.tokens.filter((t) => t.from !== at + insert.indexOf(marker));
	if (
		!snapshot.tokens.every(
			(t, i) =>
				untouched[i]?.raw === t.raw &&
				untouched[i].from === t.from + (t.from >= at ? insert.length : 0)
		)
	)
		return null;
	return [{ from: at, to: at, insert }];
}

function insertionAnchor(doc: string, snapshot: DocumentAnalysisSnapshot, last: DocumentArrowToken) {
	const line = getLineNumberAtOffset(doc, last.from, snapshot.blockInfo) - 1;
	const end = doc.indexOf("\n", last.to);
	const at = end < 0 ? doc.length : end - (doc[end - 1] === "\r" ? 1 : 0);
	const prior = doc.slice(snapshot.blockInfo.lineStarts[line], last.from);
	// Only a single, top-level bullet with a leading or trailing point is safe.
	const bullet = /^([-+*]) +/.exec(prior);
	const following = doc
		.slice(
			snapshot.blockInfo.lineStarts[line + 1] ?? doc.length,
			snapshot.blockInfo.lineStarts[line + 2] ?? doc.length
		)
		.trimEnd();
	if (
		!bullet ||
		(prior.trim() !== bullet[1] && doc.slice(last.to, at).trim()) ||
		(following && !/^[-+*] +/.test(following))
	)
		return null;
	return { at, bullet, prior };
}
