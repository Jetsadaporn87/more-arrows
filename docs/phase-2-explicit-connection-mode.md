# MoreArrows V3 — Phase 2 Explicit Connection Interaction Mode (Refinement Addendum)

**Status:** Approved Phase 2 Architectural Refinement (Supersedes gesture-only mobile remediation)  
**Predecessor Baseline:** Accepted Phase 1 (`e6aabcffc6a2bb22dbfb59a22c7deae3bdae74bf` / `cf5555185cf445af34bc96a01274da816257433c346a0aa4a0e6453fb1ec45eb`)  
**Prior Runtime Evidence Preserved:** `8c920613` (`3c12054e-d24f-4b03-81e2-e87e717c013a`), `eb5c502e` (`c1c38c25-61dc-41d8-a171-75f1ea1a2594`)  
**Frozen Base Spec (Preserved Unmodified):** [phase-2-connection-management.md](phase-2-connection-management.md)  
**Approved Decisions:** `CM-R01 (A)`, `CM-R02 (B)`, `CM-R03 (C)`, `CM-R04 (C)`, `D-M1 (H1)`, `D-M2 (B)`, `D-M3 (A)`

---

## 1. Interaction Mode vs Operation State & Effective Ownership

Instead of racing mobile touch heuristics against CodeMirror's `contenteditable` focus/caret placement, Phase 2 separates **per-leaf Interaction Mode** from the existing **`ConnectionStateMachine` Operation State**:

| Leaf `InteractionMode` | `ConnectionStateMachine` `status` (for this leaf) | Derived `EditorOwnership` | Editor & CM6 Configuration | Arrow & Overlay Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `normal` | `idle` | `normal` | MoreArrows Compartment empty `[]` (host-owned editing & selection preserved) | Path/label selection disabled; plain `●` dots do not hijack editing (`Alt+Click` on desktop still jumps) |
| `connection` | `idle` \| `selected` | `connection_browse` | `Prec.highest(EditorView.editable.of(false))` + Mutation Guard; **`EditorState.readOnly` NOT set** so CM6 Undo/Redo continues working; native scrolling preserved | Subtle browsing emphasis; expanded invisible hitboxes (`20px` desktop, `26px` mobile); path/label/`●` selection + overlap disambiguation (`Menu`) active; unrelated arrows dim only when `selected` |
| `normal` \| `connection` | `source_selected` \| `reconnecting` | `anchor_select` | `EditorView.editable` override removed (host controls native selection & iOS blue handles) + Mutation Guard active across Connect, Reconnect & Guided Repair | Competing arrow hitboxes disabled; accidental typing/deletion blocked; native selection handles preserved |

## 2. Architecture Safeguards (`S01`–`S05`)

### `S01` — Host Ownership & Reversible Configuration
- Per-editor `Compartment` (`ownershipCompartment`) owned by `ConnectionController`, scoped per `EditorView` instance.
- `EditorView.editable.of(false)` at `Prec.highest` is applied **only** during `connection_browse`.
- On exiting `connection_browse` (`anchor_select` or `normal`), MoreArrows removes its override (`Compartment.reconfigure([])` or mutation guard only) — **never** forcing `editable: true`, so pre-existing host or third-party `editable=false` states remain intact.
- Never sets `EditorState.readOnly.of(true)` and never mutates CM6's `contenteditable` DOM attribute directly.

### `S02` — Defense-in-Depth Mutation Guard & Documented Limits
Combined guard active during `connection_browse` and `anchor_select`:
1. **`EditorView.domEventHandlers`:** Blocks mutating `beforeinput`, `paste`, `cut`, `drop`, and direct editing `keydown` keys while preserving navigation/selection, `Escape`, Copy (`Mod+C`), Select All (`Mod+A`), and Undo/Redo (`Mod+Z`, `Mod+Shift+Z`, `Mod+Y`).
2. **`EditorView.inputHandler`:** Intercepts direct DOM text/IME replacement commits (`return true`) while active.
3. **`EditorState.transactionFilter`:** Blocks `tr.docChanged` transactions carrying `userEvent` `"input"`, `"delete"`, or `"move"`, while explicitly allowing:
   - non-mutating selection/effect transactions (`!tr.docChanged`),
   - MoreArrows atomic transactions tagged with `MORE_ARROWS_TX_ANNOTATION`,
   - Undo/Redo transactions (`undo` / `redo`), and
   - unannotated external/plugin sync transactions.

