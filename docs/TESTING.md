# Manual test checklist

Run through this before each release. About 30 minutes. Use a real Turborepo (ideally one with pnpm and one with npm/yarn/bun) plus `fixtures/sample-monorepo`. For the migration, use a **copy** of `fixtures/legacy-monorepo` committed to git.

Tick each box; note anything that looks wrong, slow or confusing in a GitHub issue.

## Activation
- [ ] The Turbo Pilot icon appears in the activity bar and the views load without errors (`Turbo: Show Output Log`).
- [ ] A folder without `turbo.json` shows the "No Turborepo workspace detected" message.

## Task runner (highest priority)
- [ ] Packages view lists all packages and their tasks; toggle list / folder tree.
- [ ] Click a task: jumps to the script in `package.json`.
- [ ] Inline ▶ on a task runs it in a terminal; it appears in Running & Recent Tasks and the status bar.
- [ ] Stop a persistent task (e.g. `dev`) from the Running view; rerun a finished one.
- [ ] `Turbo: Run Task…` → all packages / selected packages / affected.
- [ ] Run with Options: pick tasks and a filter, toggle a few flags, check the command preview, **Dry run** shows the task table, **Run** works.
- [ ] CodeLens above scripts in `package.json` and tasks in `turbo.json` works.
- [ ] A script that is not in `turbo.json` runs via the package manager.

## Migrate (highest priority — modifies files)
- [ ] On a committed copy of the legacy fixture: `Turbo: Migrate / Upgrade Turborepo (UI)…`.
- [ ] Overview shows correct current version, target versions load, dirty git tree is warned about.
- [ ] Codemods list makes sense for 1.x → 2.x; per-codemod dry run opens diff editors with correct changes.
- [ ] Apply all → output streams, turbo is updated, verification passes, summary lists changed files.
- [ ] `git diff` matches what the previews showed; `turbo run build` works afterwards.
- [ ] Close and reopen the panel mid-flow: it resumes.
- [ ] `Turbo: Run Single Codemod…` preview and apply.

## Generate
- [ ] `Generate New Package / App` creates an empty package and a copy of an existing one.
- [ ] A custom generator from `turbo/generators/config.ts` renders as a form and generates files.
- [ ] Right-click a folder in Explorer → Generate pre-fills the destination.

## Graphs and details
- [ ] Package graph renders; focus, trace path, affected, group by folder, export PNG.
- [ ] Task graph for `build` shows cache HIT/MISS after a build.
- [ ] Package details: tasks, definitions, Load cache info, dependency links.

## Cache, summaries and commands
- [ ] Run a task with `--summarize`; the summary appears in Cache & Run Summaries and opens with a timeline.
- [ ] Local cache size is shown; clearing asks for confirmation.
- [ ] Common Commands: prune, info, daemon status.

## Editor features
- [ ] In `turbo.json`: completion in `dependsOn`, hover on a task, go to definition to a script, a warning on an unknown task.

## Cursor specifics
- [ ] `Turbo: Configure MCP Server for Cursor / AI Agents`, enable it in Cursor settings, ask the agent "which packages depend on @repo/ui?".
- [ ] Light and dark themes both look right.
