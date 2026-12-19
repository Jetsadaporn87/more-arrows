# MoreArrows V3 — Technical Design & Phase Architecture

**Status:** Phase 0 Draft (Pending Owner Design Approval)  
**Baseline:** MoreArrows V2 (`582b0e1b4a1053b19f41380da5a686c26749553e` — Container-Scoped Native SVG Overlay supporting Live Preview & Reading View)  
**Companion Contract:** [`docs/anchor-identity-contract.md`](./anchor-identity-contract.md)  
**Governance Authority:** [`governance/roadmap.json`](../governance/roadmap.json) and [`governance/gates/phase-0.json`](../governance/gates/phase-0.json) through [`phase-5.json`](../governance/gates/phase-5.json)

---

## 1. Executive Summary & Architectural Direction

MoreArrows V2 established a reliable, container-scoped **Native SVG Overlay** architecture with **Live Preview ↔ Reading View parity**, centralized key-value syntax parsing/serialization, **Auto-Track** margin lane allocation, **Line Styles** (`solid` / `dashed` / `dotted`), **Presets**, **Hover/Tap-to-Focus**, and **Atomic CM6 Edit/Delete** transactions.

MoreArrows V3 evolves the plugin from a manual syntax-driven visual overlay into a structured interactive visual-thinking and knowledge-linking system across **six gated phases (`phase-0` through `phase-5`)**:

1. **Preserve V2 Stability & Backward Compatibility:** Zero breaking changes to V1/V2 arrow syntax and zero regressions across Mac and iPhone Obsidian.
2. **Enforce the 8 Coding Invariants:** Every phase upholds [`CODING_STANDARDS.md`](../CODING_STANDARDS.md) (Live Preview ↔ Reading View parity, `getHostOrigin()` single column source of truth, single token scanner & serializer, iOS modal focus safety, Reading View virtualization vs fold handling, atomic CM6 edits, scoped pointer-events & `--ma-box-color`, and Codex compatibility).
3. **Strict Phase-Gated Delivery:** A phase cannot begin until every dependency phase holds a valid controller acceptance receipt (`npm run gate:accept`) backed by candidate-specific automated tests, fresh independent read-only review, and actual Owner runtime/design attestations.

---

## 2. Phase Dependency Graph

Matches [`governance/roadmap.json`](../governance/roadmap.json) strictly (linear prerequisite chain):

```mermaid
flowchart LR
    P0["phase-0: Foundation & Stabilization"]
    P1["phase-1: Interaction System"]
    P2["phase-2: Connection Management"]
    P3["phase-3: Intelligent Visualization"]
    P4["phase-4: Semantic Knowledge"]
    P5["phase-5: Cross-Document Connections"]

    P0 --> P1 --> P2 --> P3 --> P4 --> P5
```

| Phase ID | Name | Depends On | Primary Goal |
| :--- | :--- | :--- | :--- |
| `phase-0` | Foundation & Stabilization | *(none)* | Fix preset migration, harden V2 regression & CM6 atomic undo/redo coverage, lock Anchor Identity Contract, V3 technical design, and V2 README accuracy. |
| `phase-1` | Interaction System | `phase-0` | Direct visual connection creation (Connect Mode, contextual Floating Toolbar, stateful Connection Controller). |
| `phase-2` | Connection Management | `phase-1` | Safe endpoint reconnection and note-wide Arrow Diagnostics (orphan/missing/duplicate/unclosed detection). |
| `phase-3` | Intelligent Visualization | `phase-2` | Shared Branch Routing (visual trunks preserving endpoint identity/direction) and non-destructive Relationship Layers. |
| `phase-4` | Semantic Knowledge | `phase-3` | Implement approved Anchor Identity Contract (Persistent Node Identity), semantic relationships, Relationship Graph, and deterministic JSON export. |
| `phase-5` | Cross-Document Connections | `phase-4` | Cross-note anchors, cross-note navigation, and scoped split-view rendering (with mobile fallback). |

---

## 3. Layered Module Architecture (V2 Baseline → V3 Evolution)

Future module names below (such as `src/connectionController.ts`) are architectural proposals and are not created until their respective phase unlocks.

