# MoreArrows Agent Guide

Concise operational map for working on the **MoreArrows** Obsidian plugin (container-scoped native SVG overlay supporting Live Preview and Reading View).

## Canonical Paths

- **Repository root (source of truth):** `/Users/apple/code/obsidian-custom/more-arrows`
  - Always operate inside this directory; ignore stale or non-existent paths such as `/Users/apple/code/more-arrows` or `~/.gemini/antigravity/scratch/more-arrows`.
- **Vault deploy target (iCloud):** `/Users/apple/Library/Mobile Documents/iCloud~md~obsidian/Documents/Engineering Work library/.obsidian/plugins/more-arrows-studio/`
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

## V3 development governance (required)

Before starting a V3 phase, run `npm run gate:status -- phase-N` and `npm run gate:brief -- phase-N --role builder`. Work only on an unlocked phase. Follow `governance/README.md` and `governance/gates/phase-N.json`; do not weaken acceptance criteria to pass a gate. Run `npm run gate:run -- phase-N` after all changes. Use a fresh independent Reviewer (read-only Codex via `npm run gate:review -- phase-N`, or separately assigned reviewer); owner runtime/design attestations must come from the actual project owner. Use the exact candidate fingerprint, never reuse old results or self-approve as another role. Accept only when the controller returns PASS. No automatic deployment, Git commit, push or tag. A BLOCKED or FAIL gate prevents phase advancement; it does not forbid investigation or remediation within the unlocked phase. This is a local cooperative workflow, not a security boundary.

For Antigravity / Gemini Neon: act as Orchestrator/Builder, never as the independent Codex Reviewer. Inspect `npm run gate:review-context -- phase-N` before review and use `npm run gate:review -- phase-N`; the controller supplies criterion-specific routes, candidate and change map. Do not ask Codex to scan the entire repo. Review results may be FAIL/BLOCKED; fix only within the unlocked scope. If terminal permissions block Codex, request scoped user approval rather than bypassing sandbox.

Reviewer runtime: use the normal `gate:review` command; `governance/reviewer-runtime.json` selects the verified Homebrew executable on this Mac and falls back to PATH on other machines. Do not install or modify global Codex configuration. The reviewer starts with user config ignored; the local project policy and context packet define scope.
