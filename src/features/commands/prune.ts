import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import type { TurboConsole } from '../../core/context';
import { packageFromArg } from '../../core/args';
import { ROOT_PACKAGE } from '../../core/types';
import { waitForRun } from '../cache/runWait';
import { PruneOptions, pruneArgs, validateOutDir } from './commandArgs';

type OptItem = vscode.QuickPickItem & { key: 'docker' | 'production' | 'noGitignore' };

export async function prune(tc: TurboConsole, arg?: unknown) {
  const ws = await tc.workspace.require();
  if (!ws) return;
  const preselected = packageFromArg(ws, arg);

  // 1) Target packages
  const pkgItems = ws.packages
    .filter((p) => p.name !== ROOT_PACKAGE)
    .map((p) => ({ label: p.name, description: p.relativePath, picked: p.name === preselected?.name, pkgName: p.name }));
  if (!pkgItems.length) {
    void vscode.window.showWarningMessage('Turbo Console: this workspace has no packages to prune.');
    return;
  }
  const pkgs = await vscode.window.showQuickPick(pkgItems, {
    title: 'Turbo Prune (1/3): Target packages',
    placeHolder: 'Select the package(s) to keep — their internal dependencies are included automatically',
    canPickMany: true,
    matchOnDescription: true,
    ignoreFocusOut: true,
  });
  if (!pkgs?.length) return;

  // 2) Flags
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
  if (!opts) return;
  const has = (k: OptItem['key']) => opts.some((o) => o.key === k);

  // 3) Output dir
  const outDir = await vscode.window.showInputBox({
    title: 'Turbo Prune (3/3): Output directory',
    prompt: 'Directory (relative to the repository root) to write the pruned workspace to',
    value: 'out',
    ignoreFocusOut: true,
    validateInput: (v) => validateOutDir(ws.root, v),
  });
  if (outDir === undefined) return;
  const outAbs = path.resolve(ws.root, outDir.trim());

  if (fs.existsSync(outAbs) && fs.readdirSync(outAbs).length) {
    const ok = await vscode.window.showWarningMessage(
      `"${outDir.trim()}" already exists and is not empty.`,
      { modal: true, detail: `turbo prune writes into ${outAbs}; existing files may be overwritten or removed.` },
      'Continue',
    );
    if (ok !== 'Continue') return;
  }

  const o: PruneOptions = {
    scopes: pkgs.map((p) => p.pkgName),
    docker: has('docker'),
    production: has('production'),
    useGitignore: !has('noGitignore'),
    outDir: outDir.trim(),
  };
  const args = pruneArgs(o);
  const rec = await tc.runs.runTurbo(ws, args, { raw: true, label: `turbo ${args.join(' ')}` });
  const done = await waitForRun(tc, rec);
  if (done.status !== 'succeeded') {
    if (done.status === 'failed') void vscode.window.showErrorMessage('turbo prune failed — see the terminal for details.');
    return;
  }
  const uri = vscode.Uri.file(outAbs);
  const choice = await vscode.window.showInformationMessage(
    `Pruned ${o.scopes.join(', ')} into ${path.relative(ws.root, outAbs).replace(/\\/g, '/')}${o.docker ? ' (json/ + full/)' : ''}.`,
    'Reveal in Explorer',
    'Open in New Window',
    'Reveal in File Manager',
  );
  if (choice === 'Reveal in Explorer') await vscode.commands.executeCommand('revealInExplorer', uri);
  else if (choice === 'Open in New Window') await vscode.commands.executeCommand('vscode.openFolder', o.docker ? vscode.Uri.file(path.join(outAbs, 'full')) : uri, { forceNewWindow: true });
  else if (choice === 'Reveal in File Manager') await vscode.commands.executeCommand('revealFileInOS', uri);
}