| Layer | Existing V2 Modules | Planned V3 Extensions (Locked Until Phase Unlocks) | Architectural Responsibility |
| :--- | :--- | :--- | :--- |
| **Syntax & Document Ops** | `src/utils.ts`, `src/arrowDocumentOps.ts`, `src/consts.ts` | Diagnostics analyzer (Phase 2), Reconnect change builder (Phase 2), Persistent Node & semantic metadata extensions (Phase 4) | Single scanner (excluding fenced/inline code & `$`/`$$` math), centralized serializer, deterministic text change builders. |
| **Configuration & State** | `src/settings.ts`, `src/arrowsConfig.ts`, `src/main.ts` | `normalizeLoadedSettings()` / `migratePresets()` (Phase 0), Layer visibility UI state (Phase 3) | Safe settings normalization/migration preserving intentionally empty preset arrays; plugin command/event lifecycle. |
| **Interaction & Orchestration** | `src/quickInsertModal.ts` | `src/connectionController.ts` + Floating Toolbar (Phase 1), Reconnect & Diagnostics UI (Phase 2) | Multi-step interactive connection sessions using CM6 `ChangeDesc.mapPos` stale-offset protection and atomic CM6 dispatch. |
| **Geometry & Rendering** | `src/svgPathGenerator.ts`, `src/svgOverlayRenderer.ts`, `src/arrowsManager.ts`, `src/arrowsViewPlugin.ts`, `src/readingViewArrows.ts`, `styles.css` | Shared Branch Routing & Layer filtering (Phase 3), Split-view cross-leaf overlay & mobile fallback (Phase 5) | Shared pure-function path math + single SVG renderer mirrored across Live Preview and Reading View using `getHostOrigin()`. |
| **Knowledge & Cross-Note** | *(none in V2)* | Semantic Relationship Graph & JSON Exporter (Phase 4), Cross-note coordinator & rename/move handler (Phase 5) | Pure projection from Markdown source of truth; distinguishes unspecified vs asserted relationships; explicit cross-file failure/rollback handling. |

---

## 4. Detailed Phase Scope, Architecture & Acceptance Criteria

All acceptance criteria below mirror [`governance/gates/phase-0.json`](../governance/gates/phase-0.json) through [`phase-5.json`](../governance/gates/phase-5.json) without weakening or omitting any check.

---

### 4.1 `phase-0` — Foundation & Stabilization

- **Depends On:** None (unlocked baseline phase)
- **Scope:**
  1. **Preset migration fix:** Extract pure settings normalization (`normalizeLoadedSettings()` / `migratePresets()` in `src/settings.ts`, invoked by `ArrowsPlugin.loadSettings()` in `src/main.ts`) so missing/invalid preset arrays migrate to cloned `DEFAULT_PRESETS`, while an intentionally empty `presets: []` array persists across save and reload.
  2. **Baseline and regression tests:** Add `tests/presetMigration.test.mjs`, harden `applyAtomicTextChanges()` in `src/quickInsertModal.ts` (removing the non-atomic sequential `replaceRange` fallback in favor of single-transaction CodeMirror 6 `cm.dispatch({ changes })` with fail-closed behavior and user notice when `cm.dispatch` is unavailable), unify note-text and rendered-text scanning plus duplicate-start classification (`first start in document order wins`) so Live Preview (`scanLivePreviewArrowPosData()` / `collectArrowIdentifierPosData()` in `src/arrowsViewPlugin.ts`, with `rangeWithinExcludedContext()` retained as an additive CM6 Lezer guard), Reading View (`parseDocArrowMeta()` via `scanDocumentArrowTokens()`, rendered DOM text nodes via `scanPlainTextArrowTokens()` after `EXCLUDED_ANCESTOR_SELECTOR` excludes `code`/`pre`/`.math`/`.MathJax`, and DOM grouping in `src/readingViewArrows.ts`), Quick Insert (`scanNoteArrowIds()`), and Document Ops (`scanDocumentArrowTokens()` / `classifyArrowTokensForId()` in `src/arrowDocumentOps.ts`) behave consistently, fix Reading View cross-note ghost arrows in `src/readingViewArrows.ts` and `src/main.ts` (binding `ReadingViewDocumentState` ownership, generation-guarded async callbacks, `docArrowMeta` validation, and per-leaf cache invalidation without clearing cache on normal same-note scroll, covered by `tests/readingViewTransitions.test.mjs`), and expand `tests/arrowDocumentOps.test.mjs` with real CodeMirror 6 `EditorState` + `history()` single-step `undo`/`redo` verification exercising the actual production transaction dispatch (`applyAtomicTextChanges` / `executeEditArrow` / `executeDeleteArrow`).
  3. **Anchor identity contract (design/spike, not syntax migration):** Author [`docs/anchor-identity-contract.md`](./anchor-identity-contract.md) distinguishing edge identity, snapshot-scoped virtual node identity (explicitly non-stable across edits/movement), persistent node identity, lifetime, offset mapping, duplicate/orphan strategy, backward compatibility, and Phase 5 cross-note boundary constraints (requirements only; no premature syntax/storage/resolution finalization).
  4. **README v2 and V3 technical design:** Update [`README.en.md`](../README.en.md) and [`README.md`](../README.md) to reflect V2 accurately (Native SVG Overlay, Live Preview + Reading View, Auto-Track, key-value syntax, line styles, labels, presets, Quick Insert, hover/tap focus, atomic edit/delete) and publish this `docs/technical-design-v3.md`.
