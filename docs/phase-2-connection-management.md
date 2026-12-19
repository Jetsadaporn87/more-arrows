# MoreArrows V3 — Phase 2 Technical Design (Revised for Design Freeze)

**Status:** Revised Design Freeze Candidate (Read-Only — Pending Final Owner Freeze Authorization)  
**Verified Baseline Commit:** `e6aabcffc6a2bb22dbfb59a22c7deae3bdae74bf` (clean working tree, zero repository files modified)  
**Verified Accepted Phase 1 Candidate:** `cf5555185cf445af34bc96a01274da816257433c346a0aa4a0e6453fb1ec45eb` (Receipt `1321ee0d-d20c-4c62-b933-f5a2a4a9e531`)  
**Approved Owner Decisions Locked In:** `D01` (Dot Select + `Alt+Click` Desktop Jump + iPhone Jump Action), `D02` (Empty/Unclosed Box Diagnostics; Non-Box Point Valid; Legacy Multiline Investigated), `D03` (Desktop Status Bar + Optional Leaf Header Action + Command Palette), `D04` (Non-Box Reconnect Requires Non-Empty Selection; Quick Insert Caret Preserved).

> [!IMPORTANT]
> **Epistemic Tagging:** Statements below explicitly distinguish **[Verified Codebase Finding]**, **[Measured Baseline]**, **[Unverified Estimate — Verify in Phase 2]**, and **[Design Contract]**.

---

## 0. Concise Design Change Log (Initial Proposal → Revised Freeze Candidate)

| Area | Initial Proposal (v1) | Revised Proposal (v2 — Refinements A–G) | Why Changed |
| :--- | :--- | :--- | :--- |
| **A. Group vs Branch Identity** | Tracked `(arrowId, branchIndex)` and treated `[Delete]` uniformly across single/multi-target arrows. | Strictly separates **Note-Scoped Group Identity** (`groupId`) from **Snapshot-Scoped `BranchRef`** (`docId`, `docRevision`, mapped `[from, to]`, exact `raw` tokens). Explicitly distinguishes **Delete Branch** (`N > 1`) vs **Delete Group** (`N === 1` deletes whole 1-to-1 connection so no dangling start is left behind; `N > 1` offers explicit Branch vs Group delete). `branchIndex` alone **never** authorizes mutation. | Prevents stale-index mutations and prevents accidental group wipeout or accidental orphan creation. |
| **B. Reconnect Tag Preservation** | Proposed re-serializing moved tags via `serializeArrowStartTag()` / `serializeArrowEndTag()`. | **Lossless Raw-Token Relocation:** Copies `relocatedOpenToken.raw` (and `pairedCloseToken.raw`) **verbatim** when endpoint mode (`isBox`) is unchanged, plus runs **pre-dispatch structural post-validation** on the simulated post-edit document. | `arrowSourceToArrowIdentifierData()` ignores unknown `key=value` options; re-serializing would discard unknown attributes or legacy V1/V2 formatting. |
| **C. Box Line-Break Compatibility** | Proposed strict same-line (`!\n`) box pairing across the board. | **3-Way Block-Bounded Pairing:** Preserves **visual wraps** AND **legacy intra-block single-`\n` soft breaks** (verified working in both Live Preview & Reading View!), while bounding box pairing at **Markdown block boundaries** (`\n\n`, headings, list items, quote changes, fences) and same-ID re-openings. | Avoids silently breaking existing V1/V2 notes with soft line breaks inside a paragraph while still stopping unclosed boxes from swallowing subsequent paragraphs. |
| **D. Guided Repair Safety** | Listed repair buttons per diagnostic type without formal scope/confirmation/fail-closed rules. | Mandates **explicit mutation scope preview** (showing exact affected tokens/lines), **confirmation** on group-wide/destructive actions, zero ownership guessing, and **fail-closed** abort whenever pairing or snapshot state is ambiguous. | Eliminates silent data loss or mis-assigned endpoints on malformed notes. |
| **E. Diagnostics Lifecycle** | Combined structural scan + active-cursor `empty-box` check into one debounced pass. | Splits into **Layer 1: Cached Structural Analysis** (reusing scanner tokens from `ArrowsViewPlugin` when available, keyed by `(docId, state.doc)`) and **Layer 2: Presentation Suppression** ($O(D)$ filter refreshed immediately on `selectionSet`/`focus`/`blur` without rescanning). | Ensures `empty-box` visibility updates immediately when the cursor enters/leaves `{id\|box}{/id}` with no document change, and prevents duplicate scans. |
| **F. Atomic Undo Isolation** | Relied on single `cm.dispatch({ changes })` alone. | Attaches `isolateHistory.of("full")` from `@codemirror/commands` (verified external singleton in `esbuild.config.mjs`) and mandates **pre-typing + op + post-typing** undo/redo isolation tests. | Empirically proved in Node that without `isolateHistory.of("full")`, adjacent programmatic CM6 edits within `500ms` merge into the user's preceding typing undo group! |
| **G. Performance Claims** | Claimed `"0.00 ms"` keystroke overhead before measuring controller scheduling. | Preserves **[Measured]** Phase 1 scanner baseline, labels Phase 2 targets as **[Unverified Until Measured]**, and defines a reproducible 4-stage benchmark covering scanner reuse, diagnostic pass, controller scheduling, and Mac/iPhone runtime telemetry. | Upholds evidence-driven engineering without unverified zero-overhead claims. |

