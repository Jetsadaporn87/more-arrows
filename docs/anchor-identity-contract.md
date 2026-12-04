# MoreArrows V3 — Anchor Identity Contract

**Status:** Phase 0 Draft (Pending Owner Design Approval)  
**Scope:** Architectural contract for anchor identity, edge identity, lifetime, offset mapping, duplicate/orphan handling, backward compatibility, and Phase 5 cross-note boundary constraints.  
**Non-Goal:** This document does **not** rewrite V1/V2 arrow syntax, does **not** implement Phase 4/5 features, and does **not** finalize Phase 5 cross-note syntax, storage layout, or reference resolution mechanisms.

---

## 1. Purpose & Design Principle

In MoreArrows V1 and V2, arrow tags such as `{a1|#1e90ff}` and `{a1}` conflate two distinct concepts:

1. **Edge Identity (`edgeId`)** — the identity of a visual connection (start tag, end tag(s), optional box wrappers, style, and label).
2. **Anchor / Node Identity** — the identity of a text point or text span in a note that one or more connections attach to.

Conflating these works well for simple visual arrows, and **all existing V1/V2 notes must remain 100% readable and editable without migration**. However, V3 introduces multi-step interactive editing (Phases 1–2), shared branch visualization (Phase 3), semantic knowledge graphs (Phase 4), and cross-document connections (Phase 5). Without an explicit identity contract, later phases risk offset corruption, unstable graph exports, nested tag proliferation, or destructive syntax rewrites.

**Core Invariant:** Markdown text inside the user's vault notes is the **sole durable source of truth**. Runtime caches, DOM handles, and derived graphs are ephemeral projections of Markdown.

---

## 2. Identity Taxonomy: Edge vs Snapshot-Scoped Virtual Node vs Persistent Node

MoreArrows V3 strictly separates **three** identity classes with different stability guarantees:

| Identity Class | Introduced In | Scope & Stability Guarantee | Durable Across Edits / Movement? | Permitted Uses |
| :--- | :--- | :--- | :--- | :--- |
| **Edge Identity (`edgeId`)** | V1 / V2 (`{id\|...}`) | Identifies an arrow/connection within a note. Persists across style/label/endpoint edits until renamed or deleted. | Yes (while its tags remain in Markdown). | V1/V2/V3 rendering, focus, atomic edit/delete, reconnect (Phase 2), diagnostics (Phase 2), shared branch grouping (Phase 3). |
| **Snapshot-Scoped Virtual Node Identity** | Phase 4 (derived projection for legacy endpoints) | Ephemeral identifier deterministically derived from a **single document snapshot** for V1/V2 endpoints that lack an explicit node anchor. | **No.** Never guaranteed stable after text edits, insertion/deletion, tag reordering, or text movement. | Intra-snapshot graph construction and deterministic JSON export of a fixed document snapshot **only**. Must **never** be persisted as a durable reference or used for cross-note links. |
| **Persistent Node Identity (`nodeId`)** | Phase 4 (opt-in explicit anchor) | Explicit, edge-independent anchor identity committed to Markdown. Remains independent of which edges attach to or detach from it. | **Yes** (within its note, across surrounding edits, edge edits, edge deletion, and reconnection, until the anchor itself is removed). | Multi-edge shared anchors without nested box wrappers, persistent semantic node references (Phase 4), and prerequisite target for cross-note connections (Phase 5). |

### 2.1 Critical Stability Boundary (Virtual vs Persistent Nodes)

- **Snapshot-Scoped Virtual Node Identity:** When Phase 4 builds a semantic graph or JSON export for a legacy V1/V2 note containing `{a1|#1e90ff} ... {a1}`, each legacy endpoint has no explicit node anchor in Markdown. A deterministic virtual identifier may be synthesized for that **specific parsed snapshot** (e.g., from canonical scan order within that snapshot) so repeated exports of the identical text produce identical output.
  - **No stability guarantee across edits:** Editing surrounding text, inserting another endpoint before an existing one, splitting paragraphs, or moving text may change a virtual node's derived ID. Consumers and Phase 4/5 code **must treat virtual node IDs as snapshot-local and non-persistent**.
- **Persistent Node Identity:** Stability across edits, movement within a note, and independent edge lifecycles is guaranteed **only** for explicit Persistent Node Identities introduced in Phase 4. Multiple edges may reference the same Persistent Node Identity without duplicating or nesting `{id|box}...{/id}` tags, and deleting an edge must never destroy an explicit Persistent Node anchor.

---

## 3. Identity Lifetime

1. **Edge (`edgeId`) Lifetime**
   - **Creation:** Begins when an arrow start token is committed to Markdown (via manual typing, Quick Insert, or Phase 1 Connect Mode).
   - **Mutation:** Editing color, box color, arrow type, track, line style, label, orientation, or reconnecting an endpoint (Phase 2) preserves `edgeId` unless the user explicitly renames it.
   - **Termination:** Ends when all tokens for `edgeId` are deleted (via `buildDeleteArrowChanges()` in `src/arrowDocumentOps.ts` or manual edit). Deleting a box arrow must always preserve inner wrapped text verbatim.