- **Acceptance Criteria (`governance/gates/phase-0.json`):**
  - `automated-check` (`tool`): `npm run check` exits 0 (TypeScript and all regression tests).
  - `preset-regression` (`reviewer`): Missing/invalid preset array migrates to defaults, intentionally empty array stays empty after reload; regression tests cover both.
  - `compatibility-review` (`reviewer`): Review V2 syntax round-trip, scanner exclusions, atomic undo/redo coverage, and the eight coding standards. No undocumented behavior changes.
  - `anchor-contract` (`reviewer`): Document stable anchor vs edge identity, lifetime, offset mapping, duplicate/orphan strategy, backward compatibility and cross-note future boundary; no unnecessary syntax rewrite.
  - `documentation` (`reviewer`): README reflects V2; V3 design defines phase dependencies, scope and acceptance criteria.
  - `mac-runtime` (`owner`): On actual Mac Obsidian baseline note, verify Live Preview and Reading View rendering, focus, fold/scroll, editing and single-step undo/redo; record observed outcomes.
  - `ios-runtime` (`owner`): On actual iPhone Obsidian same candidate, verify scroll, tap, folding, modal keyboard and baseline rendering; record observed outcomes.
  - `design-approval` (`owner`): Approve Anchor Identity Contract and V3 technical design after reviewing them.

---

### 4.2 `phase-1` — Interaction System

- **Depends On:** `phase-0` (accepted)
- **Candidate Lineage & Evidence Integrity:**
  - Candidate `2d2755dfb71dc231b87df33790c2ded3ae95a32384cbc6b91a61d146bf11975f` failed Owner `runtime-parity` verification (`check-f7c2257a-3220-4321-848d-dd88155dbbe6.json`, preserved intact): mixed plain/bold Markdown fragmented `.arrow-box` spans into six padded boxes overlapping checkboxes, `querySelector("[data-arrow-box-for]")` anchored to the first fragment only, long `straight,box` spans crossed intervening paragraphs without routing guidance, and iPhone Native Text Selection interaction did not appear.
  - Candidate `a4ef992b73845b9ed11c6f71bd83cb2289098715de5d6b5df0ef3f4ab065cb48` replaced DOM box borders with SVG-overlay logical box rendering (`computeLogicalBoxGeometry()`, `resolveBoxAnchorRect()`, `findBoxElements()` `querySelectorAll`, `avoidRects`, `pairBoxDecorationsInDocumentOrder()`) and added initial read-only Stage 1–4 diagnostics, leaving P1-03 deferred and iPhone touch/viewport causes unresolved.
  - Option 1 Remediation builds on `a4ef992b...` to close remaining Live Preview/Reading View edge cases, add opt-in P1-03 routing guidance, and harden P1-04 mobile lifecycle/viewport/focus handling and bounded metadata-only diagnostics. All prior `2d2755df...` failure evidence remains preserved and runtime attestations are never transferred across candidates.
