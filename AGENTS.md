# AGENTS.md

Guidance for AI coding agents working in `siiron/turbo-pilot`.

## Project Overview

Turbo Pilot is a VS Code and Cursor extension providing a visual UI and MCP server for Turborepo monorepos (`publisher: siiron`, `name: turbo-pilot`).

## Architecture

- `src/extension.ts` — Extension entrypoint; wires all feature modules via `feature.register(tc)`.
- `src/core/` — Shared services and pure Node helpers (`context.ts`, `workspaceLoader.ts`, `process.ts`, `turboCli.ts`, `taskRunService.ts`, `webviewPanel.ts`, `types.ts`, `args.ts`).
- `src/features/` — Self-contained feature folders (`taskRunner`, `migrate`, `generate`, `graph`, `details`, `cache`, `language`, `commands`, `ai`). Each exposes `register(tc: TurboPilot)`.
- `src/webviews/` — Browser bundles built by `esbuild.mjs` (`src/webviews/<name>/main.ts` → `dist/webviews/<name>.js` + `.css`) plus shared helpers in `src/webviews/shared/`.
- `src/mcp/` — Standalone stdio MCP server (`src/mcp/server.ts` → `dist/mcp.js`) and tool definitions (`src/mcp/tools.ts`).
- `fixtures/sample-monorepo/` — Turborepo 2.x fixture used for E2E tests and F5 debugging.
- `fixtures/legacy-monorepo/` — Turborepo 1.13.4 fixture intentionally pinned to 1.x for migration tests. Never upgrade this fixture in place.
- `test/unit/` — Vitest unit tests.
- `test/e2e/` — VS Code integration tests (`@vscode/test-electron`).

## Key Engineering Rules

1. **Keep pure logic free of `vscode` imports.**
   Put parsing, arg building, graph algorithms, diagnostics, and data transformation in pure Node modules (e.g. `workspaceLoader.ts`, `process.ts`, `runArgs.ts`, `genArgs.ts`, `algorithms.ts`, `summary.ts`, `turboJsonAnalysis.ts`, `codemodCatalog.ts`) so Vitest can test them directly without launching VS Code.
2. **Design for both Windows and Linux/macOS.**
   - Normalize paths carefully (`toPosix` where forward slashes are expected) and handle `\r\n` as well as `\n`.
   - Spawned child processes must clean up the full process tree and remove abort listeners when done.
   - `extractJson()` must tolerate leading CLI banners and warnings (such as `[DEPRECATED]` lines) before JSON output.
3. **Never expose secrets.**
   Remote cache tokens must never be displayed, logged, or sent over network or webview messages.
4. **Respect memory and webview lifecycle.**
   Avoid running background work or keeping heavy renderers active while webviews are hidden; bound buffered process output and cache sizes.
5. **Keep fixture directories clean.**
   Do not commit generated artifacts inside `fixtures/` (such as `.cursor/`, `out/`, `.turbo/`, or generated sample components).

## Verification Commands

Always use `npm` (`package-lock.json` is the lockfile):

```bash
npm run typecheck        # tsc --noEmit -p .
npm run lint             # biome lint .
npm run check:dead-code  # fallow dead-code --format compact
npm run audit:pr         # fallow audit --base origin/main (new complexity, dupes & dead code in changed files)
npm test                 # vitest run
npm run build            # node esbuild.mjs
```

Run `npm run test:e2e` when changing activation, commands, tree views, or VS Code API integration. Keep PRs focused (do not mix large refactors with feature/bug changes) and make sure `npm run audit:pr` passes so changed files do not introduce new complexity, duplication, or dead code.

## Git & Pull Request Conventions

- Work on a short-lived branch and open a PR against `main` (`main` is protected by CI checks `ubuntu-latest` and `windows-latest`).
- Use Conventional Commits for PR titles (`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`).
- Update `CHANGELOG.md` under `## [Unreleased]` (or the target version) for user-facing changes.
- Releases are published automatically to Open VSX and VS Code Marketplace via OIDC when a `v*` tag matching `package.json` is pushed. Never create or push a release tag without explicit maintainer approval.
