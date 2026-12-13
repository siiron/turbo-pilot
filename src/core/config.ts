import * as vscode from 'vscode';

const CONFIG_SECTION = 'turboPilot';

export function config<T>(key: string, fallback: T): T {
  return vscode.workspace.getConfiguration(CONFIG_SECTION).get<T>(key, fallback);
}