- **Scope:**
  1. **Connect Mode & Opt-In Routing UX (`src/connectionController.ts`, `src/arrowDocumentOps.ts`):** Interactive source → target arrow creation inside **Live Preview only** (`editorLivePreviewField` + `MarkdownView.getMode() === "source"`) supporting forward, backward, and adjacent ranges across preset-driven Hybrid tags while preserving original user text verbatim and allocating non-colliding `a<N>` IDs via `scanDocumentArrowTokens()` + `serializeArrowStartTag()` / `serializeArrowEndTag()` / `serializeArrowBoxClosingTag()`. When a valid `straight,box` connection spans intervening non-empty lines/paragraphs, `evaluateMarginBoxRecommendation()` surfaces an optional, non-intrusive `[Use Margin Box]` suggestion in the Dock Bar requiring explicit user click (`applyMarginBoxRecommendation()`); ignoring it preserves the selected preset and its settings unchanged (no Phase 3 obstacle router).
  2. **Contextual Floating Toolbar, Mobile Reliability & Bounded Diagnostics (`FloatingConnectToolbar`, `styles.css`, `src/main.ts`):** Progressive disclosure with scoped pointer events (`pointer-events: none` on pill/dock/hint containers; `pointer-events: auto` + `pointerdown`/`mousedown` `preventDefault()` strictly on interactive buttons) and command fallbacks (`Connect selection (Connect Mode)`, `Cancel Connect Mode`). Mobile (`Platform.isMobile`) hardens touch drag recovery (`window` `pointerup`/`pointercancel` + mobile `document` `selectionchange`), positions the mobile dock above `visualViewport` keyboard occlusion (`computeMobileDockBottomOffset()`), avoids premature blur-hiding during toolbar taps without weakening desktop `view.hasFocus` safety, and maintains a bounded 12-entry local metadata-only event ring buffer plus pre-Command-Palette `lastActiveSelection` snapshot (offsets, lengths, flags, and event names only — zero note content). Suspected iOS causes remain hypotheses until verified on a real iPhone.
  3. **Connection Controller & Unified SVG Logical Box Rendering (`ConnectionStateMachine`, `ConnectionController`, `src/svgPathGenerator.ts`, `src/svgOverlayRenderer.ts`, `src/arrowsManager.ts`, `src/readingViewArrows.ts`):** Explicit `[Connect Here]` confirmation (never globally intercepting `Enter`; `Escape` cancels only when active). Protects source anchors across CM6 `ChangeDesc.mapPos` plus `iterChangedRanges` interior-edit checks, exact `sourceText` snapshot validation, `docRevision` tracking, excluded Markdown/Lezer context validation (`getExcludedMarkdownRanges()` / `rangeWithinExcludedContext()`), document-switch/view-mode/unload auto-cancellation, and single-transaction CM6 dispatch (`applyAtomicTextChanges()`). `.arrow-box` acts as a zero-reflow inline semantic anchor while `computeLogicalBoxGeometry()` / `resolveBoxAnchorRect()` / `SvgOverlayRenderer.syncBoxes()` render unified visual-line boxes (clamping task-list checkboxes cleanly via `avoidRects`, suppressing Live Preview start boxes when all ends are folded, scoping `findBoxElements()` fallback strictly away from unrelated `data-arrow-box-for` owners, and matching chosen visual-line `hasTextToRightOnSameVisualLine()` checks across Live Preview and Reading View; covered by `tests/svgPathGenerator.test.mjs`, `tests/readingViewTransitions.test.mjs`, and `tests/connectionController.test.mjs`).
- **Acceptance Criteria (`governance/gates/phase-1.json`):**
  - `automated-check` (`tool`): `npm run check` exits 0 (TypeScript and all regression tests).
  - `interaction-review` (`reviewer`): Connect source/target via centralized parser/serializer and atomic operation; cancel, invalid selection, document switch and stale offsets safe; toolbar is contextual and does not block selection.
  - `runtime-parity` (`owner`): Test desktop and iPhone create/cancel/connect flow and toolbar; verify Live Preview/Reading View rendering parity and no V2 regression.

---

### 4.3 `phase-2` — Connection Management

