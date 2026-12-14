import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import type { TurboPilot } from '../../core/context';
import { packageFromArg } from '../../core/args';
import { ROOT_PACKAGE } from '../../core/types';
import { waitForRun } from '../cache/runWait';
import { type PruneOptions, pruneArgs, validateOutDir } from './commandArgs';

type OptItem = vscode.QuickPickItem & { key: 'docker' | 'production' | 'noGitignore' };
type PkgItem = vscode.QuickPickItem & { pkgName: string };

export async function prune(tc: TurboPilot, arg?: unknown) {
  const ws = await tc.workspace.require();
  if (!ws) return;
  const scopes = await pickPrunePackages(ws, packageFromArg(ws, arg)?.name);
  if (!scopes) return;
  const flags = await pickPruneFlags();
  if (!flags) return;
  const outDir = await pickPruneOutDir(ws.root);
  if (outDir === undefined) return;
  if (!(await confirmOverwrite(ws.root, outDir))) return;

  const o: PruneOptions = { scopes, ...flags, outDir };
  const args = pruneArgs(o);
  const rec = await tc.runs.runTurbo(ws, args, { raw: true, label: `turbo ${args.join(' ')}` });
  const done = await waitForRun(tc, rec);
  if (done.status !== 'succeeded') {
    if (done.status === 'failed') void vscode.window.showErrorMessage('turbo prune failed — see the terminal for details.');
    return;
  }
  await offerPruneSuccess(ws.root, o);
}

async function pickPrunePackages(
  ws: NonNullable<Awaited<ReturnType<TurboPilot['workspace']['require']>>>,
  preselected?: string,
): Promise<string[] | undefined> {
  const pkgItems: PkgItem[] = ws.packages
    .filter((p) => p.name !== ROOT_PACKAGE)
    .map((p) => ({ label: p.name, description: p.relativePath, picked: p.name === preselected, pkgName: p.name }));
  if (!pkgItems.length) {
    void vscode.window.showWarningMessage('Turbo Pilot: this workspace has no packages to prune.');
    return undefined;
  }
  const pkgs = await vscode.window.showQuickPick(pkgItems, {
    title: 'Turbo Prune (1/3): Target packages',
    placeHolder: 'Select the package(s) to keep — their internal dependencies are included automatically',
    canPickMany: true,
    matchOnDescription: true,
    ignoreFocusOut: true,
  });
  return pkgs?.length ? pkgs.map((p) => p.pkgName) : undefined;
}

async function pickPruneFlags(): Promise<Omit<PruneOptions, 'scopes' | 'outDir'> | undefined> {
  const optItems: OptItem[] = [
    { key: 'docker', label: '--docker', description: 'Split output into json/ (package.json files + lockfile) and full/ for optimal Docker layer caching', picked: true },
    { key: 'production', label: '--production', description: 'Exclude in-workspace devDependencies when selecting packages' },
    { key: 'noGitignore', label: '--use-gitignore=false', description: 'Copy files even if they are ignored by .gitignore' },
  ];
  const opts = await vscode.window.showQuickPick(optItems, {
    title: 'Turbo Prune (2/3): Options',
    placeHolder: 'Select flags (press Enter to continue)',
    canPickMany: true,
    ignoreFocusOut: true,
  });
  if (!opts) return undefined;
  const has = (k: OptItem['key']) => opts.some((o) => o.key === k);
  return { docker: has('docker'), production: has('production'), useGitignore: !has('noGitignore') };
}

async function pickPruneOutDir(root: string): Promise<string | undefined> {
  const outDir = await vscode.window.showInputBox({
    title: 'Turbo Prune (3/3): Output directory',
    prompt: 'Directory (relative to the repository root) to write the pruned workspace to',
    value: 'out',
    ignoreFocusOut: true,
    validateInput: (v) => validateOutDir(root, v),
  });
  return outDir === undefined ? undefined : outDir.trim();
}

async function confirmOverwrite(root: string, outDir: string): Promise<boolean> {
  const outAbs = path.resolve(root, outDir);
  if (!fs.existsSync(outAbs) || !fs.readdirSync(outAbs).length) return true;
  const ok = await vscode.window.showWarningMessage(
    `"${outDir}" already exists and is not empty.`,
    { modal: true, detail: `turbo prune writes into ${outAbs}; existing files may be overwritten or removed.` },
    'Continue',
  );
  return ok === 'Continue';
}

async function offerPruneSuccess(root: string, o: PruneOptions): Promise<void> {
  const outAbs = path.resolve(root, o.outDir);
  const uri = vscode.Uri.file(outAbs);
  const choice = await vscode.window.showInformationMessage(
    `Pruned ${o.scopes.join(', ')} into ${path.relative(root, outAbs).replace(/\\/g, '/')}${o.docker ? ' (json/ + full/)' : ''}.`,
    'Reveal in Explorer',
    'Open in New Window',
    'Reveal in File Manager',
  );
  if (choice === 'Reveal in Explorer') await vscode.commands.executeCommand('revealInExplorer', uri);
  else if (choice === 'Open in New Window') {
    const openUri = o.docker ? vscode.Uri.file(path.join(outAbs, 'full')) : uri;
    await vscode.commands.executeCommand('vscode.openFolder', openUri, { forceNewWindow: true });
  } else if (choice === 'Reveal in File Manager') await vscode.commands.executeCommand('revealFileInOS', uri);
}