2. **Snapshot-Scoped Virtual Node Lifetime**
   - **Creation:** Synthesized in memory from a single parsed snapshot produced by `scanDocumentArrowTokens(docText)`.
   - **Termination:** Invalidated immediately upon any document edit, reload, or switch. Never cached as a durable identifier across revisions.
3. **Persistent Node (`nodeId`) Lifetime (Phase 4+)**
   - **Creation:** Begins when an explicit node anchor is committed in Markdown.
   - **Mutation:** Independent of edge creation, edge modification, edge reconnection, or edge deletion. Moving the anchored text together with its Markdown anchor preserves its `nodeId`.
   - **Termination:** Ends only when the explicit anchor token is removed from Markdown.

---

## 4. Offset Mapping & Stale-Offset Safety

All token positions (`from`, `to`) returned by `scanDocumentArrowTokens()` in `src/arrowDocumentOps.ts` are **ephemeral character offsets bound to one exact document revision**.

### 4.1 Single-Step Edits (V2 & Phase 0–4)

- Multi-point document mutations (start tag, all matching end tags, and `{/id}` box closings) **must** be computed against the current document text and dispatched as a **single CodeMirror 6 transaction** via `cm.dispatch({ changes })` (implemented in `applyAtomicTextChanges()` in `src/quickInsertModal.ts` and `buildEditArrowChanges()` / `buildDeleteArrowChanges()` in `src/arrowDocumentOps.ts`).
- A single CM6 transaction guarantees atomic single-step `Undo` / `Redo` (`Cmd+Z` / `Cmd+Shift+Z`) and prevents offset drift between sequential replacements.

### 4.2 Multi-Step Interactive Sessions (Phase 1 Connect Mode & Phase 2 Reconnect)

When an interactive workflow spans multiple user actions (for example: selecting a source, scrolling, and selecting a target):

1. **Live Offset Mapping:** Any pending anchor/selection range held across live editor changes **must** be mapped through CodeMirror 6 `ChangeDesc.mapPos(pos, assoc)` on every transaction rather than retaining raw integer offsets.
2. **Pre-Dispatch Verification:** Before committing the final atomic transaction, the controller **must** re-verify that:
   - The active document/editor instance still matches the session's originating document.
   - The mapped range is still within bounds, non-deleted, and not inside an excluded Markdown context (fenced code block, inline code, `$...$`, or `$$...$$`).
   - Any referenced target token (`edgeId` / `nodeId`) still exists at the expected token boundary.
3. **Safe Cancellation:** Switching files (`file-open` / `active-leaf-change`), closing the leaf, external file modification that invalidates the mapped anchor, or user cancel (`Esc` / cancel action) **must** clear pending interaction state with **zero** document mutation.

### 4.3 Reading View Coordinates