- **Depends On:** `phase-1` (accepted — candidate `cf5555185cf445af34bc96a01274da816257433c346a0aa4a0e6453fb1ec45eb`, commit `e6aabcffc6a2bb22dbfb59a22c7deae3bdae74bf`)
- **Frozen Design Specification:** [`docs/phase-2-connection-management.md`](./phase-2-connection-management.md) (SHA-256: `31bd58edc3f6e8ed6e3b7b3df7ff04b60e9d0ad996a9e309db8477d213e483c3`)
- **Explicit Connection Mode Addendum:** [`docs/phase-2-explicit-connection-mode.md`](./phase-2-explicit-connection-mode.md) (`CM-R01`–`CM-R04`, `D-M1`–`D-M3`, Safeguards `S01`–`S05`, and independent mobile layout remediation)
- **Approved Owner Decisions & Guardrails (`D01`–`D04`, Refinements `A`–`G`):**
  - `D01` — Single click/tap on `●` selects the connection (opening the Selected Dock Bar with `[Jump ↔]` for both Mac and iPhone); `Alt+Click` on desktop performs immediate endpoint navigation.
  - `D02` — Diagnose `empty-box` and `unclosed-box`; standalone non-box point tags remain valid; preserve legacy intra-block single-`\n` soft-newline boxes via block-bounded pairing without automatic migration.
  - `D03` — Entrypoints via Desktop Status Bar, optional note leaf header Connection Manager action (`MarkdownView.addAction`, enabled by default with Settings toggle `showHeaderManagerButton: boolean`), and Command Palette (with zero duplicate actions across leaf, mode, or settings changes).
  - `D04` — Non-box endpoint reconnect requires a non-empty destination text selection (`[from, to]`); Quick Insert keeps existing caret-placement behavior.
  - Mandatory guardrails: two-tier identity (`ConnectionGroupId` vs `SnapshotBranchRef`), post-mutation branch ordinal re-resolution, stale-ordinal fail-closed validation, explicit target selection before multi-target branch deletion, lossless raw-token relocation with pre-dispatch post-validation, `isolateHistory.of("full")` undo isolation verified against real CM6 `history()`, and two-layer passive diagnostics reusing `ArrowsViewPlugin` scanner tokens.
- **Scope:**
  1. **Hybrid Selection & Lossless Reconnect Endpoint:** Select connections via SVG path (`elementsFromPoint` branch-aware hit-testing + native disambiguation `Menu`), anchor dots (`●`), or cursor; move a source (group-level) or specific target branch (branch-level) to a new anchor position while preserving `edgeId`, unknown `key=value` options, untouched sibling endpoints, and wrapped text verbatim; validate IDs/ownership before mutation, re-resolve moved branch ordinals after commit, and commit in a single isolated CM6 transaction (`isolateHistory.of("full")`).
  2. **Two-Layer Passive Arrow Diagnostics & Guided Repair:** Deterministic note-level inspection reusing `scanDocumentArrowTokens()` and Markdown block boundaries to identify `unpaired-start`, `orphan-end`, `duplicate-start`, `unclosed-box`, `stray-box-closing`, and cursor-aware `empty-box` without misreading fenced code, inline code, or `$`/`$$` math blocks, surfaced via `ConnectionManagerModal`, jump-to-location navigation, and fail-closed Guided Repairs with explicit mutation scope previews.
- **Acceptance Criteria (`governance/gates/phase-2.json`):**
  - `automated-check` (`tool`): `npm run check` exits 0 (TypeScript and all regression tests).
  - `management-review` (`reviewer`): Reconnect preserves untouched endpoints and text, validates IDs and supports atomic undo; diagnostics identify orphan/missing/duplicate/unclosed tags without misreading code/math.
  - `runtime-parity` (`owner`): Test reconnect, diagnostics navigation, undo and regression on Mac and iPhone.

---

### 4.4 `phase-3` — Intelligent Visualization

- **Depends On:** `phase-2` (accepted)
- **Scope:**
  1. **Shared Branch Routing:** Pure-function routing extension in `src/svgPathGenerator.ts` (mirrored across `src/arrowsManager.ts` and `src/readingViewArrows.ts` via `getHostOrigin()`) allowing multi-endpoint arrows to share clean visual trunks while preserving individual endpoint identity, arrowheads/direction, hover/tap focus targeting, narrow-viewport safety, virtualization, folding, and label placement.
  2. **Relationship Layers:** Non-destructive visual filtering/toggling of arrow subsets (e.g., by style/color/group/layer) strictly in rendering/UI state — toggling layers must **never** mutate note Markdown.
- **Acceptance Criteria (`governance/gates/phase-3.json`):**
  - `automated-check` (`tool`): `npm run check` exits 0 (TypeScript and all regression tests).
  - `visualization-review` (`reviewer`): Shared trunks preserve endpoint identity and direction; layer filtering does not change Markdown; narrow view, virtualization, folding and label routing checked in both hosts.
  - `runtime-parity` (`owner`): Verify shared branches, toggles, scroll/fold, dense arrows and narrow screens in both views on Mac and iPhone.

