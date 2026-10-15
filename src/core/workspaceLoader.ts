// Pure Node (no vscode import) so it can be unit tested.
import fs from 'node:fs';
import path from 'node:path';
import fg from 'fast-glob';
import { parse as parseJsonc } from 'jsonc-parser';
import YAML from 'yaml';
import {
  PackageManager,
  PackageTask,
  ROOT_PACKAGE,
  TurboJson,
  TurboPackage,
  TurboTaskDefinition,
  TurboWorkspace,
} from './types';

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

export function readJsonc<T = any>(file: string): T | undefined {
  try {
    return parseJsonc(fs.readFileSync(file, 'utf8'), [], { allowTrailingComma: true }) as T;
  } catch {
    return undefined;
  }
}

/** A turbo.json is a root config when it does not "extends" another config. */
export function isRootTurboJson(file: string): boolean {
  const json = readJsonc<TurboJson>(file);
  return !!json && !Array.isArray(json.extends);
}

/**
 * Find Turborepo roots under `dir` (the dir itself first, then nested up to `maxDepth`).
 * Nested roots inside an already-found root are ignored.
 */
export async function findTurboRoots(dir: string, maxDepth = 3): Promise<string[]> {
  for (const name of ['turbo.json', 'turbo.jsonc']) {
    const direct = path.join(dir, name);
    if (fs.existsSync(direct) && isRootTurboJson(direct)) return [dir];
  }
  const found = await fg(['**/turbo.json', '**/turbo.jsonc'], {
    cwd: dir,
    deep: maxDepth + 1,
    ignore: ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/.turbo/**'],
    absolute: true,
    suppressErrors: true,
  });
  const roots = found
    .map((f) => path.normalize(f))
    .filter(isRootTurboJson)
    .map((f) => path.dirname(f))
    .sort((a, b) => a.length - b.length);
  const result: string[] = [];
  for (const r of roots) {
    if (!result.some((existing) => r.startsWith(existing + path.sep))) result.push(r);
  }
  return result;
}

export function detectPackageManager(root: string, rootPkg: any): PackageManager {
  const declared = typeof rootPkg?.packageManager === 'string' ? rootPkg.packageManager.split('@')[0] : '';
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(declared)) return declared as PackageManager;
  if (fs.existsSync(path.join(root, 'pnpm-lock.yaml')) || fs.existsSync(path.join(root, 'pnpm-workspace.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(root, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(root, 'bun.lockb')) || fs.existsSync(path.join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

export function workspaceGlobs(root: string, rootPkg: any): string[] {
  const pnpmFile = path.join(root, 'pnpm-workspace.yaml');
  if (fs.existsSync(pnpmFile)) {
    try {
      const doc = YAML.parse(fs.readFileSync(pnpmFile, 'utf8'));
      if (Array.isArray(doc?.packages)) return doc.packages;
    } catch {
      /* fall through */
    }
  }
  const ws = rootPkg?.workspaces;
  if (Array.isArray(ws)) return ws;
  if (ws && Array.isArray(ws.packages)) return ws.packages;
  return [];
}

