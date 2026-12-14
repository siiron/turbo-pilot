// Pure presentation and CodeLens command helpers for taskRunner views (no vscode imports).
import { toCommandLine } from '../../core/process';
import type { RunRecord } from '../../core/taskRunService';
import { type PackageManager, type PackageTask, ROOT_PACKAGE, type TurboPackage, type TurboWorkspace } from '../../core/types';
import { formatDuration, formatRelativeTime } from './format';
import { packageTaskInvocation } from './runArgs';

export interface LensCommandSpec {
  title: string;
  tooltip?: string;
  command: string;
  arguments: string[];
}

export interface TaskTooltipParts {
  header: string;
  command?: string;
  body: string;
}

function escapeMd(s: string): string {
  return s.replace(/[\\`*_{}[\]<>|]/g, (c) => `\\${c}`);
}

function fmtList(v: string[] | undefined): string {
  if (!v?.length) return '_none_';
  return v.map((x) => `\`${escapeMd(x)}\``).join(', ');
}

export function formatPackageTooltipMarkdown(pkg: TurboPackage, tasks: PackageTask[]): string {
  const parts: string[] = [];
  const title = pkg.isRoot ? 'Workspace root (//)' : pkg.name;
  const version = pkg.version ? ` \`${pkg.version}\`` : '';
  parts.push(`$(${pkg.isRoot ? 'root-folder' : 'package'}) **${escapeMd(title)}**${version}`);

  const turboSuffix = pkg.turboJsonPath ? '  ·  $(json) package turbo.json' : '';
  parts.push(`$(folder) \`${pkg.relativePath || '.'}\`${turboSuffix}`);

  const turboCount = tasks.filter((t) => t.inTurboJson).length;
  parts.push(`$(checklist) ${tasks.length} task${tasks.length === 1 ? '' : 's'} (${turboCount} in turbo.json)`);

  if (!pkg.isRoot) {
    parts.push(`**Depends on:** ${fmtList(pkg.dependencies)}`);
    parts.push(`**Dependents:** ${fmtList(pkg.dependents)}`);
  }
  return parts.join('\n\n');
}

function formatTaskDefinitionTable(task: PackageTask): string {
  const def = task.definition;
  if (!def) return '';
  const rows: string[] = [
    '| | |',
    '|:--|:--|',
    `| **turbo.json key** | \`${escapeMd(task.definitionKey ?? task.taskName)}\` |`,
  ];
  if (def.description) rows.push(`| **Description** | ${escapeMd(String(def.description))} |`);
  rows.push(`| **dependsOn** | ${fmtList(def.dependsOn)} |`);
  rows.push(`| **outputs** | ${fmtList(def.outputs)} |`);
  if (def.inputs) rows.push(`| **inputs** | ${fmtList(def.inputs)} |`);
  if (def.env?.length) rows.push(`| **env** | ${fmtList(def.env)} |`);
  rows.push(`| **cache** | ${def.cache === false ? '$(circle-slash) disabled' : '$(check) enabled'} |`);
  if (def.persistent) rows.push('| **persistent** | $(check) long-running |');
  if (def.interactive) rows.push('| **interactive** | $(check) |');
  if (def.with?.length) rows.push(`| **with** | ${fmtList(def.with)} |`);
  return `${rows.join('\n')}\n\n`;
}

export function formatTaskTooltipParts(pkg: TurboPackage, task: PackageTask, pm?: PackageManager): TaskTooltipParts {
  const header = `$(${task.inTurboJson ? 'tools' : 'terminal'}) **${escapeMd(task.taskId)}**\n\n`;
  let body = '';
  if (!task.command) {
    body += `_No \`${escapeMd(task.taskName)}\` script in package.json — turbo will skip it for this package._\n\n`;
  }
  if (task.inTurboJson && task.definition) {
    body += formatTaskDefinitionTable(task);
  } else if (!task.inTurboJson) {
    body += '$(info) Not defined in turbo.json — runs as a plain package script (no caching / orchestration).\n\n';
  }
  if (pm) {
    const inv = packageTaskInvocation(pkg, task, pm);
    const cmd = inv.kind === 'turbo' ? `turbo ${inv.args.join(' ')}` : `${inv.command} ${inv.args.join(' ')}`;
    body += `$(play) \`${escapeMd(cmd)}\``;
  }
  return { header, command: task.command, body };
}

export function formatRunDescription(rec: RunRecord, now: number): string {
  const end = rec.endedAt ?? now;
  const ago = formatRelativeTime(rec.endedAt ?? rec.startedAt, now);
  switch (rec.status) {
    case 'running':
      return `running · ${formatDuration(now - rec.startedAt)}`;
    case 'succeeded':
      return `${formatDuration(end - rec.startedAt)} · ${ago}`;
    case 'failed': {
      const exitSuffix = rec.exitCode !== undefined ? ` (exit ${rec.exitCode})` : '';
      return `failed${exitSuffix} · ${formatDuration(end - rec.startedAt)} · ${ago}`;
    }
    default:
      return `stopped · ${ago}`;
  }
}

export function formatRunCommandLine(rec: RunRecord): string {
  if (rec.turboArgs) return `turbo ${rec.turboArgs.join(' ')}`;
  if (rec.command) return toCommandLine(rec.command.command, rec.command.args);
  return rec.label;
}

export function packageScriptLensCommands(
  ws: Pick<TurboWorkspace, 'packageManager'>,
  pkg: Pick<TurboPackage, 'name' | 'isRoot' | 'relativePath'>,
  keyName: string,
  task: Pick<PackageTask, 'inTurboJson'>,
): LensCommandSpec[] {
  const id = `${pkg.name}#${keyName}`;
  if (!task.inTurboJson) {
    return [
      {
        title: '$(play) Run script',
        tooltip: `Not defined in turbo.json — runs "${ws.packageManager} run ${keyName}" in ${pkg.relativePath || 'the workspace root'}`,
        command: 'turboPilot.runPackageTask',
        arguments: [id],
      },
    ];
  }
  const cmds: LensCommandSpec[] = [
    {
      title: '$(play) Run (turbo)',
      tooltip: pkg.isRoot ? `turbo run ${id}` : `turbo run ${keyName} --filter=${pkg.name}`,
      command: 'turboPilot.runPackageTask',
      arguments: [id],
    },
    {
      title: 'Run with options…',
      tooltip: 'Open the Run Options form for this task',
      command: 'turboPilot.runPackageTaskWithOptions',
      arguments: [id],
    },
  ];
  if (!pkg.isRoot) {
    cmds.push({
      title: 'Task graph',
      tooltip: `Show the task graph for ${id}`,
      command: 'turboPilot.showTaskGraphForTask',
      arguments: [id],
    });
  }
  return cmds;
}

export function turboTaskLensCommands(ws: Pick<TurboWorkspace, 'packages'>, keyName: string): LensCommandSpec[] {
  if (keyName.includes('#')) {
    const isRoot = keyName.startsWith(`${ROOT_PACKAGE}#`);
    const cmds: LensCommandSpec[] = [
      { title: '$(play) Run', tooltip: `turbo run ${keyName}`, command: 'turboPilot.runPackageTask', arguments: [keyName] },
      { title: 'Run with options…', command: 'turboPilot.runTaskWithOptions', arguments: [keyName] },
    ];
    if (!isRoot) cmds.push({ title: 'Task graph', command: 'turboPilot.showTaskGraphForTask', arguments: [keyName] });
    return cmds;
  }
  const count = ws.packages.filter((p) => !p.isRoot && keyName in p.scripts).length;
  return [
    {
      title: `$(run-all) Run in all packages (${count})`,
      tooltip: `turbo run ${keyName}`,
      command: 'turboPilot.runTaskInAllPackages',
      arguments: [keyName],
    },
    { title: 'Run with options…', command: 'turboPilot.runTaskWithOptions', arguments: [keyName] },
    {
      title: 'Task graph',
      tooltip: `Show the task graph for "${keyName}"`,
      command: 'turboPilot.showTaskGraphForTask',
      arguments: [keyName],
    },
  ];
}