**Documented Mutation Paths That Cannot Be Intercepted Safely:**
- Direct filesystem / iCloud Drive external writes (caught by `vault.on("modify")` → `S05` cache invalidation).
- Third-party plugin programmatic transactions without user-input annotations (must NOT be blocked blindly; handled by `S05` `ChangeDesc.mapPos` + snapshot revalidation or safe cancel).
- Transient OS/IME intermediate DOM composition before CM6 commit (rejected by `inputHandler` / `beforeinput` / `transactionFilter` or detected by `S05`).

### `S03` — Configuration & Leaf Isolation
- Mode state (`leafModes: Map<MarkdownView, ...>`) is keyed per `MarkdownView` leaf, binding `documentId`, `editorView`, and effective `EditorOwnership`.
- Restricting leaf A (even when leaves A and B display the exact same file path) never restricts leaf B.

### `S04` — Lifecycle & Focus Safety
- All MoreArrows overrides, DOM classes (`.more-arrows-connection-mode`, `.more-arrows-anchor-select`), stale sessions, listeners, observers, and timers are released on: header toggle OFF, `file-open` to a different document, `EditorView` replacement, leaf destruction, unsupported view mode, or plugin `onunload()`.
- Tapping toolbars, opening Obsidian `Menu`, opening `ConnectionManagerModal`, or transient `blur` does **not** cancel Connection Mode or active Anchor Selection.

### `S05` — Snapshot Consistency & Context-Aware Transitions (`CM-R03`)
- Both `ActiveConnectSession` and `ActiveReconnectSession` store `originMode: InteractionMode`.
- On successful Connect, Reconnect, or Guided Repair: atomic commit completes → dock dismisses → operation highlights clear → concise `Notice` confirms completion → controller returns to `originMode` in `idle` state.
- On recoverable validation failure: operation & `anchor_select` ownership remain active with an explicit failure message.
- On Cancel / `Esc`: zero Markdown mutation; returns cleanly to `originMode`.

## 3. Header Entry (`D-M1: H1`) & Visual Focus (`CM-R04`)

- Two compact per-leaf header actions (duplicate-free `Map<MarkdownView, HTMLElement>`):
  1. **Connection Mode Toggle** (`.more-arrows-mode-toggle`, `.is-active` + `aria-pressed` when ON) + Command Palette `Toggle Connection Mode`.
  2. **Connection Manager / Diagnostics Action** (`.more-arrows-header-action`, governed by existing `showHeaderManagerButton` toggle, `.is-warning` even when `0` arrows render).
- Restores `8c920613` visual baseline (`Manage` / `×` Selected Dock labels, mobile spacing), retains `.more-arrows-connect-actions.is-hidden`, and drops `eb5c502e`'s cramped `.is-reading-selection` CSS rules.

## 4. Independent Mobile Layout & Bounded Runtime Diagnostics (Stage C)

- Containing-block parity: `.markdown-reading-view { position: relative; }` matches `.markdown-source-view.mod-cm6`.
- Host-agnostic clearance (`computeMobileDockBottomOffset`): measures actual visible bottom-chrome bars (excluding `.menu`, `.modal-container`, `.modal`, `.popover`, `.notice-container`, hidden elements, and note containers), applies settled RAF + bounded `180ms`/`340ms` transition sync, avoids double-counting measured obstruction + safe-area insets, never collapses to bare `8px` when keyboard is closed without DOM chrome, and records bounded, prose-free `mobileLayout` + `interactionState` diagnostics accessible on iPhone.