function collectDeps(pkg: any): Record<string, string> {
  return {
    ...(pkg.peerDependencies ?? {}),
    ...(pkg.optionalDependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
    ...(pkg.dependencies ?? {}),
  };
}

export async function loadWorkspace(root: string): Promise<TurboWorkspace> {
  const turboJsonPath = fs.existsSync(path.join(root, 'turbo.json'))
    ? path.join(root, 'turbo.json')
    : path.join(root, 'turbo.jsonc');
  const turboJsonText = fs.existsSync(turboJsonPath) ? fs.readFileSync(turboJsonPath, 'utf8') : '{}';
  const turboJson: TurboJson = (parseJsonc(turboJsonText, [], { allowTrailingComma: true }) as TurboJson) ?? {};
  const rootPkgPath = path.join(root, 'package.json');
  const rootPkg = readJsonc(rootPkgPath) ?? {};

  const globs = workspaceGlobs(root, rootPkg);
  const positive = globs.filter((g) => !g.startsWith('!')).map((g) => g.replace(/\/$/, '') + '/package.json');
  const negative = globs.filter((g) => g.startsWith('!')).map((g) => g.slice(1).replace(/\/$/, '') + '/**');
  const pkgFiles = positive.length
    ? await fg(positive, {
        cwd: root,
        ignore: ['**/node_modules/**', ...negative],
        absolute: true,
        suppressErrors: true,
      })
    : [];

  const packages: TurboPackage[] = [];
  const makePkg = (pkgJsonPath: string, isRoot: boolean): TurboPackage | undefined => {
    const json = readJsonc(pkgJsonPath);
    if (!json) return undefined;
    const dir = path.dirname(path.normalize(pkgJsonPath));
    const pkgTurbo = isRoot ? undefined : ['turbo.json', 'turbo.jsonc'].map((n) => path.join(dir, n)).find((f) => fs.existsSync(f));
    return {
      name: isRoot ? ROOT_PACKAGE : json.name ?? toPosix(path.relative(root, dir)),
      relativePath: toPosix(path.relative(root, dir)),
      absPath: dir,
      packageJsonPath: path.normalize(pkgJsonPath),
      turboJsonPath: pkgTurbo,
      version: json.version,
      isRoot,
      scripts: json.scripts ?? {},
      dependencies: [],
      dependents: [],
      allDependencies: collectDeps(json),
    };
  };

  const rootPackage = makePkg(rootPkgPath, true);
  for (const f of pkgFiles.sort()) {
    if (path.normalize(f) === path.normalize(rootPkgPath)) continue;
    const p = makePkg(f, false);
    if (p) packages.push(p);
  }
  packages.sort((a, b) => a.name.localeCompare(b.name));

  const names = new Set(packages.map((p) => p.name));
  const byName = new Map(packages.map((p) => [p.name, p]));
  for (const p of packages) {
    p.dependencies = Object.keys(p.allDependencies).filter((d) => names.has(d) && d !== p.name).sort();
    for (const d of p.dependencies) byName.get(d)!.dependents.push(p.name);
  }
  for (const p of packages) p.dependents.sort();

  const taskMap = turboJson.tasks ?? turboJson.pipeline ?? {};
  const taskNames = [...new Set(Object.keys(taskMap).map((k) => (k.includes('#') ? k.split('#').pop()! : k)))].sort();

  return {
    root,
    turboJsonPath,
    turboJson,
    turboJsonText,
    packageManager: detectPackageManager(root, rootPkg),
    turboVersionRange: collectDeps(rootPkg).turbo,
    packages: rootPackage ? [rootPackage, ...packages] : packages,
    taskNames,
  };
}

export function getTaskDefinitions(ws: TurboWorkspace): Record<string, TurboTaskDefinition> {
  return ws.turboJson.tasks ?? ws.turboJson.pipeline ?? {};
}

/** Look up the effective definition for pkg#task ("pkg#task" key wins over "task"). */
export function resolveTaskDefinition(
  ws: TurboWorkspace,
  packageName: string,
  taskName: string,
): { key: string; definition: TurboTaskDefinition } | undefined {
  const defs = getTaskDefinitions(ws);
  const specific = `${packageName}#${taskName}`;
  if (defs[specific]) return { key: specific, definition: defs[specific] };
  if (packageName !== ROOT_PACKAGE && defs[taskName]) return { key: taskName, definition: defs[taskName] };
  return undefined;
}

/**
 * Tasks applicable to a package: every script in package.json, plus any turbo.json task
 * that explicitly targets the package ("pkg#task"). Root package only lists scripts and
 * "//#task" entries.
 */
export function getPackageTasks(ws: TurboWorkspace, pkg: TurboPackage): PackageTask[] {
  const defs = getTaskDefinitions(ws);
  const names = new Set(Object.keys(pkg.scripts));
  for (const key of Object.keys(defs)) {
    if (key.startsWith(pkg.name + '#')) names.add(key.slice(pkg.name.length + 1));
  }
  return [...names].sort().map((taskName) => {
    const resolved = resolveTaskDefinition(ws, pkg.name, taskName);
    return {
      packageName: pkg.name,
      taskName,
      taskId: `${pkg.name}#${taskName}`,
      command: pkg.scripts[taskName],
      definition: resolved?.definition,
      definitionKey: resolved?.key,
      inTurboJson: !!resolved,
    };
  });
}

export function findPackageForPath(ws: TurboWorkspace, file: string): TurboPackage | undefined {
  const norm = path.normalize(file);
  let best: TurboPackage | undefined;
  for (const p of ws.packages) {
    if (norm === p.absPath || norm.startsWith(p.absPath + path.sep)) {
      if (!best || p.absPath.length > best.absPath.length) best = p;
    }
  }
  return best;
}
