# Turbo Pilot

**A visual UI for [Turborepo](https://turborepo.com) monorepos in VS Code and Cursor.** Run tasks from a form instead of memorizing flags, upgrade Turborepo with codemods you can preview as diffs, generate packages and code, and explore your package and task graphs. If you have used NX Console, this is the same idea for Turborepo.

> **Preview.** Turbo Pilot is an independent community project. It is not affiliated with, endorsed by or supported by Vercel or the Turborepo team. "Turborepo" and "Turbo" are trademarks of Vercel, Inc.

## Features

### Task runner
- **Packages view**: every workspace package and its tasks (`package.json` scripts plus `turbo.json` definitions), as a flat list or a folder tree. Run a task inline, run it in all packages, or run it including dependents.
- **Run Task with Options**: a form for every `turbo run` flag (filters, affected, cache modes, concurrency, output and logging, pass-through args) with a live command preview. A dry run shows which tasks would execute and whether they are cache hits, without running anything.
- **Running & Recent Tasks** view with rerun and stop, plus a status bar indicator.
- **CodeLens** above scripts in `package.json` and tasks in `turbo.json`.
- A `turbo` task type for `tasks.json`.

### Migrate / upgrade
A step-by-step wizard built on `@turbo/codemod`:
1. Pick a target version (latest, canary or a specific one) and see what you have installed today.
2. See exactly which codemods apply between your version and the target.
3. Preview every change in VS Code's diff editor before anything is written.
4. Apply codemods one at a time with live output, then update `turbo` with your package manager.
5. Review a summary of changed files.

Turbo Pilot also tells you when a newer Turborepo version is available and warns when it detects a 1.x configuration.

### Generate
- **New package / app** (`turbo gen workspace`): empty or copied from an existing package or a GitHub example, with destination and dependencies.
- **Custom generators** from `turbo/generators/config.ts` (root and per package) rendered as forms, with live command preview.
- Scaffold a generator config if you don't have one.

### Graphs and package details
- **Package graph**: focus a package, trace paths between two packages, highlight affected packages, group by folder, export PNG.
- **Task graph** from `turbo run --dry=json`, colored by cache status, with hash, inputs, outputs and env for each task.
- **Package details**: tasks with their effective `turbo.json` definitions, cache info, dependencies, dependents and external dependencies.

### Cache and run summaries
- Remote cache login and link status, local cache size and clearing, daemon status and controls.
- Run summaries from `turbo run --summarize`, with a timeline, cache hit rate, time saved, and comparison between two runs.

### `turbo.json` editing
Completion, hover, go-to-definition (between `turbo.json` and `package.json` scripts) and diagnostics such as unknown tasks or packages in `dependsOn`, plus a quick fix for the legacy `pipeline` key. This works alongside Vercel's official Turborepo extension; set `turboPilot.enableLanguageFeatures` to `false` if you prefer to use only that one for `turbo.json`.

### AI agents (MCP)
An MCP server that lets Copilot (VS Code) or Cursor's agent inspect your monorepo: packages, task definitions, task graphs, affected packages and Turborepo docs. In VS Code it is registered automatically. In Cursor, run **Turbo: Configure MCP Server for Cursor / AI Agents**.

Tools: `turbo_workspace`, `turbo_packages`, `turbo_package_details`, `turbo_task_graph`, `turbo_affected_packages`, `turbo_query`, `turbo_docs`, `turbo_run_task`.

## Getting started

1. Open a folder that contains a Turborepo (a root `turbo.json`).
2. Click the **Turbo Pilot** icon in the activity bar.
3. Use the Packages view, right-click packages and tasks, or run `Turbo: …` commands from the command palette.

Turbo Pilot uses your repository's own `turbo` (`node_modules/.bin/turbo`), then `turbo` on your `PATH`, then your package manager (`npx`, `pnpm dlx`, `yarn dlx`, `bunx`). Set `turboPilot.turboPath` to override.

### Requirements
- Turborepo 2.x for all features. A 1.x repository is detected, and the Migrate UI can upgrade it.
- Node.js and your package manager on `PATH`.
- Network access the first time you use the Migrate UI (it downloads `@turbo/codemod`).

## Settings

| Setting | Description |
| --- | --- |
| `turboPilot.turboPath` | Path to the turbo executable (auto-detected when empty). |
| `turboPilot.uiMode` | `--ui` used when running tasks in the terminal (`stream` or `tui`). |
| `turboPilot.packagesViewMode` | `list` or `tree` (group packages by folder). |
| `turboPilot.showRootTasks` | Show the workspace root (`//`) in the Packages view. |
| `turboPilot.enableCodeLens` | Run CodeLens in `package.json` and `turbo.json`. |
| `turboPilot.enableLanguageFeatures` | Completion, hover, links and diagnostics in `turbo.json`. |
| `turboPilot.extraRunArgs` | Extra arguments appended to every `turbo run`. |
| `turboPilot.affectedBase` | Base git ref for "affected" (default: turbo's own default). |
| `turboPilot.recentTasksLimit` | How many recent runs to remember. |
| `turboPilot.checkForUpdates` | Notify when a newer Turborepo version is available. |
| `turboPilot.autoRefresh` | Reload when `turbo.json` / `package.json` files change. |

## Privacy

Turbo Pilot collects no telemetry. It only talks to the network when you use features that need it: checking npm for Turborepo versions, downloading `@turbo/codemod`, and the commands you run yourself (for example `turbo login`). Remote cache tokens are never shown, logged or sent anywhere; Turbo Pilot only checks whether one exists.

## Feedback

Bug reports and ideas: [GitHub issues](https://github.com/siiron/turbo-console/issues).

## Development

```bash
npm install
npm run build        # bundle the extension, MCP server and webviews into dist/
npm test             # unit tests (vitest)
npm run test:e2e     # launches VS Code with fixtures/sample-monorepo and runs integration tests
npm run package      # build a .vsix
```

Press <kbd>F5</kbd> ("Run Extension (sample monorepo)") to debug.

## License

[MIT](LICENSE)
