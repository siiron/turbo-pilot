// Turbo MCP tools (pure Node, no vscode). Shared by the stdio MCP server.
import path from 'node:path';
import { TurboCli } from '../core/turboCli';
import { getPackageTasks, loadWorkspace } from '../core/workspaceLoader';
import { TurboWorkspace } from '../core/types';

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: any): Promise<unknown>;
}

const MAX_OUTPUT = 20_000;

function truncate(s: string): string {
  return s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + `\n… (${s.length - MAX_OUTPUT} more characters truncated)` : s;
}

export function createTools(root: string, cli: TurboCli): McpTool[] {
  let cached: { ws: TurboWorkspace; at: number } | undefined;
  const ws = async () => {
    if (!cached || Date.now() - cached.at > 5_000) cached = { ws: await loadWorkspace(root), at: Date.now() };
    return cached.ws;
  };

  return [
    {
      name: 'turbo_workspace',
      description:
        'Overview of the Turborepo monorepo: root, package manager, turbo version, turbo.json task definitions and global settings, and package list. Call this first to understand the repository.',
      inputSchema: { type: 'object', properties: {} },
      async run() {
        const w = await ws();
        return {
          root: w.root,
          packageManager: w.packageManager,
          turboVersion: await cli.version(w.root, w.packageManager).catch(() => undefined),
          turboJson: w.turboJson,
          packages: w.packages.map((p) => ({ name: p.name, path: p.relativePath || '.', scripts: Object.keys(p.scripts) })),
        };
      },
    },
    {
      name: 'turbo_packages',
      description: 'List all workspace packages with their path, internal dependencies, dependents and scripts.',
      inputSchema: {
        type: 'object',
        properties: { filter: { type: 'string', description: 'Optional substring to filter package names.' } },
      },
      async run({ filter }: { filter?: string }) {
        const w = await ws();
        return w.packages
          .filter((p) => !filter || p.name.includes(filter))
          .map((p) => ({
            name: p.name,
            path: p.relativePath || '.',
            version: p.version,
            dependencies: p.dependencies,
            dependents: p.dependents,
            scripts: p.scripts,
          }));
      },
    },
    {
      name: 'turbo_package_details',
      description:
        'Details for one package: tasks with their scripts and effective turbo.json definitions (dependsOn, inputs, outputs, cache, env), internal/external dependencies and dependents.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Package name (use "//" for the workspace root).' } },
        required: ['name'],
      },
      async run({ name }: { name: string }) {
        const w = await ws();
        const pkg = w.packages.find((p) => p.name === name);
        if (!pkg) throw new Error(`Unknown package "${name}". Known: ${w.packages.map((p) => p.name).join(', ')}`);
        return {
          name: pkg.name,
          path: pkg.relativePath || '.',
          absolutePath: pkg.absPath,
          version: pkg.version,
          packageTurboJson: pkg.turboJsonPath ? path.relative(w.root, pkg.turboJsonPath) : undefined,
          tasks: getPackageTasks(w, pkg).map((t) => ({
            task: t.taskId,
            script: t.command,
            turboJsonKey: t.definitionKey,
            definition: t.definition,
          })),
          dependencies: pkg.dependencies,
          dependents: pkg.dependents,
          externalDependencies: pkg.allDependencies,
        };
      },
    },
    {
      name: 'turbo_task_graph',
      description:
        'Compute the task graph for `turbo run <tasks>` without executing (dry run): every task that would run, its dependencies, command, hash, cache status (HIT/MISS), inputs and outputs.',
      inputSchema: {
        type: 'object',
        properties: {
          tasks: { type: 'array', items: { type: 'string' }, description: 'Task names, e.g. ["build"] or ["web#build"].' },
          filter: { type: 'string', description: 'Optional --filter value, e.g. "web" or "...@repo/ui".' },
          includeInputs: { type: 'boolean', description: 'Include the hashed input file list per task (verbose).' },
        },
        required: ['tasks'],
      },
      async run({ tasks, filter, includeInputs }: { tasks: string[]; filter?: string; includeInputs?: boolean }) {
        const w = await ws();
        const dry = await cli.dryRun(w.root, w.packageManager, tasks, filter ? [`--filter=${filter}`] : []);
        return dry.tasks.map((t) => ({
          taskId: t.taskId,
          command: t.command,
          directory: t.directory,
          dependencies: t.dependencies,
          dependents: t.dependents,
          cache: t.cache.status,
          hash: t.hash,
          outputs: t.outputs,
          inputs: includeInputs ? Object.keys(t.inputs) : Object.keys(t.inputs).length,
          definition: t.resolvedTaskDefinition,
        }));
      },
    },
    {
      name: 'turbo_affected_packages',
      description: 'Packages affected by changes between two git refs (defaults: base = main/merge-base, head = working tree).',
      inputSchema: {
        type: 'object',
        properties: { base: { type: 'string' }, head: { type: 'string' } },
      },
      async run({ base, head }: { base?: string; head?: string }) {
        const w = await ws();
        const params = [base ? `base: ${JSON.stringify(base)}` : '', head ? `head: ${JSON.stringify(head)}` : ''].filter(Boolean).join(', ');
        const q = `{ affectedPackages${params ? `(${params})` : ''} { items { name path } } }`;
        const data = await cli.query<{ affectedPackages: { items: { name: string; path: string }[] } }>(w.root, w.packageManager, q);
        return data.affectedPackages.items;
      },
    },
    {
      name: 'turbo_query',
      description:
        'Run an arbitrary read-only GraphQL query against `turbo query` (packages, packageGraph, affectedTasks, file dependencies, boundaries, etc.).',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', description: 'GraphQL query, e.g. "{ packages { items { name } } }"' } },
        required: ['query'],
      },
      async run({ query }: { query: string }) {
        if (/^\s*mutation\b/i.test(query)) throw new Error('Mutations are not allowed.');
        const w = await ws();
        return cli.query(w.root, w.packageManager, query);
      },
    },
    {
      name: 'turbo_docs',
      description: 'Search the Turborepo documentation (for the installed turbo version) and return matching pages.',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
      async run({ query }: { query: string }) {
        const w = await ws();
        const res = await cli.exec(w.root, w.packageManager, ['docs', query], { timeoutMs: 60_000 });
        return truncate((res.stdout || res.stderr).trim());
      },
    },
    {
      name: 'turbo_run_task',
      description:
        'Run `turbo run <tasks>` (optionally filtered) and return the exit code and output. Use for builds, lint, tests, typecheck. Do NOT use for persistent/dev tasks (they never exit).',
      inputSchema: {
        type: 'object',
        properties: {
          tasks: { type: 'array', items: { type: 'string' } },
          filter: { type: 'string' },
          extraArgs: { type: 'array', items: { type: 'string' }, description: 'Extra turbo run flags, e.g. ["--force"].' },
        },
        required: ['tasks'],
      },
      async run({ tasks, filter, extraArgs }: { tasks: string[]; filter?: string; extraArgs?: string[] }) {
        const w = await ws();
        const args = ['run', ...tasks, '--ui=stream', '--output-logs=errors-only', ...(filter ? [`--filter=${filter}`] : []), ...(extraArgs ?? [])];
        const res = await cli.exec(w.root, w.packageManager, args, { timeoutMs: 15 * 60_000, maxBuffer: MAX_OUTPUT * 4 });
        return { exitCode: res.code, output: truncate((res.stdout + '\n' + res.stderr).trim()) };
      },
    },
  ];
}
