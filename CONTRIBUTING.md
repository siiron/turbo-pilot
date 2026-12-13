# Contributing to Turbo Pilot

Contributions, bug reports, and ideas are welcome.

## Getting Started

Requirements: Node.js 22+ and npm.

```bash
npm ci
npm ci --prefix fixtures/sample-monorepo
npm ci --prefix fixtures/legacy-monorepo
npm run build
```

Press **F5** in VS Code or Cursor using the **Run Extension (sample monorepo)** launch configuration to open an Extension Development Host with `fixtures/sample-monorepo`.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run build` | Bundle extension, MCP server, and webviews into `dist/` |
| `npm run watch` | Rebuild on change |
| `npm run typecheck` | TypeScript check (`tsc --noEmit`) |
| `npm test` | Run Vitest unit tests |
| `npm run test:e2e` | Run VS Code integration tests against `fixtures/sample-monorepo` |
| `npm run package` | Build a local `.vsix` |

## Project Layout

- `src/core/` — Workspace loading, process/CLI helpers, shared state and webview plumbing. Pure helpers avoid importing `vscode` so they can be unit-tested directly with Vitest.
- `src/features/` — Extension features (`taskRunner`, `migrate`, `generate`, `graph`, `details`, `cache`, `language`, `commands`, `ai`).
- `src/webviews/` — Frontend code and CSS for webview panels.
- `src/mcp/` — Standalone stdio MCP server (`dist/mcp.js`).
- `test/unit/` and `test/e2e/` — Unit and VS Code integration tests.
- `fixtures/` — Sample Turborepo 2.x and legacy 1.x workspaces used by tests and debugging.

## Pull Request Guidelines

1. For larger changes, open an issue first so we can align on scope and UX.
2. Keep pull requests focused on a single bug fix or feature.
3. Add or update unit tests in `test/unit/` for logic changes, and check `docs/TESTING.md` for UI flows.
4. Use [Conventional Commits](https://www.conventionalcommits.org/) style for PR titles (for example `feat: ...`, `fix: ...`, `docs: ...`, `chore: ...`).
5. Ensure `npm run typecheck`, `npm test`, and `npm run build` pass on both Linux/macOS and Windows paths/line endings where relevant.
6. Do not commit generated artifacts from `fixtures/` (such as `.turbo/`, `out/`, `.cursor/`, or generated test components).

## Security

Please report security issues privately as described in [SECURITY.md](SECURITY.md).
