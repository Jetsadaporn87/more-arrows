# MoreArrows Agent Guide

Concise operational map for working on the **MoreArrows** Obsidian plugin (container-scoped native SVG overlay supporting Live Preview and Reading View).

## Canonical Paths

- **Repository root (source of truth):** `/Users/apple/code/obsidian-custom/more-arrows`
  - Always operate inside this directory; ignore stale or non-existent paths such as `/Users/apple/code/more-arrows` or `~/.gemini/antigravity/scratch/more-arrows`.
- **Vault deploy target (iCloud):** `/Users/apple/Library/Mobile Documents/iCloud~md~obsidian/Documents/Engineering Work library/.obsidian/plugins/more-arrows/`
  - Override with `OBSIDIAN_VAULT="/path/to/vault" npm run deploy` when targeting another vault.
- **Baseline QA note:** `/Users/apple/Library/Mobile Documents/iCloud~md~obsidian/Documents/Engineering Work library/MoreArrows-Baseline-Test.md`

## Toolchain & Commands

Always prepend Node `v24.14.0` from `nvm` before running npm scripts:

```bash
export PATH="/Users/apple/.nvm/versions/node/v24.14.0/bin:$PATH"
cd /Users/apple/code/obsidian-custom/more-arrows
```

| Command | Purpose |
| :--- | :--- |
| `npm test` | Run unit tests (`node --test`). |
| `npm run check` | Typecheck (`tsc -noEmit -skipLibCheck`) + `npm test`. Run before every commit/deploy. |
| `npm run build` | Typecheck and bundle `main.js` via `esbuild.config.mjs production`. |
| `npm run deploy` | Runs `npm run check`, builds `main.js`, and copies `main.js`, `manifest.json`, and `styles.css` to the vault deploy target. |

## Runtime Inspection (Obsidian DevTools)

In Obsidian DevTools (`Cmd+Option+I`), call:

```js
window.__moreArrowsDebug?.()
```

Returns a snapshot of active **Live Preview** and **Reading View** instances — including anchor counts, measured host `origin` (`contentLeft` / `contentRight`), Reading View `anchorCache` state, and rendered SVG `specs` — for diagnosing alignment, folding, virtualization, or missing-arrow bugs without adding temporary `console.log` calls.

## Reference Docs (Read When Triggered)

- **[`CODING_STANDARDS.md`](CODING_STANDARDS.md)** — Read before editing `src/` or `styles.css`, and during every code review: enforces Live Preview ↔ Reading View parity, `getHostOrigin()` column bounds, centralized token scanner/serializer, iOS modal focus rules, virtualization vs folding, atomic CM6 edits, pointer-events/focus CSS, and Codex compatibility.
- **[`docs/technical-design-v2.md`](docs/technical-design-v2.md)** — Read when modifying arrow syntax parsing/serialization, Auto-Track lane allocation, line styles/presets, hover-to-focus, or atomic edit/delete flows.
- **[`docs/build-and-deploy.md`](docs/build-and-deploy.md)** — Read for architecture role map, MacBook/iPhone iCloud reload steps, and upstream git sync commands.
