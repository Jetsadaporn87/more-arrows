# MoreArrows V3 development governance

## Scope and roles

Construction installs development tooling only; no Plugin runtime changes or automatic deployment. V3 starts with Foundation & Stabilization (phase-0). The roadmap is in `roadmap.json`; each gate is in `gates/`. All listed criteria are mandatory. Treat this as the approved feature direction and proposed detailed acceptance criteria; the owner may revise criteria explicitly before acceptance, never merely to bypass a failure.

Roles are defined in `agents/`: Orchestrator assigns work, Builder edits only unlocked scope, a fresh independent Reviewer reviews read-only, Owner personally verifies runtime/design. The CLI controller is deterministic; its PASS/FAIL/BLOCKED does not come from an LLM. A reviewer is not an owner. There is no autonomous multi-agent background daemon.

## Commands (repository root, Node 24)

```sh
export PATH="$HOME/.nvm/versions/node/v24.14.0/bin:$PATH"
npm run gate:status -- phase-0
npm run gate:brief -- phase-0 --role builder
npm run gate:run -- phase-0
npm run gate:review -- phase-0
```

`gate:run` executes the allowlisted `npm run check` (TypeScript + all tests), saves stdout/stderr with exit code and candidate hash. It does not build or deploy. `gate:review` launches a separate noninteractive Codex CLI session with read-only sandbox, no approval escalation and structured output schema. It may consume the configured Codex account's usage. It records reviewer-only findings, never owner approvals; malformed, incomplete, stale or failed invocations cannot approve a gate. If Codex is unavailable, assign another independent reviewer and record their actual findings. Reviewer output is model judgment, not proof of runtime behavior. The runner is opt-in; never invoke it on unrelated repositories.

For each human/independent-review check, obtain actual observations first; copy the 64-character candidate value from status and pass it explicitly:

```sh
npm run gate:attest -- phase-0 --candidate <HASH> --check mac-runtime --role owner --by "<actual owner>" --verdict pass --note "<actual device, mode, fixture, observed results>"
npm run gate:accept -- phase-0 --candidate <HASH> --by "<actual orchestrator>"
npm run gate:status -- phase-1
```

The first example is a template, not real evidence. Use fail or blocked when appropriate. Notes must be at least 20 characters. No approval is created automatically for a pending human check. The `accept` command rejects non-PASS, stale candidate or unaccepted dependencies. Only an explicit acceptance receipt unlocks the next phase. After accepting, review the diff and commit/tag separately if the owner authorizes it. The content fingerprint remains unchanged by committing the same files. A new phase may modify files without invalidating the *historical* accepted predecessor, but its own checks start fresh. If a predecessor policy changes or its accepted evidence is no longer valid, downstream phases lock.

Exit codes: 0 = PASS (or successful brief/accept); 1 = FAIL; 2 = BLOCKED/invalid input/error. A successful test run can still return 2 because human or reviewer evidence is pending.

## Evidence contract and limitations

Evidence is local under `evidence/phase-N/` (gitignored by default). Unique JSON receipts contain phase, check ID, role, actor, verdict, observation, timestamp, Git HEAD, policy SHA-256, and candidate SHA-256. Tool logs and reviewer reports are saved with SHA-256. Acceptance receipts bind the exact current evidence receipt hashes and predecessor receipt hashes. Previous results remain on disk but cannot pass a changed candidate. Back up relevant evidence separately if sharing a review; never publish private runtime notes or logs without owner approval.

Candidate = SHA-256 of sorted tracked and non-ignored untracked Git paths, file content hashes and executable bits; tracked missing files are marked. Evidence files are excluded to avoid self-invalidation. Ignored dependencies and local Obsidian settings are not covered; runtime attestations must specify the tested app/device/fixture. No snapshots of user vault notes are copied by this tooling.

This is an append-only-by-convention local workflow, not tamper-proof security or cryptographic identity/authentication. Actor/role attestations are self-declared and must be supplied by the actual actor; an actor with filesystem write permissions can modify code or receipts. Hashes detect ordinary artifact changes but do not defend against a malicious local user. Use sequential runs, no concurrent evidence writers for the same phase. Git commits, CI enforcement, branch protection and signatures are outside this initial construction. Do not equate gate acceptance with release approval.

## First next action

Phase-0 is not accepted yet. Fix preset migration and add tests, establish baseline runtime verification, draft anchor contract and V3 technical design, update README; run gate again for the final candidate. Do not implement Phase 1 features until Phase 0 is accepted.

## Antigravity / Gemini Neon and targeted review

Open the repository root as the Antigravity workspace. Gemini acts as orchestrator/builder and must follow AGENTS.md. The gate commands are model-independent. If Antigravity terminal sandbox prevents Codex access or network authentication, approve the narrowly scoped host execution via the app, not a blanket permission change. Codex is a fresh read-only independent reviewer; no shared chat history is required.

Run `npm run gate:review-context -- phase-0` to inspect the actual task packet before invoking `gate:review`. `review-routes.json` maps criterion IDs to initial files. The packet includes phase scope, exact candidate, Git diff base, changed and untracked paths, missing entrypoints and current automated evidence. Future file names are proposals, and reviewer may follow actual dependencies only with justification. Generated bundles are excluded from initial diff review, not from fingerprint. Context packets and reports are retained in evidence. This is guided navigation, not a sandbox-level file allowlist.

If the installed Codex CLI's configured model is unavailable, use `npm run gate:review -- phase-0 --model <accessible-model>` to override the model for this invocation only (medium reasoning). Inspect the saved agent-log before retrying; a CLI/account/model failure is not a failed code criterion. The gate must remain BLOCKED until a real structured reviewer report is recorded. Do not silently fall back to a different model or change global settings.

Reviewer executable selection is explicit in `reviewer-runtime.json`: on macOS prefer the verified Homebrew CLI when present; otherwise use PATH. An optional absolute `MORE_ARROWS_CODEX_BIN` environment override selects another installed CLI without changing global settings. The adapter uses `--ignore-user-config` to avoid loading unrelated user-configured MCP servers and model defaults (authentication remains the existing CLI account). The selected runtime is included in the saved context packet. Normal command: `npm run gate:review -- phase-0`. Inspect gate JSON and receipts; exit 1 means a criterion failed, not necessarily CLI failure.
