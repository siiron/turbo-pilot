/**
 * CommonJS script written next to the installed @turbo/codemod package and executed with `node`.
 * It loads the transforms exactly like the codemod CLI does (dist/transforms/*.js default
 * exports) so we get structured metadata/results and can pass `toVersion` (which the
 * `transform` CLI command does not forward).
 *
 * Usage: node runner.cjs <list|run> <codemodPackageDir>   (run reads JSON options from stdin)
 * Emits machine-readable lines prefixed with RESULT_MARKER / LIST_MARKER / START_MARKER;
 * everything else is the transforms' own log output.
 */
export const LIST_MARKER = '__TC_LIST__';
export const START_MARKER = '__TC_START__';
export const RESULT_MARKER = '__TC_RESULT__';

export const RUNNER_SCRIPT = `'use strict';
const fs = require('fs');
const path = require('path');
const [, , cmd, pkgDir] = process.argv;
const transformsDir = path.join(pkgDir, 'dist', 'transforms');
function emit(tag, obj) { process.stdout.write('\\n' + tag + JSON.stringify(obj) + '\\n'); }
function load() {
  return fs.readdirSync(transformsDir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => { try { const m = require(path.join(transformsDir, f)); return m && (m.default || m); } catch (e) { return undefined; } })
    .filter((t) => t && typeof t.name === 'string' && typeof t.transformer === 'function');
}
function errText(e) { return e ? String((e && e.message) || e) : undefined; }
async function main() {
  if (cmd === 'list') {
    emit('${LIST_MARKER}', load().map((t) => ({ name: t.name, description: t.description || '', introducedIn: t.introducedIn || '0.0.0', idempotent: t.idempotent === undefined ? true : !!t.idempotent })));
    return;
  }
  if (cmd !== 'run') throw new Error('unknown command ' + cmd);
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const opts = JSON.parse(input);
  const all = load();
  let failed = false;
  for (const name of opts.names) {
    const t = all.find((x) => x.name === name);
    emit('${START_MARKER}', { name });
    if (!t) { emit('${RESULT_MARKER}', { name, changes: {}, fatalError: 'Unknown transform "' + name + '"' }); failed = true; continue; }
    try {
      const r = await t.transformer({ root: opts.root, options: { force: true, dryRun: !!opts.dryRun, print: false, toVersion: opts.toVersion } });
      const changes = {};
      for (const [file, c] of Object.entries((r && r.changes) || {})) {
        changes[file] = { action: c.action, additions: c.additions || 0, deletions: c.deletions || 0, error: errText(c.error) };
      }
      const fatalError = errText(r && r.fatalError);
      if (fatalError) failed = true;
      emit('${RESULT_MARKER}', { name, changes, fatalError });
    } catch (e) {
      failed = true;
      emit('${RESULT_MARKER}', { name, changes: {}, fatalError: String((e && e.stack) || e) });
    }
  }
  process.exitCode = failed ? 1 : 0;
}
main().catch((e) => { console.error(String((e && e.stack) || e)); process.exit(2); });
`;