---

### 4.5 `phase-4` — Semantic Knowledge

- **Depends On:** `phase-3` (accepted)
- **Scope:**
  1. **Node Identity:** Implement the approved [`docs/anchor-identity-contract.md`](./anchor-identity-contract.md) — additive Persistent Node Identity independent of edges while preserving 100% readability of legacy V1/V2 syntax (with legacy endpoints projected only as snapshot-scoped virtual nodes, never misrepresented as persistent).
  2. **Semantic Relationships:** Opt-in semantic relationship metadata on edges, explicitly distinguishing **unspecified/unknown** visual links from **asserted** semantic relationships.
  3. **Relationship Graph:** Interactive in-Obsidian graph view projecting Markdown nodes and relationships with selection and jump-to-note navigation.
  4. **JSON Export:** Deterministic, schema-versioned JSON export of a document snapshot's nodes (explicitly tagging persistent vs snapshot-scoped virtual nodes) and edges (explicitly distinguishing unspecified vs asserted relationships).
- **Acceptance Criteria (`governance/gates/phase-4.json`):**
  - `automated-check` (`tool`): `npm run check` exits 0 (TypeScript and all regression tests).
  - `semantic-review` (`reviewer`): Approved anchor contract implemented; identity independent of edge, legacy syntax remains readable; graph/export deterministic and distinguish unknown relationships from asserted ones.
  - `graph-runtime` (`owner`): Verify graph selection/navigation, semantic editing, exported JSON and backward compatibility in actual Obsidian.

---

### 4.6 `phase-5` — Cross-Document Connections

- **Depends On:** `phase-4` (accepted)
- **Scope:**
  1. **Cross-note anchors:** Connect Persistent Node Identities across notes within the same vault under the boundary constraints in [`docs/anchor-identity-contract.md`](./anchor-identity-contract.md) Section 7 (concrete syntax, storage format, and reference resolution mechanism to be designed and approved at Phase 5 entry).
  2. **Cross-note navigation:** Jump between connected notes/anchors with resilient handling of file renames, folder moves, deletions, and missing endpoints.
  3. **Split view rendering:** Container/leaf-scoped SVG overlay across visible split panes on desktop with non-blocking pointer-events and explicit navigation fallback on mobile/single-pane layouts.
- **Acceptance Criteria (`governance/gates/phase-5.json`):**
  - `automated-check` (`tool`): `npm run check` exits 0 (TypeScript and all regression tests).
  - `cross-note-review` (`reviewer`): Rename/move/delete and missing endpoints handled; source-of-truth contract maintained; cross-file edits have explicit rollback/failure behavior; split-view overlay scoped.
  - `cross-note-runtime` (`owner`): Verify same-vault cross-note creation/navigation, split view on supported desktop and mobile fallback; verify no unrelated note mutation.

---

## 5. Verification, Governance & Release Discipline

Every V3 phase follows the deterministic Gate Controller workflow in [`governance/README.md`](../governance/README.md):

1. **Pre-Flight:** `npm run gate:status -- phase-N` and `npm run gate:brief -- phase-N --role builder` (never start a locked phase).
2. **Automated Verification:** `npm run gate:run -- phase-N` executes `npm run check` (`tsc -noEmit -skipLibCheck && node --test tests/*.test.mjs`) and binds the pass receipt to the exact 64-character candidate SHA-256 fingerprint.
3. **Independent Review:** Inspect `npm run gate:review-context -- phase-N`, then execute `npm run gate:review -- phase-N` using a fresh read-only Codex CLI session. Reviewer findings are recorded against the exact candidate; any code/doc fix invalidates prior receipts and requires re-running `gate:run` and `gate:review`.
4. **Owner Verification:** The actual Project Owner verifies real runtime behavior (Mac and iPhone Obsidian on `MoreArrows-Baseline-Test.md` / phase fixtures) and approves design documents via `npm run gate:attest` for the exact candidate.
5. **Phase Acceptance:** Only when `gate:status` returns `PASS` for every check on the same candidate may `npm run gate:accept` unlock `phase-(N+1)`.
6. **No Unauthorized Side Effects:** No automatic `npm run deploy`, `git commit`, `git push`, or `git tag` without separate explicit owner authorization.
