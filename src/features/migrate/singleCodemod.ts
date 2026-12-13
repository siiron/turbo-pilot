import * as vscode from 'vscode';
import { codemodDocsUrl, normalizeVersion } from './codemodCatalog';
import { compareSnapshots, gitStatus, previewInSandbox, readDeclaredTurbo, readInstalledTurboVersion, snapshotFiles } from './codemodToolkit';
import type { MigrateService } from './service';

interface TransformPick extends vscode.QuickPickItem {
  name: string;
}

/** "Run Single Codemod…": pick a transform -> preview (sandbox dry run + diffs) or apply. */
export async function runSingleCodemod(svc: MigrateService, nameArg?: string) {
  const tc = svc.tc;
  const ws = await tc.workspace.require();
  if (!ws) return;

  const catalog = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: 'Turbo: loading codemods…' },
    () => svc.catalog(),
  );
  let name = nameArg;
  if (!name || !catalog.transforms.some((t) => t.name === name)) {
    const picked = await vscode.window.showQuickPick<TransformPick>(
      [...catalog.transforms]
        .reverse()
        .map((t) => ({ label: t.name, name: t.name, description: `introduced in ${t.introducedIn}${t.idempotent ? '' : ' · not idempotent'}`, detail: t.description.replace(/`/g, '') })),
      {
        title: `Run Codemod${catalog.source === 'live' ? ` (@turbo/codemod ${catalog.version})` : ' (bundled list — offline)'}`,
        placeHolder: 'Select a transform to run on this repository',
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!picked) return;
    name = picked.name;
  }
  const codemod = name;
  // Transforms that depend on the target version (versioned $schema) use the installed turbo.
  const toVersion = readInstalledTurboVersion(ws.root) ?? normalizeVersion(readDeclaredTurbo(ws.root).range);

  const action = await vscode.window.showQuickPick(
    [
      { label: '$(diff) Preview changes (dry run)', id: 'preview', detail: 'Runs the transform on a temporary copy and opens diffs; nothing is written.' },
      { label: '$(run) Apply', id: 'apply', detail: `Writes the changes to ${ws.root}` },
      { label: '$(book) Open documentation', id: 'docs' },
    ],
    { title: `Codemod: ${codemod}` },
  );
  if (!action) return;
  if (action.id === 'docs') {
    void vscode.env.openExternal(vscode.Uri.parse(codemodDocsUrl(codemod)));
    return;
  }

  if (action.id === 'preview') {
    let res: Awaited<ReturnType<typeof previewInSandbox>>;
    try {
      res = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Dry run: ${codemod}`, cancellable: true },
        (progress, token) => {
          const ac = new AbortController();
          token.onCancellationRequested(() => ac.abort());
          return previewInSandbox(svc.toolkit, ws.root, [codemod], {
            toVersion,
            signal: ac.signal,
            onOutput: (t) => {
              tc.log.info(t.trimEnd());
              const line = t.trim().split('\n').pop();
              if (line) progress.report({ message: line.slice(0, 80) });
            },
          });
        },
      );
    } catch (e) {
      void vscode.window.showErrorMessage(`Codemod ${codemod} failed: ${e instanceof Error ? e.message : e}`);
      return;
    }
    const step = res.steps[0];
    if (step?.result?.fatalError) {
      void vscode.window.showErrorMessage(`Codemod ${codemod}: ${step.result.fatalError}`);
      return;
    }
    if (!res.combined.length) {
      void vscode.window.showInformationMessage(`Codemod ${codemod}: no changes needed.`);
      return;
    }
    const bucket = `single-${codemod}-${Date.now()}`;
    const openAll = async () => {
      for (const f of res.combined) {
        await svc.openDiff(ws.root, f.path, { bucket, content: res.final.get(f.path) ?? '' }, undefined, `${f.path} (current ↔ ${codemod})`);
      }
    };
    await openAll();
    const pick = await vscode.window.showInformationMessage(
      `Codemod ${codemod} would change ${res.combined.length} file(s): ${res.combined.map((f) => f.path).join(', ')}`,
      'Apply',
      'Open Migrate UI',
    );
    if (pick === 'Apply') await apply(svc, ws.root, codemod, toVersion);
    else if (pick === 'Open Migrate UI') void vscode.commands.executeCommand('turboPilot.migrate');
    return;
  }

  await apply(svc, ws.root, codemod, toVersion);
}

async function apply(svc: MigrateService, root: string, codemod: string, toVersion: string | undefined) {
  const tc = svc.tc;
  const git = await gitStatus(root);
  if (git.status === 'dirty') {
    const ok = await vscode.window.showWarningMessage(
      `The git working tree has ${git.files.length} uncommitted change(s). Apply ${codemod} anyway?`,
      { modal: true, detail: 'Committing first makes it easy to review or undo the codemod changes.' },
      'Apply Anyway',
    );
    if (ok !== 'Apply Anyway') return;
  }
  try {
    const { files, result } = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Applying ${codemod}…`, cancellable: true },
      async (_p, token) => {
        const ac = new AbortController();
        token.onCancellationRequested(() => ac.abort());
        const before = await snapshotFiles(root);
        const [result] = await svc.toolkit.run(root, [codemod], { toVersion, signal: ac.signal, onOutput: (t) => tc.log.info(t.trimEnd()) });
        return { result, files: compareSnapshots(before, await snapshotFiles(root)) };
      },
    );
    if (result?.fatalError) throw new Error(result.fatalError);
    await tc.workspace.refresh();
    if (!files.length) {
      void vscode.window.showInformationMessage(`Codemod ${codemod}: no changes needed.`);
      return;
    }
    const pick = await vscode.window.showInformationMessage(
      `Codemod ${codemod} changed ${files.length} file(s): ${files.map((f) => f.path).join(', ')}`,
      'Open Source Control',
      'Show Log',
    );
    if (pick === 'Open Source Control') void vscode.commands.executeCommand('workbench.view.scm');
    else if (pick === 'Show Log') tc.log.show();
  } catch (e) {
    const pick = await vscode.window.showErrorMessage(`Codemod ${codemod} failed: ${e instanceof Error ? e.message : e}`, 'Show Log');
    if (pick) tc.log.show();
  }
}
