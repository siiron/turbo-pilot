# Turbo Console

**NX Console, but for [Turborepo](https://turborepo.com).** A VS Code / Cursor extension that gives you a visual UI for your Turborepo monorepo: run tasks, upgrade with codemods, generate code, explore package and task graphs, inspect caches and run summaries — without memorizing CLI flags.

## Features

| NX Console feature | Turbo Console equivalent |
| --- | --- |
| Projects view (projects → targets) | **Packages view** – packages → tasks (scripts + `turbo.json` definitions), list or folder-tree mode, inline Run / Run with options |
| Run target UI form | **Run Task with Options** – form for every `turbo run` flag (filters, affected, cache, concurrency, output, …), live command preview, inline dry-run table |
| Task execution / recent tasks | **Running & Recent Tasks** view, rerun / stop, status bar indicator, `turbo` task provider for `tasks.json` |
| `nx migrate` UI | **Migrate / Upgrade UI** – pick target version, see applicable `@turbo/codemod` transforms, dry-run with real diff editors, apply step by step, update `turbo`, summary |
| Generate UI | **Generate UI** – `turbo gen workspace` and custom Plop generators from `turbo/generators/config.ts` rendered as forms |
| Project graph / task graph | **Graph** – package graph (focus, trace path, affected, group by folder, export PNG) and task graph from `turbo run --dry=json` with cache status |
| Project Details view | **Package Details** – tasks with effective `turbo.json` definitions, cache hashes, dependencies/dependents, external deps |
| Nx Cloud view | **Cache & Run Summaries** – remote cache login/link status, local cache size & clearing, daemon status, `--summarize` run summaries with a Gantt timeline |
| Common Nx Commands | **Common Commands** view – prune, info, daemon, devtools, custom command, … |
| Code lenses / JSON intellisense | CodeLens in `package.json` / `turbo.json`, completion, hover, go-to-definition and diagnostics for `turbo.json` |
| Nx MCP / AI integration | **Turbo MCP server** – automatically available to Copilot in VS Code; `Turbo: Configure MCP Server for Cursor / AI Agents` adds it to Cursor |

## Getting started

1. Open a folder containing a Turborepo (a root `turbo.json`).
2. Click the **Turbo Console** icon in the activity bar.
3. Use the Packages view, the command palette (`Turbo: …`) or right-click packages/tasks.

The extension uses the repository's own `turbo` binary (`node_modules/.bin/turbo`), falling back to `turbo` on `PATH` and then the package manager's exec (`npx`, `pnpm dlx`, `yarn dlx`, `bunx`). Override with `turboConsole.turboPath`.

## Settings

| Setting | Description |
| --- | --- |
| `turboConsole.turboPath` | Path to the turbo executable (auto-detected when empty). |
| `turboConsole.uiMode` | `--ui` used when running tasks (`stream` or `tui`). |
| `turboConsole.packagesViewMode` | `list` or `tree` (group packages by folder). |
| `turboConsole.showRootTasks` | Show the workspace root (`//`) in the Packages view. |
| `turboConsole.enableCodeLens` | Run CodeLens in `package.json` and `turbo.json`. |
| `turboConsole.enableLanguageFeatures` | Completion, hover, links and diagnostics in `turbo.json`. |
| `turboConsole.extraRunArgs` | Extra args appended to every `turbo run`. |
| `turboConsole.affectedBase` | Base git ref for affected computations. |

## MCP tools

`turbo_workspace`, `turbo_packages`, `turbo_package_details`, `turbo_task_graph`, `turbo_affected_packages`, `turbo_query`, `turbo_docs`, `turbo_run_task`.

## Development

```bash
npm install
npm run build        # bundle extension, MCP server and webviews into dist/
npm test             # unit tests (vitest)
npm run test:e2e     # launches VS Code with fixtures/sample-monorepo and runs integration tests
npm run package      # build a .vsix
```

Press <kbd>F5</kbd> ("Run Extension (sample monorepo)") to debug. Install the `.vsix` in Cursor via *Extensions → … → Install from VSIX*.
