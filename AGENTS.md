# Repository Guidelines

## Start with the Relevant Guidance

Before changing code, read `.agents/skills/karpathy-guidelines/SKILL.md`. For MCP implementation or protocol changes, also read `.agents/skills/mcp-server-patterns/SKILL.md`. When running or reviewing tests, follow `.agents/skills/verification-loop/SKILL.md`. For documentation-only changes, use judgment and skip coding-only workflows. Check for any additional instructions in the affected directory. Use `README.md` for product behavior, `features.md` for current & new features, `problems.md` for unresolved decisions, and `HISTORY.md` for durable rationale; keep those details in their source documents.

## Make Focused Changes

Implement one reviewable slice at a time. Keep changes within the requested scope; avoid unrelated cleanup and dependencies. Follow the security and test requirements in the applicable skills and project documentation.

Update the relevant user or engineering documentation when behavior, setup, or a documented interface changes. Record a decision in `HISTORY.md` only when it has lasting consequences and involved meaningful alternatives. Keep feature checklists tied to implemented behavior and evidence.

- **Verify Before Reporting**: Use the repository's configured scripts and checks. Run focused checks for the changed area, then the full relevant suite before calling work complete. If a skill expects a runner, coverage threshold, or check that the repository does not provide, report the gap instead of claiming it passed. Review the final diff for accidental changes and sensitive data.

- **Use Small Conventional Commits**: (for example, `feat: add bounded file search`). Do not bypass repository hooks or force-push. A pull request should explain the change and its impact, link related work where applicable, and report checks run, skipped, or blocked. Do not push, merge, or publish without explicit authorization.

## Implementation Order and Architecture

Establish and document project intent before product code. Scaffold only what the selected stack needs, then make the smallest useful runnable slice and verify it before adding hooks or CI. Continue in reviewable vertical slices, keeping feature status, risks, and durable decisions current. Treat the README as the product and architecture reference. The service configuration is JSON as documented there; preserve the distinction between configuration and SQLite-backed credentials/log metadata, and update the README when their format or responsibilities change.

Keep the read-only, selected-root boundary and authentication checks intact across tools. Keep credentials and runtime state outside the served project. For Git delivery, never add a remote or push; only the user may do so. Provide those commands only after the work is green. Before any merge, confirm the intended branch and worktree, run full checks, and get explicit authorization. Report remote state accurately.

## CLI contract (current)

README is the current authoritative contract for implemented behavior; PROMPT.md is the target spec. When they conflict, ask and record the decision, then update docs consistently. Current implemented commands: `init`, `doctor`, `status` (setup and runtime), `server start|stop`, `serve`, `tip`, `completion`, `uninstall`. Planned: `client list|register|connect`, `revoke`, `log`. `server start` also manages Tailscale Funnel; `status` reports server and tunnel state. Default CLI output is human-readable; `--json` emits the stable envelope. `init` does not auto-run `doctor`. Never accept secrets via CLI args; use env/stdin only where secrets are needed.
