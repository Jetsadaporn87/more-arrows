# MoreArrows Coding & Review Standards

Obsidian-specific engineering invariants for this repository. Apply and verify **every rule below** on any change touching `src/` or `styles.css`.

---

## 1. Live Preview ↔ Reading View Parity

- **Rule:** Mirror every layout, routing, line-style, label, hover/tap focus, box-styling, and fold-handling change across both rendering hosts:
  - **Live Preview:** `src/arrowsManager.ts` and `src/arrowsViewPlugin.ts`
  - **Reading View:** `src/readingViewArrows.ts`
  - **Shared geometry & SVG DOM:** Keep path math in `src/svgPathGenerator.ts` and SVG rendering/interaction in `src/svgOverlayRenderer.ts` so both hosts share one implementation.
- **Why:** Users switch freely between Live Preview and Reading View on macOS and iOS; fixing only one host causes immediate visual drift on `MoreArrows-Baseline-Test.md`.
- **Review check:** If a PR touches `arrowsManager.ts` or `arrowsViewPlugin.ts`, confirm the corresponding path in `readingViewArrows.ts` (and vice versa) is updated or explicitly justified.

## 2. Single Column Source of Truth (`getHostOrigin()`)

- **Rule:** Measure text column bounds (`contentLeft`, `contentRight`) **once per frame** inside `getHostOrigin()` from visible `.cm-line` elements (Live Preview) or rendered block elements (Reading View), then pass that `origin` into every path builder.
- **Guardrail:** Never assume `.cm-content` or `.markdown-preview-sizer` width equals the visible text column width — when Obsidian's **Readable Line Length** is enabled, container edges sit far outside the centered text column, pushing margin/diagonal arrows off into empty whitespace.
- **Review check:** Verify no per-arrow geometry helper re-queries container widths instead of consuming `origin.contentLeft` / `origin.contentRight`.

## 3. Single Token Scanner & Serializer

- **Rule:**
  - Use `scanDocumentArrowTokens()` in `src/arrowDocumentOps.ts` whenever scanning note text for `{...}` arrow tokens.
  - Use `serializeArrowStartTag()` and `serializeArrowEndTag()` in `src/utils.ts` whenever generating or updating arrow tags.
- **Guardrail:** Never write ad-hoc `{...}` regexes or hand-concatenated tag strings in UI/modal/command code (such as `src/quickInsertModal.ts`). Ad-hoc regexes miss fenced code blocks (`` ``` ``), inline code (`` ` ``), and math blocks (`$$`) and drift from the key-value serializer rules.
- **Review check:** Grep modified UI files for raw brace regexes (`\{[^}]+\}`) or manual `` `{${id}` `` tag assembly; route all callers through `scanDocumentArrowTokens()` and the serializers in `src/utils.ts`.

## 4. iOS / Mobile Modal Focus Rule

- **Rule:** Inside Obsidian modals (`src/quickInsertModal.ts`), pre-create conditional DOM nodes during initial render and toggle `.is-hidden` / `.is-active` classes directly inside text input `onChange` callbacks.
- **Guardrail:** Never call `renderForm()` (or tear down/rebuild `contentEl`) inside a text input's `onChange` handler. Re-rendering destroys the active `<input>`, dropping focus and dismissing the iOS software keyboard on every keystroke.
- **Review check:** Inspect every `onChange` callback on text inputs in modal code to confirm it only mutates state and toggles classes/attributes on existing nodes.

## 5. Reading View Virtualization vs Folded Content

- **Rule:** In `src/readingViewArrows.ts`, treat the two non-visible DOM states differently:
  - **Removed / virtualized nodes** (scrolled out of Obsidian's Reading View viewport): preserve their last measured coordinates in `anchorCache` so long cross-section arrows stay anchored while scrolling.
  - **In-DOM `0×0` hidden / folded nodes** (collapsed headings, callouts, or lists): treat as hidden and skip drawing arrows for them so collapsed sections never produce ghost arrows.
- **Cache invalidation:** Clear `anchorCache` on fold collapse/expand events, layout width changes, and document switches — never clear it on ordinary scroll events.
- **Review check:** Confirm `anchorCache.clear()` is wired only to structural/width invalidation and that in-DOM zero-rect anchors are filtered rather than read from stale cache.

## 6. Atomic Document Edits

- **Rule:** Dispatch any multi-point edit or delete (start tag, all matching end tags, and `{/id}` box closings) as a **single CodeMirror 6 transaction** via `cm.dispatch({ changes })`, using change lists produced by `buildEditArrowChanges()` or `buildDeleteArrowChanges()` in `src/arrowDocumentOps.ts`.
- **Why:** A single CM6 transaction guarantees `Cmd+Z` (Undo) reverts every tag in the pair cleanly in one step and prevents offset drift across sequential replacements.
- **Review check:** Verify no edit/delete command loops over `editor.replaceRange()` for individual tags in the same arrow pair.

## 7. Pointer-Events & Focus Styling

- **Rule:**
  - Keep `.more-arrows-svg { pointer-events: none; }` so the overlay never blocks text selection or caret placement.
  - Isolate hover and mobile tap targets strictly to `.more-arrows-hitbox` (`pointer-events: stroke`) and `.more-arrows-label` (`pointer-events: all`).
  - Set the CSS custom property `--ma-box-color` on `.arrow-box` elements in **both** Live Preview and Reading View, and reference `var(--ma-box-color, currentColor)` in `styles.css` for `.arrow-box` focus highlights.
- **Review check:** Inspect `styles.css`, `src/svgOverlayRenderer.ts`, `src/arrowsViewPlugin.ts`, and `src/readingViewArrows.ts` to confirm pointer-events stay scoped and `--ma-box-color` is populated in both views.

## 8. Codex Compatibility

- **Rule:** Never move, rename, or delete `.codex` files/directories or uncommitted workspace changes without explicit user confirmation. When adjustments are needed, modify files in-place or copy instead of moving/deleting.
- **Review check:** Before cleaning up directories or running destructive git/filesystem commands, verify no `.codex` paths or unapproved untracked work are affected.
