# Changelog

All notable changes to Turbo Pilot are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.2] - 2026-12-14

Maintenance release focused on internal complexity reduction.

### Changed
- Further complexity cleanup across cache, generate, taskRunner, migrate, language, help tree, prune, and shared webview DOM helpers — no intentional user-facing behavior changes.

## [0.1.1] - 2026-12-14

Maintenance and stability release.

### Fixed
- Run Summary: render the task table synchronously so clicking a task in the timeline or diff table reliably scrolls to and highlights the target row.

### Changed
- Updated runtime dependencies (`cytoscape` 3.35.1, `cytoscape-dagre` 4.1.0, `semver` 7.8.6).
- Internal architecture cleanup across extension features and all webviews (`graph`, `generate`, `migrate`, `runOptions`, `runSummary`, `details`) with expanded unit test coverage, zero circular dependencies, zero dead exports, and zero code duplication.

## [0.1.0] - 2026-12-13

First preview release.

### Performance
- No longer activates in every window (`onStartupFinished` removed); package.json churn in non-Turborepo folders is ignored.
- Workspace reloads never overlap and only notify views when the model actually changed.
- Child processes are killed as a whole tree (incl. on deactivate and MCP server shutdown), drop abort listeners when done, and long-running streamed commands keep only a bounded output tail.
- Package details and run summary panels no longer keep a renderer alive while hidden; the hidden graph panel defers updates (and task-graph dry runs) until shown.
- Cache view: bounded-concurrency, cancellable local cache walk; refreshes only when shown after a change; parsed run summaries are an LRU (30); task logs are read from the tail (4 MB); closed read-only docs release their content.
- Turbo binary lookup on PATH is memoized; the task provider resolves it once per listing.
- Smaller fixes: debounced generator rediscovery, capped `turbo gen` file tracking, single in-flight dry run in Run Options, runs view ticker only while visible, faster offset→position in turbo.json diagnostics, batched graph hover styling.

### Added
- Packages view with tasks from `package.json` and `turbo.json`, list and folder-tree modes.
- Run Task with Options form covering all `turbo run` flags, with live command preview and dry-run table.
- Running & Recent Tasks view, status bar indicator, `turbo` task provider and CodeLens.
- Migrate / upgrade wizard built on `@turbo/codemod`, with diff previews, step-by-step apply and turbo version update.
- Update notification for newer Turborepo versions and detection of 1.x configuration.
- Generate UI for `turbo gen workspace` and custom Plop generators.
- Package graph and task graph views.
- Package details view.
- Cache & Run Summaries view with remote cache status, local cache, daemon controls and run summary timeline.
- Common Commands and Help views; prune, info, daemon, devtools and custom command helpers.
- `turbo.json` completion, hover, go-to-definition and diagnostics.
- MCP server for AI agents (VS Code and Cursor).
