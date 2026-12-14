import * as vscode from 'vscode';
import { config } from '../../core/context';
import type { TurboWorkspace } from '../../core/types';
import { detectLegacyConfig, isNewer, normalizeVersion, releaseNotesUrl } from './codemodCatalog';
import { readDeclaredTurbo, readInstalledTurboVersion } from './codemodToolkit';
import type { MigrateService } from './service';

const DISMISSED_VERSION_KEY = 'turboPilot.migrate.dismissedVersion';
const LEGACY_DISMISSED_KEY = 'turboPilot.migrate.legacyDismissed';
const DELAY_MS = 8_000;

/**
 * Once per session (per root): after the workspace loads, check npm for a newer turbo and nudge
 * towards the Migrate UI. Legacy (1.x) config gets a stronger recommendation. Failures are silent.
 */
export function registerUpdateCheck(svc: MigrateService, openWizard: (target?: string) => void): vscode.Disposable {
  const checked = new Set<string>();
  let timer: NodeJS.Timeout | undefined;

  const run = async (ws: TurboWorkspace) => {
    if (checked.has(ws.root) || !config('checkForUpdates', true)) return;
    checked.add(ws.root);
    const current = readInstalledTurboVersion(ws.root) ?? normalizeVersion(readDeclaredTurbo(ws.root).range);
    const legacy = detectLegacyConfig(ws.turboJson);
    const latest = await fetchLatest(svc, ws.root);
    if (legacy.length) {
      await nudgeLegacy(svc, ws.root, legacy, latest, openWizard);
      return;
    }
    await nudgeUpdate(svc, current, latest, openWizard);
  };

  const sub = svc.tc.workspace.onDidChange((ws) => {
    if (!ws || checked.has(ws.root)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(ws).catch((e) => svc.tc.log.error(e)), DELAY_MS);
  });
  return new vscode.Disposable(() => {
    if (timer) clearTimeout(timer);
    sub.dispose();
  });
}

async function fetchLatest(svc: MigrateService, root: string): Promise<string | undefined> {
  try {
    return (await svc.versions(root)).latest;
  } catch (e) {
    svc.tc.log.info(`Turbo update check skipped: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    return undefined;
  }
}

async function nudgeLegacy(
  svc: MigrateService,
  root: string,
  legacy: { key: string }[],
  latest: string | undefined,
  openWizard: (target?: string) => void,
) {
  const tc = svc.tc;
  const dismissed = tc.extension.workspaceState.get<string[]>(LEGACY_DISMISSED_KEY) ?? [];
  if (dismissed.includes(root)) return;
  const pick = await vscode.window.showWarningMessage(
    `This repo uses Turborepo 1.x configuration (${legacy.map((l) => l.key).join(', ')}). ` +
      `Migrate to Turborepo ${latest ?? '2'} with codemods?`,
    'Open Migrate UI',
    "Don't Show Again",
  );
  if (pick === 'Open Migrate UI') openWizard(latest);
  else if (pick === "Don't Show Again") await tc.extension.workspaceState.update(LEGACY_DISMISSED_KEY, [...dismissed, root]);
}

async function nudgeUpdate(
  svc: MigrateService,
  current: string | undefined,
  latest: string | undefined,
  openWizard: (target?: string) => void,
) {
  if (!latest || !current || !isNewer(latest, current)) return;
  const tc = svc.tc;
  if (tc.extension.globalState.get<string>(DISMISSED_VERSION_KEY) === latest) return;
  const pick = await vscode.window.showInformationMessage(
    `Turborepo ${latest} is available (you have ${current}).`,
    'Open Migrate UI',
    'Release Notes',
    "Don't Show Again for This Version",
  );
  if (pick === 'Open Migrate UI') openWizard(latest);
  else if (pick === 'Release Notes') void vscode.env.openExternal(vscode.Uri.parse(releaseNotesUrl(latest)));
  else if (pick === "Don't Show Again for This Version") await tc.extension.globalState.update(DISMISSED_VERSION_KEY, latest);
}