- Reading View does not expose live CM6 offsets; it renders from DOM tokens and maintains `anchorCache` in `src/readingViewArrows.ts` strictly for viewport-virtualized elements (per `CODING_STANDARDS.md` #5).
- `anchorCache` is purely a visual geometry cache invalidated on structural/fold/width/file changes and is **never** used as an editing offset authority.

---

## 5. Duplicate, Orphan, and Malformed Tag Strategy

All scanning **must** pass through the single centralized scanner (`scanDocumentArrowTokens()` in `src/arrowDocumentOps.ts`) so fenced code blocks (` ``` ` / `~~~`), inline code (`` `...` ``), inline math (`$...$`), and block math (`$$...$$`) are excluded uniformly across Live Preview, Reading View, editing, diagnostics, and graph export.

| Anomaly | Deterministic Classification | Rendering Behavior | Editing / Diagnostics Behavior (Phase 2+) |
| :--- | :--- | :--- | :--- |
| **Orphan End** (`{id}` / `{id\|box}` with no matching start tag) | `ends.length > 0`, `start === null` | No arrow drawn (`arrowIdentifierCollectionIsResolved()` is `false`). | Reported as **Orphan End** diagnostic with jump-to-location; never deleted automatically. |
| **Unpaired / Dangling Start** (`{id\|color}` with no matching end tag) | `start !== null`, `ends.length === 0` | No arrow drawn; start marker/box may still show while author places end tag. | Reported as **Unpaired Start** diagnostic (valid intermediate state during creation). |
| **Duplicate Start** (multiple start tags with same `edgeId`) | First start token in document order is canonical `start` (matching `classifyArrowTokensForId()` in `src/arrowDocumentOps.ts`); subsequent colliding starts are classified deterministically. | Deterministic rendering against canonical start; no crash. | Reported as **Duplicate Start ID** diagnostic; modal/controller creation and rename block colliding IDs. |
| **Duplicate Persistent `nodeId`** (Phase 4+) | Multiple explicit anchors declaring the same `nodeId` in one note. | Must not silently merge distinct spans or drop data. | Reported as **Duplicate Node ID** diagnostic; deterministic first-occurrence tie-breaker with explicit warning in graph/export. |
| **Unclosed Box** (`{id\|box}` without matching `{/id}`) | Unmatched opening entry remaining on `openStack`. | Never allowed to swallow excluded code/math blocks or cross file boundaries. | Reported as **Unclosed Box** diagnostic; delete/edit avoids deleting user prose. |
| **Stray Box Closing** (`{/id}` without matching open box) | Closing tag popped against empty `openStack`. | Ignored as unmatched closing marker. | Reported as **Unmatched Box Closing** diagnostic; cleaned up safely on arrow delete. |

---

## 6. Backward Compatibility & Syntax Non-Rewrite Guarantee

1. **Zero Forced Migration:** Existing V1 positional syntax (`{a1|#1e90ff|diagonal|10|0.6|arrow}`) and V2 key-value syntax (`style=`, `label=`, `orient=`, `track=`, `opacity=`, `type=`, `color=`, `head=`) remain valid indefinitely. Phase 0–3 features do **not** require rewriting any user note.
2. **Centralized Parser & Serializer:** All syntax parsing goes through `arrowSourceToArrowIdentifierData()` and all tag generation goes through `serializeArrowStartTag()` / `serializeArrowEndTag()` in `src/utils.ts` (per `CODING_STANDARDS.md` #3).
3. **Forward-Safe `key=value` Space:** `arrowSourceToArrowIdentifierData()` already ignores unrecognized `key=value` tokens rather than misinterpreting them as CSS colors. Future additive metadata in Phase 4 (e.g., persistent node identity and semantic relationship attributes) will build cleanly on additive syntax without breaking older parsers or existing notes.
4. **Semantic Relationship Honesty (Phase 4):** Legacy V1/V2 arrows without explicit semantic relationship metadata **must** be represented in graph views and JSON exports as **unspecified / unknown relationship** (e.g., `relationship: null` or `"unspecified"`), clearly distinct from explicitly asserted semantic relationships.

---

## 7. Cross-Note Future Boundary (Phase 5 Requirements & Constraints Only)

> **Deferral Notice:** This section defines **architectural boundaries and requirements only**. Phase 0 intentionally does **not** finalize cross-note tag syntax, reference storage format, or vault-wide reference resolution mechanics. Those concrete mechanisms must be designed, reviewed, and approved when Phase 5 unlocks.

1. **Strict Intra-Note Boundary for Phases 0–4:**
   - Phases 0 through 4 operate exclusively within a single active note. No Phase 0–4 feature may mutate external files or assume cross-note resolution exists.
2. **Identity Prerequisite:**
   - Cross-note endpoints **must** target **Persistent Node Identity** (Phase 4) combined with a vault-scoped document identity. Cross-note links **must never** bind to snapshot-scoped virtual node IDs or raw character offsets.
3. **Source-of-Truth Constraint:**
   - Vault Markdown files remain the durable source of truth. Any in-memory cross-note index built in Phase 5 is a rebuildable cache, never an authoritative hidden database.
4. **File Rename and Move Scenarios:**
   - Phase 5 must account for Obsidian file renames and folder moves (including vault rename events and external moves detected on reload).
   - Cross-note references must either update consistently under Obsidian's vault rename/move lifecycle or resolve via a mechanism resilient to folder moves, without mutating unrelated notes.
   - If a target file is moved/renamed outside Obsidian and cannot be resolved immediately, the plugin must degrade gracefully to a diagnosable missing-endpoint state rather than crashing or corrupting source Markdown.
5. **File Deletion & Missing Endpoint Degradation:**
   - Deleting a target note or removing its persistent anchor must never corrupt the surviving note or throw unhandled runtime errors; missing endpoints must be surfaced cleanly in diagnostics and UI.
6. **Multi-File Edit Failure & Rollback Semantics:**
   - Because CodeMirror 6 atomic transactions apply to a single editor buffer, any Phase 5 operation that touches more than one note must specify explicit pre-flight validation, write ordering, failure handling, and rollback or explicit partial-failure recovery semantics. Unrelated notes must never be mutated.
7. **Scoped Split-View Rendering & Mobile Fallback:**
   - Cross-note split-view rendering on desktop must remain scoped to visible Obsidian workspace leaves and preserve pointer-events isolation (never blocking text selection).
   - On mobile or single-pane layouts where simultaneous split-view rendering is unsupported, Phase 5 must provide a deterministic navigation fallback (e.g., jump/open target note at anchor) without breaking intra-note rendering.
