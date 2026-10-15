import * as vscode from 'vscode';
import type { TurboConsole } from '../../core/context';
import { joinArgs, parseCustomCommand, pushHistory } from './commandArgs';

const HISTORY_KEY = 'turboConsole.customCommandHistory';

type Item = vscode.QuickPickItem & { value?: string; isNew?: boolean };

const removeButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('close'), tooltip: 'Remove from history' };

export async function runCustomCommand(tc: TurboConsole, initial?: string) {
  const ws = await tc.workspace.require();
  if (!ws) return;
  const state = tc.extension.workspaceState;
  let history = state.get<string[]>(HISTORY_KEY, []);

  const value = await new Promise<string | undefined>((resolve) => {
    const qp = vscode.window.createQuickPick<Item>();
    qp.title = 'Run Custom Turbo Command';
    qp.placeholder = 'Type turbo arguments, e.g. "run build --filter=web --dry" (or pick from history)';
    qp.matchOnDescription = true;
    qp.ignoreFocusOut = true;
    const build = () => {
      const typed = qp.value.trim();
      const items: Item[] = [];
      if (typed) {
        items.push({ label: `$(play) turbo ${joinArgs(parseCustomCommand(typed))}`, description: 'Run', value: typed, isNew: true, alwaysShow: true });
      }
      if (history.length) {
        items.push({ label: 'History', kind: vscode.QuickPickItemKind.Separator });
        items.push(...history.map((h) => ({ label: `$(history) turbo ${h}`, value: h, buttons: [removeButton] })));
      } else if (!typed) {
        items.push({ label: '$(info) No previous commands', description: 'Type turbo arguments above and press Enter', value: undefined });
      }
      qp.items = items;
    };
    qp.onDidChangeValue(build);
    qp.onDidTriggerItemButton(async (e) => {
      history = history.filter((h) => h !== e.item.value);
      await state.update(HISTORY_KEY, history);
      build();
    });
    qp.onDidAccept(() => {
      const sel = qp.selectedItems[0];
      const v = sel?.value ?? (qp.value.trim() || undefined);
      if (!v) return;
      resolve(v);
      qp.hide();
    });
    qp.onDidHide(() => {
      resolve(undefined);
      qp.dispose();
    });
    if (initial) qp.value = initial;
    build();
    qp.show();
  });
  if (!value) return;

  const args = parseCustomCommand(value);
  if (!args.length) return;
  const normalized = joinArgs(args);
  await state.update(HISTORY_KEY, pushHistory(history, normalized));
  await tc.runs.runTurbo(ws, args, { raw: true, label: `turbo ${normalized}` });
}
