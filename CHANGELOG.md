# Changelog

All notable changes to Turbo Pilot are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - Unreleased

First preview release.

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