---

## 1. Updated Identity & Lossless Mutation Contracts (Refinements A & B)

### 1.1 Two-Tier Runtime Identity Model

**[Verified Codebase Finding]** In V1/V2/Phase 1 ([src/arrowsViewPlugin.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/arrowsViewPlugin.ts#L92-L124), [src/arrowDocumentOps.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/arrowDocumentOps.ts#L734-L761), [docs/anchor-identity-contract.md](file:///Users/apple/code/obsidian-custom/more-arrows/docs/anchor-identity-contract.md) §2), an arrow identifier (`identifier`, e.g. `a1` or `multi1`) defines a **1-to-N fan-out group** within a single note (`1` canonical `start` token → `N` `end` tokens, plus optional `{/id}` box closings).

**[Design Contract]** Phase 2 strictly separates **Group Identity** from **Branch Reference**:

1. **Note-Scoped Connection Group Identity (`ConnectionGroupId`):**
   - `documentId: string` + `arrowId: string`
   - Identifies the entire `1-to-N` group (`start`, `ends[0..N-1]`, and paired `{/arrowId}` closings).
   - Owns group-wide attributes stored on `start` (`color`, `boxColor`, `type`, `isBox`, `track`, `arrowArrowhead`, `opacity`, `lineStyle`, `label`, `labelOrientation`).
2. **Snapshot-Scoped Branch Reference (`SnapshotBranchRef`):**
   ```ts
   export interface TokenAnchorSnapshot {
       from: number;
       to: number;
       raw: string;
   }

   export interface SnapshotBranchRef {
       documentId: string;
       docRevision: number;
       arrowId: string;
       /** UI/render ordinal only — NEVER sufficient on its own to authorize a mutation. */
       branchOrdinal: number;
       groupEndCount: number;
       startOpen: TokenAnchorSnapshot;
       startClose: TokenAnchorSnapshot | null;
       endOpen: TokenAnchorSnapshot;
       endClose: TokenAnchorSnapshot | null;
   }
   ```
   - **Hard Authorization Rule:** `branchOrdinal` (`0 .. N-1`) is used **only** for SVG rendering (`data-arrow-branch`), hit-testing, and UI display (`Branch 2 of 3`). Before **any** document mutation (Reconnect Target, Delete Branch, Guided Repair), the controller must validate against the live editor buffer:
     1. `liveDocumentId === ref.documentId` and `liveRevision === expectedRevision`,
     2. Every referenced `TokenAnchorSnapshot` (`startOpen`, `startClose`, `endOpen`, `endClose`) still matches `docText.slice(mapped.from, mapped.to) === snapshot.raw` after `ChangeDesc.mapPos` mapping, and
     3. Re-scanning `docText` confirms `endOpen` is still classified as an `end` of `arrowId` with unambiguous box pairing (no newly introduced `duplicate-start` or `unclosed-box` on that endpoint).

### 1.2 Lossless Reconnect Contract (`buildReconnectArrowChanges`)

**[Verified Codebase Finding]** `arrowSourceToArrowIdentifierData()` ([src/utils.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/utils.ts#L204)) intentionally ignores unrecognized `key=value` tokens (`foo=bar`), and `serializeArrowStartTag()` normalizes V1/V2 formatting (omitting defaults such as `margin` or `style=solid`, normalizing color spacing). Re-serializing an existing token during Reconnect would therefore **discard** unknown attributes and author-chosen raw formatting.

**[Design Contract — Lossless Relocation + Pre-Dispatch Structural Validation]:**

1. **Verbatim Raw Token Preservation:**
   - When reconnecting **Source (`start`)**: relocate `startOpen.raw` verbatim (and `startClose.raw` verbatim if `start.data.isBox === true` and `startClose !== null`) to `[newFrom, newTo]`.
   - When reconnecting **Target (`ends[k]`)**: relocate `endOpen.raw` verbatim (and `endClose.raw` verbatim if `end.data.isBox === true` and `endClose !== null`) to `[newFrom, newTo]`.
   - *Result:* Unknown `key=value` attributes, V1 positional options, V2 `key=value` options, `label=...`, `orient`, `track`, `opacity`, dual colors, and per-end overrides (`{a1|box|no-arrow|#fff}`) are preserved **byte-for-byte**.
   - *(Note: Centralized `serializeArrowStartTag` / `serializeArrowEndTag` remain used whenever synthesizing a **new** missing tag in Guided Repair `Attach Source` / `Attach Target` or editing attributes in `QuickInsertArrowModal`.)*
2. **Prose & Whitespace Preservation:**
   - **Box removal:** Deletes `[open.from, open.to]` and `[close.from, close.to]` only; inner wrapped text `docText.slice(open.to, close.from)` is preserved verbatim.
   - **Non-box removal:** Deletes `[point.from, point.to]` using the exact non-indentation-eating single-space collapse rule proven in `buildDeleteArrowChanges()` ([src/arrowDocumentOps.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/arrowDocumentOps.ts#L966-L994)).
   - **Non-box insertion (`D04`):** Requires non-empty destination text selection `[newFrom, newTo]` (`effectiveText.trim().length > 0`) and inserts `` ` ${relocatedToken.raw}` `` at `newTo` (matching Phase 1 Connect Mode, while `QuickInsertArrowModal` keeps its existing caret-placement behavior).
3. **Self-Overlap Support for Resizing an Existing Box Span:**
   - When adjusting an existing box span in Live Preview (e.g. expanding `{a1|box}Control{/a1} Relay` to `"Control Relay"`, where hidden `{/a1}` sits inside `[newFrom, newTo]`), `validateReconnectRange()` excludes **only** the moving endpoint's own `relocatedTokens` from `overlaps-existing-token`, snaps `newFrom`/`newTo` cleanly outside those relocated token boundaries if touching/straddling, and rejects overlap with **any** stationary endpoint or other arrow's token.
4. **Mandatory Pre-Dispatch Post-Validation (Fail-Closed):**
   - Before returning `{ ok: true, changes }`, `buildReconnectArrowChanges()` applies `changes` in memory to produce `previewDocText`, runs `scanDocumentArrowTokens(previewDocText)` + `analyzeDocumentArrowsFromTokens()`, and verifies:
     - `arrowId` has the exact same `start.raw` and `ends.map(e => e.raw)` multiset/order (with the relocated token at its expected post-change span),
     - Every other `arrowId` in the note has identical `raw` tokens and box pairings before and after, and
     - Zero new structural diagnostics were introduced on `arrowId` or any other arrow in the note.
   - If any check fails → returns `{ ok: false, reason: "post-validation-failed" }` with **zero** document mutation.

---

## 2. Group-versus-Branch Operation Matrix (Refinement A)

| Operation | Scope (`1-to-1` Group, `N = 1`) | Scope (`1-to-N` Group, `N > 1`) | Confirmation & UX Guardrail | Post-Op Selection State |
| :--- | :--- | :--- | :--- | :--- |
| **Select Path / Label** | Selects `groupId` (`branchOrdinal = 0`). | Selects `groupId` + exact `branchOrdinal = k` via `data-arrow-branch="k"` (`elementsFromPoint` disambiguates overlaps). | Header shows `a1 · Branch (k+1)/N` when `N > 1`. | `selected` |
| **Select `●` Dot (`D01`)** | Selects `groupId` (`branchOrdinal = 0`). | Clicking an `end` dot selects `branchOrdinal = k`; clicking the shared `start` dot selects `groupId` (`branchOrdinal = null`). | `Alt+Click` on desktop jumps immediately; Selected Dock Bar always shows `[Jump ↔]` on Mac & iPhone (`D01`). | `selected` |
| **Move Source** | **Group-level** (relocates `start`). | **Group-level** (relocates shared `start` for **all `N` branches**). | When `N > 1`, Dock Bar explicitly warns: `Moving shared source for all N targets of "{id}"` before `[Confirm Reconnect]`. | Returns to `selected` on `groupId`. |
| **Move Target** | **Branch-level** (relocates `ends[0]`). | **Branch-level** (relocates **only** `ends[k]`; all `N-1` sibling targets & `start` stay untouched). | If `branchOrdinal === null` (selected via shared `start` or Manager), opens native `Menu` to pick exact target (`Target 1: "..."`, `Target 2: "..."`) — never guesses. | Returns to `selected` on `(groupId, k)`. |
| **Edit Style / Label / ID** | **Group-level** (`QuickInsertArrowModal` `"edit"`). | **Group-level** (updates `start` + renames/toggles all `N` ends via `buildEditArrowChanges`). | Existing modal description states `Updates start and N matching end(s)`. | `idle` / refreshed |
| **Delete Branch** | *Not offered separately when `N = 1`* (see Last-Branch Rule below). | **Branch-level** — removes **only** `ends[k]` (and `ends[k]`'s `{/id}` if box, preserving prose). `start` + remaining `N-1 >= 1` ends stay resolved. | Explicit label `Delete Target (k+1)/N` so scope is unmistakable. | `selected` on `groupId` (`branchOrdinal = null`). |
| **Delete Group** | **Primary `[Delete]` when `N = 1`** — removes `start` + sole `end` + `{/id}` closings cleanly in 1 isolated Undo step (**Last-Branch Rule**: deleting the last remaining branch removes the whole 1-to-1 connection rather than leaving a broken dangling `start`!). | **Group-level** — removes `start` + all `N` `ends` + all `{/id}` closings (preserving all wrapped prose). | When `N > 1`, `[Delete…]` opens explicit two-item confirmation menu: **`Delete This Target (1 of N)`** vs **`Delete Entire Group ({id} — all N targets)`**. | `idle` |

---

## 3. Backward Compatibility Findings (Refinement C — Verified Investigation)

**[Verified Codebase Investigation]** Inspected [README.en.md](file:///Users/apple/code/obsidian-custom/more-arrows/README.en.md#L179-L200), [docs/technical-design-v2.md](file:///Users/apple/code/obsidian-custom/more-arrows/docs/technical-design-v2.md), [MoreArrows-Baseline-Test.md](file:///Users/apple/Library/Mobile%20Documents/iCloud~md~obsidian/Documents/Engineering%20Work%20library/MoreArrows-Baseline-Test.md), [src/arrowsViewPlugin.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/arrowsViewPlugin.ts#L39-L90), [src/readingViewArrows.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/readingViewArrows.ts#L1815-L1858), and tested `@codemirror/view` `Decoration.mark` across `\n`:

1. **Visual Line Wrapping (Soft Wrap, No `\n` in Markdown):**
   - **[Verified]:** Supported identically in Live Preview and Reading View (`computeLogicalBoxGeometry` merges inline client rects per visual line; verified 14/14 in Phase 1).
2. **Physical Intra-Block Soft Newline (Single `\n` Within One Paragraph / Block):**
   - **[Verified]:** In CommonMark / Obsidian Reading View, `{a1|#1e90ff|box}Line one\nLine two{/a1}` inside a single paragraph renders inside **one `<p>` element**, so `openToken.parentNode === closeToken.parentNode` ([src/readingViewArrows.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/readingViewArrows.ts#L1836)) evaluates to **`true`**! In CodeMirror 6 Live Preview, `Decoration.mark` across `\n` also succeeds (`size: 1`) and emits `.arrow-box` spans on both `.cm-line` rows, which `ArrowsManager.findBoxElements()` (`querySelectorAll`) aggregates cleanly!
   - **Critical Finding:** Enforcing naive same-line (`!\n`) pairing **would break backward compatibility** for existing notes using intra-paragraph soft breaks!
3. **Physical Cross-Block Break (`\n\n` Blank Line, Heading, List Item, Blockquote Change, Thematic Break, Code Fence, `$$` Math Block) or Unmatched Re-Opening:**
   - **[Verified]:** Across separate Markdown blocks, Obsidian Reading View creates separate DOM elements (`<p>_1 !== <p>_2`) and invokes `postProcess` per section, so `openToken.parentNode === closeToken.parentNode` is **always `false`** — cross-block boxes **never** rendered in Reading View in V1 or V2. Furthermore, an unclosed `{a1|box}` in Paragraph 1 currently pairs across 20 paragraphs if a `{/a1}` appears in Paragraph 21!

### Resulting Backward-Compatible Pairing Rule (`D02` + Refinement C)
- **Preserve intra-block soft newlines:** `pairBoxTokensWithinBlocks()` allows `{id|...box}...{/id}` to span single `\n` soft line breaks **within the same Markdown block** (paragraph, list item continuation, or same-depth blockquote), preserving 100% of working V1/V2 notes with zero migration!
- **Bound pairing at Markdown block boundaries & excluded blocks:** A box opening on block $B_1$ **cannot** pair across a blank line (`\n\s*\n`), heading (`#`), list item marker, blockquote depth change, thematic break (`---`), or fenced/indented code / `$$` math block (reusing the exact block-container state machine already implemented in `analyzeExcludedMarkdown()` at [src/arrowDocumentOps.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/arrowDocumentOps.ts#L243-L543)!).
- **Interactive Selection Rule:** Interactive Connect / Reconnect range selection continues to require single-line selection (`!\n` in newly selected text) so users do not accidentally drag across blocks, while untouched legacy intra-block soft-newline boxes on stationary endpoints remain completely valid during Reconnect!

---

## 4. Revised Diagnostics & Repair Safety Matrix (Refinements D & E)

### 4.1 Structural Diagnostics & Explicit Repair Safety Matrix

Every diagnostic is derived **exclusively** from `DocumentArrowToken[]` + Markdown block boundaries (never DOM geometry, folding, or virtualization).

| Diagnostic Code | Structural Condition | Explicit UI Scope Preview | Permitted Guided Repairs | Confirmation & Fail-Closed Rules |
| :--- | :--- | :--- | :--- | :--- |
| `unpaired-start` | 1 `start` token for `id`, `0` `end` tokens, no box errors. | `Line L: "{id}" has a source but no destination.` | • **[Jump to Source]**<br>• **[Attach Destination…]** (enters `reconnecting` `attach-missing` target mode; preserves `start.raw` verbatim)<br>• **[Delete Source Tag]** | Deleting tag shows exact token (`{id\|...}`) and confirms wrapped text is kept. Fails closed if `start.raw` changed since scan. |
| `orphan-end` | `0` `start` tokens for `id`, `M >= 1` `end` tokens. | `M orphan destination tag(s) for "{id}" (Lines L1..Lm) with no source.` | • **[Jump]** (per token)<br>• **[Attach Source…]** (`M = 1`: attaches 1-to-1 source; `M > 1`: explicitly states `Will become shared source for all M destinations of "{id}"` — requires user opt-in)<br>• **[Remove This Orphan Tag]** (1 token)<br>• **[Remove All M Orphan Tags for `{id}`]** | Never silently promotes an end tag to start. If `M > 1`, user explicitly chooses single-token removal vs group source attachment vs remove-all. |
| `duplicate-start` | `K >= 2` tokens for `id` have `data.isStart === true` (plus `M >= 0` `end` tokens). | Lists all `K` start tokens (`S1` at Line `L1`, `S2` at Line `L2`, …) + count `M` of existing destinations. | Per user-chosen `Si`:<br>• **[Jump to `Si`]**<br>• **[Convert `Si` to Destination]** (replaces `Si` with `{id}` or `{id\|box}`, keeping `Si`'s paired `{/id}`; shows preview of stripped start attributes)<br>• **[Split `Si` to New ID `a<N>`]** (renames **only** `Si` + `Si`'s paired `{/id}` to `a<N>`, leaving all existing `M` destinations on `{id}` untouched; optionally enters `[Attach Destination…]` for `a<N>`)<br>• **[Delete `Si` Only]** (keeps inner prose) | **Zero ownership guessing:** Split **never** reassigns any existing `{id}` destination to `a<N>` automatically. Requires explicit confirmation naming `Si` (line #) and exact affected tokens. Fails closed if `Si` has an unclosed/ambiguous box. |
| `unclosed-box` | Box opening `{id\|...box}` has no matching `{/id}` before block end (or EOF). | `Line L: Box opening "{raw}" is missing "{/id}" in this paragraph/block.` | • **[Jump After Opening Tag]**<br>• **[Re-select Box Text…]** (enters `reconnecting` for that specific token: removes broken opening tag + wraps newly selected span with `{raw}...{/id}` on confirm)<br>• **[Remove Broken Opening Tag]** (deletes only `{raw}`, keeping all prose) | **Never auto-inserts `{/id}`** at word or line end. Fails closed if another nested/interleaved unclosed tag of the same `id` overlaps the same block. |
| `stray-box-closing` | `{/id}` has no preceding unmatched box opening for `id` in the same block. | `Line L: Unmatched closing tag "{/id}".` | • **[Jump to `{/id}`]**<br>• **[Remove Stray `{/id}`]** (deletes `[from, to]` only; zero prose touched) | Revalidates exact `[from, to]` == `"{/id}"` and still unmatched in current `docText` before dispatch; otherwise fails closed. |
| `empty-box` | Paired intra-block `{open}...{/id}` has `docText.slice(open.to, close.from).trim().length === 0`. *(Presentation-suppressed while focused cursor is inside `[open.to, close.from]`.)* | `Line L: Box "{id}" wraps empty/whitespace text and cannot render.` | • **[Place Cursor Inside Box]** (`open.to`)<br>• **[Re-select Box Text…]** (enters `reconnecting` for that endpoint)<br>• **[Delete Empty Endpoint / Group]** (follows Section 2 Group-vs-Branch delete rules) | Never fires or mutates while author's caret sits inside `[open.to, close.from]`. |

---

## 5. Updated State Machine & Diagnostics Lifecycle Rules (Refinements A, D, E)

### 5.1 Unified Interaction State Machine (`ConnectionStateMachine`)

Four mutually exclusive states in [src/connectionController.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/connectionController.ts):
1. `idle` — Content-first editor. Shows minimal `[Connect]` pill only on valid non-empty selection in focused Live Preview.
2. `selected` — Holds `{ documentId, arrowId, branchOrdinal: number | null }`. Pins `.has-active-focus` / `.is-focused` on `SvgOverlayRenderer` and renders Selected Dock Bar (`[Jump ↔]`, `[Move Source]`, `[Move Target]`, `[Edit]`, `[Delete…]`, `[×]`).
   - **iPhone Convenient Endpoint Navigation (`D01`):** Tapping `●` or an arrow path on iPhone opens the bottom Dock Bar with a one-tap **`[Jump ↔]`** button (cycles `Source → Target 1 → Target 2 → Source` smoothly via `scrollIntoView` / `EditorView.scrollIntoView` without dismissing focus or requiring keyboard modifiers!). Desktop additionally supports `Alt+Click` on `●` for immediate jump.
3. `source_selected` *(Phase 1 unchanged)* — Creating a new connection; source range anchored via `ChangeDesc.mapPos`.
4. `reconnecting` *(Phase 2)* — Holds:
   - `mode: "reconnect-endpoint" | "attach-missing" | "reselect-unclosed-box"`
   - `role: "source" | "target"`
   - `arrowId: string`, `documentId: string`, `docRevision: number`
   - `relocatedTokens: TokenAnchorSnapshot[]` (mapped on every `docChanged` via `ChangeDesc.mapPos`; empty `[]` for `attach-missing`)
   - `stationaryTokens: TokenAnchorSnapshot[]` (mapped on every `docChanged`; verified intact before commit!)
   - **Invariant:** Original Markdown remains **100% unmutated** throughout `reconnecting`; `[Cancel]`, `Escape`, note switch, leaving Live Preview, or editing any `relocatedTokens`/`stationaryTokens` cancels cleanly with **zero** document mutations.

### 5.2 Two-Layer Diagnostics Lifecycle (Refinement E)

```mermaid
flowchart LR
    subgraph L1 ["Layer 1: Structural Analysis (Cached per doc revision)"]
        AVP["ArrowsViewPlugin scanLivePreviewArrowPosData()"] -->|Shares DocumentArrowToken[]| CACHE["StructuralDiagnosticsCache (keyed by docId + CM6 Text ref)"]
        TIMER["350ms Debounce Fallback (when outside LP)"] --> CACHE
        REPAIR["Post-Reconnect / Post-Repair Commit"] -->|Immediate sync refresh| CACHE
    end

    subgraph L2 ["Layer 2: Presentation Filter (O(D), zero rescan)"]
        CACHE --> FILTER["getVisibleDiagnostics(structural, cursorFrom, cursorTo, hasFocus)"]
        CURSOR["selectionSet / focus / blur (no docChanged)"] --> FILTER
    end

    FILTER --> UI["Desktop Status Bar + Optional Header Badge + Manager Modal"]
```

1. **Scanner Result Reuse:** `ArrowsViewPlugin` ([src/arrowsViewPlugin.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/arrowsViewPlugin.ts#L11-L27)) already calls `scanDocumentArrowTokens(state.doc.toString())` on `docChanged`. Expose those scanned `DocumentArrowToken[]` on the plugin / shared revision cache keyed by `state.doc` (`Text` object reference equality in CM6 is $O(1)$) so `analyzeDocumentArrowsFromTokens()` **reuses the exact token array** on a `350ms` debounced idle timer without running `analyzeExcludedMarkdown()` a second time!
2. **Cursor Enter/Leave `empty-box` Refresh Without Rescanning:**
   - Suppose a note has `{a1|#1e90ff|box}{/a1}` and the cursor sits at `open.to` (inside the empty box) — Layer 1 records `empty-box` in `structuralDiagnostics`, while Layer 2 (`getVisibleDiagnostics`) hides it while the cursor is inside.
   - When the user clicks or arrows **out** of the box (`update.selectionSet && !update.docChanged`), `ConnectionController` re-evaluates **only** Layer 2 (`getVisibleDiagnostics` over the cached `structuralDiagnostics` array) and updates the status/header badge immediately — zero document rescan! Conversely, moving the cursor *into* an `empty-box` immediately suppresses the transient warning while typing.
3. **Zero Stale Diagnostics Across Lifecycle Transitions:**
   - `file-open` & `active-leaf-change`: Immediately clear previous note's badge and schedule fresh evaluation for the active Markdown leaf (if no active Markdown note is open, hide status/header indicator).
   - External file modification (`vault.on("modify")`) & mode switches (`layout-change` between Live Preview, Source Mode, and Reading View): Invalidate cached entry if `docText` changed and refresh active leaf diagnostics.
   - Post-Reconnect / Post-Repair / Post-Edit / Post-Delete: Synchronously recompute structural + visible diagnostics on the updated `EditorState` so the Manager modal and badges reflect the repair on the very next frame.
   - `onunload()` / `destroy()`: Clear all diagnostic debounce timers, detach status bar & leaf header actions, and clear cached snapshots.

---

## 6. Atomic Undo & Redo Contract (Refinement F)

### 6.1 Empirical Finding on CodeMirror 6 History Coalescing

**[Verified Codebase & Runtime Finding]** Tested `@codemirror/commands` (`history()`, `undo()`, `redo()`, `isolateHistory`) directly in Node v24.14.0 against the repository's CM6 dependencies:
- Without `isolateHistory`, dispatching `{ changes: { from: 6, to: 6, insert: " {a1}" } }` immediately after user typing `{ changes: { from: 5, to: 5, insert: "!" } }` (within CM6's default `500ms` `newGroupDelay`) **merges both transactions into one undo event** — pressing `Cmd+Z` reverts `"Hello! {a1}"` all the way back to `"Hello"`, destroying the user's typed `"!"`!
- With `annotations: isolateHistory.of("full")`:
  - `undo()` #1 reverts **only** subsequent typing (`"?"`),
  - `undo()` #2 reverts **only** the programmatic arrow operation (restoring `"Hello!"` byte-for-byte), and
  - `redo()` #1 re-applies **only** the programmatic arrow operation (`"Hello! {a1}"`).
- **[Verified Bundling Compatibility]:** `@codemirror/commands` is already declared in `external` in [esbuild.config.mjs](file:///Users/apple/code/obsidian-custom/more-arrows/esbuild.config.mjs#L27), so Obsidian supplies the exact host `isolateHistory` `AnnotationType` singleton at runtime. In [tests/helpers/loadTsModule.mjs](file:///Users/apple/code/obsidian-custom/more-arrows/tests/helpers/loadTsModule.mjs), passing `isolateHistory` through from `node_modules/@codemirror/commands` ensures unit tests exercise the real CM6 history isolator.

### 6.2 Updated `applyAtomicTextChanges()` Contract
Update `applyAtomicTextChanges()` in [src/quickInsertModal.ts](file:///Users/apple/code/obsidian-custom/more-arrows/src/quickInsertModal.ts#L132-L142) (used by Edit, Delete, Connect, Reconnect, and Guided Repair) to dispatch:
```ts
cm.dispatch({
    changes,
    annotations: isolateHistory.of("full")
});
```

---

## 7. Requirement-to-Test Traceability Matrix (`R01`–`R07` & `D01`–`D04`)

| Req / Decision | Planned Automated Tests (`node --test`) | Planned Mac & iPhone Runtime Checks (`runtime-parity`) |
| :--- | :--- | :--- |
| **R01 + D01** *(Hybrid Selection, Disambiguation, Dot Select + Jump)* | • `tests/svgPathGenerator.test.mjs`: `data-arrow-branch` emitted in LP & RV; `elementsFromPoint` returns all overlapping branches; clicking empty space clears selection.<br>• `tests/arrowDocumentOps.test.mjs`: `findAllArrowIdsAtOffset` returns all nested/co-located IDs.<br>• `tests/connectionController.test.mjs`: `●` click selects connection; `Alt+Click` jumps immediately; `[Jump ↔]` cycles endpoints. | • Mac & iPhone: Tap/click overlapping margin/straight paths → disambiguation `Menu` appears; tap `●` → Selected Dock opens; tap `[Jump ↔]` on iPhone → smooth scroll between endpoints; `Alt+Click` on Mac → instant jump; native text drag & scrolling unaffected. |
| **R02 + D04 + Ref B** *(Lossless Reconnect Source/Target)* | • `tests/arrowDocumentOps.test.mjs`: `buildReconnectArrowChanges` preserves unknown `key=value` (`custom=42`), V1 positional tags, dual colors, labels, orient, and per-end `no-arrow`/`#color` **byte-for-byte** (`raw` relocation); preserves old wrapped prose; self-overlapping box resize succeeds; rejects collapsed destination on non-box (`D04`); post-validation fails closed on simulated corruption.<br>• `tests/connectionController.test.mjs`: Original Markdown stays untouched during `reconnecting` and on `Cancel` / `Esc`. | • Mac & iPhone: Reconnect source & target on box and non-box arrows (forward, backward, resized box); cancel mid-flow → zero Markdown changes; Quick Insert empty-selection caret placement still works (`D04`). |
| **R03 + Ref A** *(Group vs Branch Identity & Adaptive Integrity)* | • `tests/connectionController.test.mjs`: 1-to-3 multi-target arrow — Move Target (`k=1`) leaves `start`, `ends[0]`, `ends[2]` untouched; Move Source moves shared `start` preserving all 3 ends; Delete Branch (`N > 1`) deletes only `ends[k]`; Delete on `N = 1` removes entire 1-to-1 pair (zero dangling start); `branchOrdinal` mismatch with mutated `raw` fails closed; live edits outside map cleanly via `ChangeDesc.mapPos`; edits inside or doc switch cancel safely. | • Mac & iPhone: On `MoreArrows-Baseline-Test.md` (`4.1` / `4.2` Multi-Arrows), move 1 branch target without disturbing sibling branch; delete 1 branch (`N=2 → N=1`), then delete last branch (`N=1 → 0` cleanly). |
| **R04 + D02 + Ref C + Ref E** *(Passive Diagnostics, 3-Way Box Compat, 2-Layer Lifecycle)* | • `tests/arrowDocumentOps.test.mjs`: Detects `unpaired-start`, `orphan-end`, `duplicate-start`, `unclosed-box`, `stray-box-closing`, `empty-box`; **accepts** standalone `{a1}`, bare `{}` prose, and **legacy intra-paragraph single-`\n` soft-break boxes**; isolates cross-block (`\n\n`, heading, list, quote, fence) unclosed boxes; ignores code/math.<br>• `tests/connectionController.test.mjs`: Token reuse avoids duplicate scan; `selectionSet` cursor enter/leave toggles `empty-box` visibility with **0 rescans**; doc switch / external edit / folding / virtualization produce 0 stale or false diagnostics. | • Mac & iPhone: Verify folded headings and Long Scroll virtualization trigger 0 diagnostics; verify typing `{a1\|box}{/a1}` suppresses `empty-box` while cursor is inside and surfaces passive indicator once cursor leaves (`D03`). |
| **R05 + Ref D** *(Guided Repair Safety)* | • `tests/arrowDocumentOps.test.mjs` & `tests/connectionController.test.mjs`: Repair actions for all 6 diagnostic codes; `duplicate-start` split renames only chosen `Si` (+ its `{/id}`) without guessing/stealing existing ends; ambiguous nested broken boxes fail closed with 0 edits; diagnostics refresh synchronously after repair. | • Mac & iPhone: Trigger Guided Repair from `ConnectionManagerModal` for orphan end, unpaired start, stray `{/id}`, unclosed box, and duplicate start; verify scope preview and confirmation. |
| **R06 + D03** *(Adaptive Layered UI)* | • `tests/connectionController.test.mjs`: Normal / Selected / Reconnecting Dock Bar transitions; CSS `pointer-events` scoping; status bar & optional header action lifecycle cleanup on `destroy()`. | • Mac & iPhone: Verify clean normal state (no floating clutter), `visualViewport`-safe Selected/Reconnect Dock above iOS keyboard, and `ConnectionManagerModal` iOS input focus safety. |
| **R07 + Ref F + Ref G** *(Isolated Atomic Undo/Redo & Perf)* | • `tests/arrowDocumentOps.test.mjs` & `tests/connectionController.test.mjs`: **Adjacent pre-op typing + op + adjacent post-op typing** sequence for Connect, Edit, Delete (Branch & Group), Reconnect, and Guided Repair — proving `isolateHistory.of("full")` never merges with user typing and supports exact multi-step undo/redo. | • Mac (`Cmd+Z` / `Cmd+Shift+Z`) & iPhone (Undo/Redo): Verify isolated 1-step undo/redo right after typing and record live `window.__moreArrowsDebug()` perf telemetry. |

---

## 8. Performance Verification Plan (Refinement G)

### 8.1 Preserved Phase 1 Baseline vs Phase 2 Measurement Matrix

- **[Measured Baseline — Accepted Phase 1 (`e6aabcffc6a2bb22dbfb59a22c7deae3bdae74bf`, Dev Mac Node v24.14.0, 25 warmed runs)]:**
  - **Small** (4.8 KB, ~100 lines, 36 tokens): `scanDocumentArrowTokens` `p50 = 0.39 ms`, `p95 = 1.17 ms`
  - **Medium** (29 KB, ~600 lines, 200 tokens): `p50 = 1.62 ms`, `p95 = 3.62 ms`
  - **Large** (118 KB, ~2,400 lines, 800 tokens): `p50 = 5.18 ms`, `p95 = 6.59 ms`
  - **XL** (299 KB, ~6,000 lines, 2,000 tokens): `p50 = 12.65 ms`, `p95 = 26.60 ms`

### 8.2 Reproducible 4-Part Phase 2 Benchmark Protocol (No Invented Thresholds)

No numerical pass/fail gate thresholds or "zero overhead" claims are asserted prior to measurement. During Phase 2 verification, we will execute and report actual `p50` / `p95` measurements across four dimensions:

1. **Scanner Reuse Verification (Automated Counter + Benchmark):**
   - Assert in automated integration tests that a single `docChanged` + debounced diagnostics cycle invokes `scanDocumentArrowTokens()` **once** (reusing `ArrowsViewPlugin`'s token snapshot) rather than twice.
2. **Structural Diagnostic Pass Cost (`analyzeDocumentArrowsFromTokens`):**
   - Run the identical 4-tier synthetic benchmark (Small / Medium / Large / XL, plus a 100-anomaly stress document with unclosed boxes, duplicate starts, and nested containers) measuring `analyzeDocumentArrowsFromTokens` standalone `p50`/`p95` and combined `scan + analyze` delta against the Phase 1 baseline above.
3. **Controller Scheduling & Cursor-Move Filter Cost:**
   - Measure 1,000 simulated rapid keystrokes (`docChanged` with debounce reset) and 1,000 cursor moves (`selectionSet` running Layer 2 `getVisibleDiagnostics` without `docChanged`) to report actual per-event mean/`p95` scheduling and filtering cost.
4. **Real Mac & iPhone Runtime Telemetry (`window.__moreArrowsDebug()`):**
   - Record bounded metadata timing fields (`lastScanMs`, `lastDiagnosticsMs`, `lastFilterMs`, `scanReuseHits`, `scanFullRuns`) inside `window.__moreArrowsDebug()` (and the read-only Diagnostics modal) so actual Mac and iPhone Obsidian runtime numbers are observed during Owner verification.

---

## 9. Remaining Decisions or Blockers

**Blockers:** **None.** All codebase dependencies, backward-compatibility behaviors, CM6 `isolateHistory` mechanics, and Phase 1 gate prerequisites are verified.

**Minor Defaults (No Blocker — Confirming Alignment Only):**
- **Leaf Header Action Toggle (`D03`):** Per `D03` (*"Desktop Status Bar, optional leaf header action, and Command Palette"*), we propose enabling the leaf header action icon (`MarkdownView.addAction`, opening `ConnectionManagerModal` and showing an issue-count tooltip/active state when diagnostics exist) by default with a simple toggle in Settings (`Show connection manager button in note header`, default `true`) so iPhone users have 1-tap access without floating UI, and users who prefer a minimal header can turn it off anytime.
