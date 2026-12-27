import { analyzeDocumentSnapshot, isRangeInUnsafeMarkdown } from "./arrowDocumentOps";

// Independent, portable HTML spans. No arrow ID, synthetic endpoint or repair action.
export type AnnotationKind = "box" | "brace";
const opening = { box: '<span class="ma-note-box">', brace: '<span class="ma-note-brace">' };
const closing = "</span>";
const limit = 4096;
const labelOpen = '<span class="ma-brace-label">';
export type BraceAlign = "left" | "center" | "right";
const braceTags = {
	left: opening.brace,
	center: '<span class="ma-note-brace ma-align-center">',
	right: '<span class="ma-note-brace ma-align-right">'
};
interface Annotation {
	align: BraceAlign;
	label?: { kind: "text"; value: string; to: number };
	kind: AnnotationKind;
	from: number;
	to: number;
	start: number;
	end: number;
}

function plain(text: string, kind: AnnotationKind): boolean {
	if (!text.trim() || text.length > limit || /[<>{}\r]/.test(text)) return false;
	if (!text.includes("\n")) return true;
	return kind === "brace" && text.split("\n").every(line =>
		line.trim() && !/^(?:\t| {4}|\s*(?:#|[-+*]\s|\d+[.)]\s|\||={2,}|-{2,}))/.test(line)
	);
}

// Protect the opening and closing YAML delimiters too. An unfinished header
// makes the remainder ambiguous, so do not offer any annotation edits.
function bodyStart(doc: string): number {
	const opening = /^\uFEFF?---[ \t]*(?:\r?\n|$)/.exec(doc);
	if (!opening) return 0;
	const end = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/gm;
	end.lastIndex = opening[0].length;
	return end.test(doc) ? end.lastIndex : doc.length;
}

function blockPrefix(line: string, allowNestedList = false): number {
	// The caller checks code exclusions against the full document. Only
	// relax indentation for a concrete list marker, never for a move.
	if (allowNestedList) {
		const nested = /^[ \t]+(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[^\]]?\][ \t]+)?/.exec(line);
		if (nested && !/^(?:[-=*_]\s*){3,}$/.test(line.trimStart())) return nested[0].length;
	}
	if (/^(?: {4}|\t| {0,3}>| {0,3}(?:[-=*_]\s*){3,}$| {0,3}=+\s*$)/.test(line)) return Infinity;
	return /^ {0,3}(?:#{1,6}|[-+*]|\d{1,9}[.)])(?:[ \t]+|$)(?:\[[^\]]?\][ \t]+)?/.exec(line)?.[0].length ?? 0;
}

// Inspect whole lines so a partial selection cannot hide a Markdown delimiter.
function safeContext(doc: string, from: number, to: number, mode: "wrap" | "move" | "label" = "wrap"): boolean {
	const start = from ? doc.lastIndexOf("\n", from - 1) + 1 : 0;
	const end = doc.indexOf("\n", to);
	const lineEnd = end < 0 ? doc.length : end;
	const line = mode === "label"
		? doc.slice(start, from) + "annotation" + doc.slice(to, lineEnd)
		: doc.slice(start, lineEnd);
	const moving = mode === "move";
	const offset = from - start;
	if (moving) {
		const after = line.slice(0, offset) + line.slice(to - start);
		if (blockPrefix(after) || (start === 0 && /^---[ \t]*$/.test(after))) return false;
	}
	for (const [index, part] of line.split("\n").entries()) {
		const prefix = blockPrefix(part, !moving);
		if (prefix && (moving || index || offset < prefix)) return false;
		const body = part.slice(prefix)
			.replace(/<span class="ma-(?:note-box|note-brace(?: ma-align-(?:center|right))?|brace-label)">|<\/span>/g, "");
		if (/[\[\]|*_`~\\$<>]/.test(body) || /(?:^|\s)#[^\s#]/.test(body)) return false;
	}
	return true;
}

export function readAnnotations(doc: string, snapshot = analyzeDocumentSnapshot(doc)): Annotation[] {
	const result: Annotation[] = [];
	if (snapshot.analysisIncomplete || doc.length !== snapshot.docLength) return result;
	let pos = bodyStart(doc);
	while ((pos = doc.indexOf("<span ", pos)) !== -1) {
		const from = pos;
		pos += 6;
		const align = doc.startsWith(braceTags.center,from) ? "center" :
			doc.startsWith(braceTags.right,from) ? "right" : "left";
		const kind = doc.startsWith(opening.box, from) ? "box" :
			doc.startsWith(braceTags[align], from) ? "brace" : null;
		if (!kind) continue;
		const start = from + (kind === 'brace' ? braceTags[align] : opening.box).length;
		let end = start;
		while (end < doc.length && end - start <= limit && doc[end] !== "<") end++;
		if (!doc.startsWith(closing, end) || !plain(doc.slice(start, end), kind)) continue;
		const to = end + closing.length;
		pos = to;
		if (isRangeInUnsafeMarkdown(doc, from, to, snapshot)) continue;
		const item: Annotation = {kind,from,to,start,end,align};
		if (kind === "brace" && doc.startsWith(labelOpen,to)) {
			const at = to + labelOpen.length;
			const raw = doc.slice(at,at+1024);
			const len = raw.indexOf(closing);
			const value = raw.slice(0,len).replace(/&#10;/g,"\n");
			const finish = at + len + closing.length;
			if (len < 1 || !validLabel(value) || isRangeInUnsafeMarkdown(doc,to,finish,snapshot)) continue;
			item.label = {kind:"text",value,to:finish};
			pos = finish;
		}
		result.push(item);
	}
	return result;
}

export function planAnnotation(doc: string, from: number, to: number, kind: AnnotationKind) {
	if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > doc.length ||
		from < bodyStart(doc) || from >= to || to - from > limit + 64) return null;
	const snapshot = analyzeDocumentSnapshot(doc);
	if (snapshot.analysisIncomplete || isRangeInUnsafeMarkdown(doc, from, to, snapshot)) return null;
	let text = doc.slice(from, to);
	let remove = false;
	let existing = false;
	for (const item of readAnnotations(doc, snapshot)) {
		if ((item.label?.to ?? item.to) <= from || item.from >= to) continue;
		if (item.label) return null;
		if ((from !== item.start || to !== item.end) && (from !== item.from || to !== item.to)) return null;
		text = doc.slice(item.start, item.end);
		from = item.from;
		to = item.to;
		existing = true;
		remove = item.kind === kind;
		break;
	}
	if (!plain(text, kind) || (!existing && !safeContext(doc, from, to))) return null;
	// Wrapping delimiters would change how Markdown interprets the note.
	if (!remove && /[\[\]|\x60]/.test(text)) return null;
	// Avoid splitting HTML, Markdown link destinations or UTF-16 pairs.
	const lineStart = doc.lastIndexOf("\n", from - 1) + 1;
	const lineEnd = doc.indexOf("\n", to);
	const left = doc.slice(lineStart, from);
	const right = doc.slice(to, lineEnd < 0 ? doc.length : lineEnd);
	if (left.lastIndexOf("<") > left.lastIndexOf(">") || /\]\([^)]*$/.test(left) ||
		/[\\\ud800-\udbff]$/.test(left) || /^[\udc00-\udfff]/.test(right)) return null;
	if (!remove && (left.lastIndexOf("[") > left.lastIndexOf("]") ||
		(!left && /^(?:#{1,6} |[-+*] |\d+[.)] |---$)/.test(text)))) return null;
	const insert = remove ? text : opening[kind] + text + closing;
	return { from, to, insert };
}

function validLabel(s: string) {
	return s.length <= 160 && !!s.trim() && !/[<>{}\[\]\x60*$~\\|\r]|&(?:#|\w+;)/.test(s)
		&& s.split("\n").every(line=>!!line.trim());
}

export function ownBraceLine(doc: string, item: Annotation) {
	const end = item.label?.to ?? item.to;
	return (!item.from || doc[item.from-1] === "\n") && (end === doc.length || doc[end] === "\n");
}

type LabelInput = string | {from:number;to:number} | null;

export function planBraceLabel(doc: string, at: number, input: LabelInput, align?: BraceAlign) {
	return prepareBraceLabel(doc, at)?.plan(input, align) ?? null;
}

// Keep the analysis scoped to the captured document for this modal only.
export function prepareBraceLabel(doc: string, at: number) {
	const snapshot = analyzeDocumentSnapshot(doc);
	const items = readAnnotations(doc, snapshot);
	const item = items.find(a => a.from === at && a.kind === "brace");
	if (!item || !safeContext(doc, item.from, item.label?.to ?? item.to, "label")) return null;
	return {
		item,
		plan: (input: LabelInput, align?: BraceAlign) =>
			buildLabelPlan(doc, item, items, snapshot, input, align)
	};
}

function buildLabelPlan(doc: string, item: Annotation, items: Annotation[],
	snapshot: ReturnType<typeof analyzeDocumentSnapshot>, input: LabelInput, align?: BraceAlign) {
	const changes: {from:number;to:number;insert:string}[] = [];
	if (align && align !== item.align) {
		if (!ownBraceLine(doc,item) || !["left","center","right"].includes(align)) return null;
		changes.push({from:item.from,to:item.start,insert:braceTags[align]});
	}
	if (input === null) return changes;
	let value: string;
	if (typeof input === "string") value = input.trim();
	else {
		const {from,to} = input;
		if (item.label || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > doc.length ||
			from < bodyStart(doc) || from >= to || to-from > 160 || !safeContext(doc, from, to, "move") || isRangeInUnsafeMarkdown(doc,from,to,snapshot) ||
			items.some(a=>from < (a.label?.to ?? a.to) && to > a.from)) return null;
		const end = doc.indexOf("\n",to);
		const line = doc.slice(doc.lastIndexOf("\n",from-1)+1,end < 0 ? doc.length : end);
		if (/[<>{}\[\]\x60*$~\\|_#]|^\s*(?:[-+] |\d+[.)] )/m.test(line) ||
			/[\ud800-\udbff]/.test(doc.charAt(from-1)) || /[\udc00-\udfff]/.test(doc.charAt(to))) return null;
		value = doc.slice(from,to);
		if (!value.trim()) return null;
		changes.push({from,to,insert:""});
	}
	if (value && !validLabel(value)) return null;
	const insert = value ? labelOpen + value.replace(/\n/g,"&#10;") + closing : "";
	changes.push({from:item.to,to:item.label?.to ?? item.to,insert});
	return changes.sort((a,b)=>a.from-b.from);
}
