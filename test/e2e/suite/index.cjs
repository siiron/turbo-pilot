// Minimal test runner executed inside the VS Code extension host (no mocha dependency).
const assert = require('node:assert');
const vscode = require('vscode');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout = 20000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(200);
  }
  throw last ?? new Error('waitFor timed out');
}

let tc;

test('extension activates and loads the workspace', async () => {
  const ext = vscode.extensions.getExtension('rsiikaluoma.turbo-console');
  assert.ok(ext, 'extension found');
  tc = await ext.activate();
  const ws = await waitFor(() => tc.workspace.current);
  assert.deepStrictEqual(ws.packages.map((p) => p.name), ['//', '@repo/config', '@repo/ui', 'docs', 'web']);
});

test('all contributed commands are registered', async () => {
  const pkg = vscode.extensions.getExtension('rsiikaluoma.turbo-console').packageJSON;
  const all = new Set(await vscode.commands.getCommands(true));
  const missing = pkg.contributes.commands.map((c) => c.command).filter((c) => !all.has(c));
  assert.deepStrictEqual(missing, [], 'missing command registrations');
});

test('turbo task provider provides tasks', async () => {
  const tasks = await vscode.tasks.fetchTasks({ type: 'turbo' });
  assert.ok(tasks.length > 0, 'no turbo tasks provided');
});

test('turbo CLI works through the extension (dry run)', async () => {
  const ws = tc.workspace.current;
  const dry = await tc.cli.dryRun(ws.root, ws.packageManager, ['build']);
  assert.ok(dry.tasks.some((t) => t.taskId === 'web#build'));
});

test('running a task completes successfully', async () => {
  const ws = tc.workspace.current;
  const rec = await tc.runs.runTurbo(ws, ['run', 'build', '--filter=@repo/ui'], { label: 'e2e build' });
  await waitFor(() => tc.runs.all.find((r) => r.id === rec.id && r.status !== 'running'), 60000);
  const done = tc.runs.all.find((r) => r.id === rec.id);
  assert.strictEqual(done.status, 'succeeded', `status ${done.status} exit ${done.exitCode}`);
});

const webviewCommands = [
  ['turboConsole.showPackageGraph'],
  ['turboConsole.showPackageDetails', 'web'],
  ['turboConsole.migrate'],
  ['turboConsole.generate'],
  ['turboConsole.runPackageTaskWithOptions', 'web#build'],
  ['turboConsole.showTaskGraphForTask', 'build'],
  ['turboConsole.generateWorkspace'],
  ['turboConsole.runTaskWithOptions'],
];
for (const [cmd, ...args] of webviewCommands) {
  test(`webview command ${cmd} opens a panel`, async () => {
    await vscode.commands.executeCommand(cmd, ...args);
    await sleep(1500);
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs);
    assert.ok(tabs.some((t) => t.input instanceof vscode.TabInputWebview), 'no webview tab open');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });
}

exports.run = async function run() {
  const failures = [];
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  ✔ ${t.name}`);
    } catch (e) {
      console.log(`  ✘ ${t.name}\n    ${e && e.stack ? e.stack : e}`);
      failures.push(t.name);
    }
  }
  console.log(`\n${tests.length - failures.length}/${tests.length} passed`);
  if (failures.length) throw new Error(`${failures.length} e2e test(s) failed`);
};
