// Webview message dispatch for MigrateWizard (keeps the switch out of wizard.ts).
import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import type { WebviewMessage, WizardStep } from './protocol';

/** Subset of MigrateWizard used by the message dispatcher. */
export interface WizardMessageHost {
  load(force?: boolean): Promise<void>;
  goto(step: WizardStep): void;
  setTarget(choice: 'latest' | 'canary' | 'specific', version?: string): void;
  setFromOverride(version: string | undefined): void;
  setPrereleases(on: boolean): void;
  setForce(on: boolean): void;
  toggleCodemod(name: string, on: boolean): void;
  selectAllCodemods(on: boolean): void;
  dryRun(name?: string): Promise<void>;
  openDiff(name: string | undefined, rel: string): Promise<void>;
  openRepoFile(rel: string): Promise<void>;
  apply(): Promise<void>;
  install(): Promise<void>;
  verify(kind: 'ls' | 'dry'): Promise<void>;
  finish(): Promise<void>;
  cancel(): void;
  clearLog(): void;
  reset(): Promise<void>;
}

type Handler = (m: WebviewMessage, host: WizardMessageHost) => void | Promise<void>;

const handlers: Record<WebviewMessage['type'], Handler> = {
  refresh: async (_m, host) => host.load(true),
  goto: (m, host) => {
    if (m.type === 'goto') host.goto(m.step);
  },
  setTarget: (m, host) => {
    if (m.type === 'setTarget') host.setTarget(m.choice, m.version);
  },
  setFrom: (m, host) => {
    if (m.type === 'setFrom') host.setFromOverride(m.version?.trim() || undefined);
  },
  setPrereleases: (m, host) => {
    if (m.type === 'setPrereleases') host.setPrereleases(m.on);
  },
  setForce: (m, host) => {
    if (m.type === 'setForce') host.setForce(m.on);
  },
  toggleCodemod: (m, host) => {
    if (m.type === 'toggleCodemod') host.toggleCodemod(m.name, m.on);
  },
  selectAll: (m, host) => {
    if (m.type === 'selectAll') host.selectAllCodemods(m.on);
  },
  dryRun: async (m, host) => {
    if (m.type === 'dryRun') await host.dryRun(m.name);
  },
  openDiff: async (m, host) => {
    if (m.type === 'openDiff') await host.openDiff(m.name, m.path);
  },
  openRepoFile: async (m, host) => {
    if (m.type === 'openRepoFile') await host.openRepoFile(m.path);
  },
  apply: async (_m, host) => host.apply(),
  install: async (_m, host) => host.install(),
  verify: async (m, host) => {
    if (m.type === 'verify') await host.verify(m.kind);
  },
  finish: async (_m, host) => host.finish(),
  cancel: (_m, host) => host.cancel(),
  clearLog: (_m, host) => host.clearLog(),
  reset: async (_m, host) => host.reset(),
  openScm: async () => {
    await vscode.commands.executeCommand('workbench.view.scm');
  },
};

export async function dispatchWizardMessage(host: WizardMessageHost, m: WebviewMessage): Promise<void> {
  await handlers[m.type](m, host);
}

export async function openRepoFileAt(root: string, rel: string): Promise<void> {
  const abs = path.join(root, rel);
  if (fs.existsSync(abs)) {
    await vscode.window.showTextDocument(vscode.Uri.file(abs), { preview: true, viewColumn: vscode.ViewColumn.One });
  }
}
