# AGENTS.md — DanCoder Engineering Contract

This repository uses automated **4-layer engineering guardrails** (Local `pre-commit` → `pre-push` → GitHub Actions CI → this contract). Every human contributor and AI coding agent **must** follow these rules.

---

## 1. Architecture & Layering Rules (Enforced by `npm run check:arch`)

All rules live in `scripts/arch.config.json` and are enforced automatically on commit and CI:

- **Strict Unidirectional Layer DAG (Backend `src/`)**:
  - `src/contracts/` → pure shared types/schemas only (no imports from other `src/*` layers)
  - `src/core/` → core runtime loop, LLM providers, context/session stores (cannot import `desktop`, `ui`, `input`)
  - `src/tools/`, `src/workflow/`, `src/extensions/` → domain capabilities & registries (cannot import `desktop`, `ui`, `input`)
  - `src/input/` → controller & slash command orchestration (cannot import `desktop`, `ui`)
  - `src/desktop/`, `src/ui/`, `electron/` → outermost adapters (HTTP routes, PTY, Electron main/preload, Ink CLI)
- **Feature-Sliced Frontend (`web/src/`)**:
  - Organize domain modules under `web/src/features/<domain>/` (`workflow`, `pet`, `connectors`, `chat`, ...) with a barrel `index.ts`.
  - Keep view components thin; avoid piling `fetch()` calls and 10+ `useState` hooks into a single monolith component.
  - **Zero native `<select>`** in `web/src/**/*.tsx` — always use the unified `<Dropdown>` component.
- **File Size Ratchet**:
  - **New files**: hard ceiling `<= 600` lines (recommended `<= 400` lines).
  - **Legacy files** (`scripts/arch-baseline.json`): **never grow** past their recorded ceiling; split first, then run `node scripts/check-arch.mjs --update-baseline` to ratchet the ceiling downward.
- **Open-Closed Registries**:
  - Workflow node types → register via `NodeExecutorRegistry` (`src/workflow/executors/`).
  - Bridge HTTP routes → add/extend a focused `handleXxxRoutes(ctx): Promise<boolean>` module under `src/desktop/routes/`.
  - Slash commands → add modular handlers under `src/input/commands/`.

---

## 2. Mandatory Verification & Commit Gates

Git hooks are configured via `.githooks/` (`npm run prepare` sets `git config core.hooksPath .githooks`):

1. **Before every commit** (enforced automatically by `.githooks/pre-commit`):
   - `node scripts/check-arch.mjs --staged` (file size ratchet, layer DAG, UX rules, staged-file hygiene)
   - `npm run typecheck` (`tsc --noEmit` for both backend & `web/`)
2. **Before every push** (enforced automatically by `.githooks/pre-push` & `.github/workflows/ci.yml`):
   - `npm run check:arch`
   - `npm run build`
   - `npx vitest run`
3. **Never bypass hooks** (`--no-verify`) unless explicitly instructed by the repository owner.
4. **Never stage**: `.env*`, private keys (`*.pem`/`*.key`), `.dancoder/`, `dist/`, `release/`, or compiled `web/src/**/*.js`.

---

## 3. Reusing This Engineering Kit in Other Projects

To apply the exact same engineering standard to a new repository, copy these 5 files:
1. `scripts/check-arch.mjs` + `scripts/arch.config.json` (edit `scanRoots` and `layerRules` for the new repo)
2. `.githooks/pre-commit` + `.githooks/pre-push`
3. `.github/workflows/ci.yml`
4. `AGENTS.md`
5. Add `"prepare"`, `"typecheck"`, `"check:arch"`, `"check:staged"`, `"check"` scripts in `package.json`.
