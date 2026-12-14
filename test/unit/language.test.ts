import { describe, expect, it } from 'vitest';
import {
  packageScriptHoverMarkdown,
  resolveDocumentLinks,
  turboRefHoverMarkdown,
} from '../../src/features/language/languagePresentation';
import {
  analyzeTurboJson,
  collectTaskRefs,
  completionCandidates,
  describeRef,
  findScriptRange,
  findTaskKeyRange,
  getCompletionContext,
  type LangModel,
  parseTaskRef,
  pipelineKeyRange,
  refAtOffset,
  resolveRefTargets,
  scriptAtOffset,
} from '../../src/features/language/turboJsonAnalysis';

const model: LangModel = {
  packages: [
    { name: '//', relativePath: '', packageJsonPath: '/r/package.json', isRoot: true, scripts: { build: 'turbo run build', format: 'prettier -w .' } },
    { name: '@repo/ui', relativePath: 'packages/ui', packageJsonPath: '/r/packages/ui/package.json', isRoot: false, scripts: { build: 'tsc', lint: 'eslint .' }, dependencies: [] },
    { name: 'web', relativePath: 'apps/web', packageJsonPath: '/r/apps/web/package.json', isRoot: false, scripts: { build: 'next build', dev: 'next dev', test: 'vitest' }, dependencies: ['@repo/ui'] },
  ],
  rootTaskKeys: ['build', 'lint'],
};

const root = { isRoot: true };

/** Offset of the n-th occurrence of `needle` + delta. */
function at(text: string, needle: string, delta = 0, nth = 0) {
  let idx = -1;
  for (let i = 0; i <= nth; i++) idx = text.indexOf(needle, idx + 1);
  if (idx < 0) throw new Error(`not found: ${needle}`);
  return idx + delta;
}

describe('parseTaskRef', () => {
  it('parses all forms', () => {
    expect(parseTaskRef('build')).toEqual({ topological: false, task: 'build', legacyEnv: false });
    expect(parseTaskRef('^build')).toEqual({ topological: true, task: 'build', legacyEnv: false });
    expect(parseTaskRef('web#build')).toMatchObject({ pkg: 'web', task: 'build' });
    expect(parseTaskRef('@repo/ui#lint')).toMatchObject({ pkg: '@repo/ui', task: 'lint' });
    expect(parseTaskRef('//#format')).toMatchObject({ pkg: '//', task: 'format' });
    expect(parseTaskRef('$API_KEY')).toMatchObject({ legacyEnv: true, task: 'API_KEY' });
  });
});

describe('analyzeTurboJson', () => {
  it('reports unknown tasks, packages, scripts and pipeline', () => {
    const text = `{
  // comment
  "pipeline": {
    "build": { "dependsOn": ["^build", "codegen", "nope#build", "web#lint", "//#format", "$API"] },
    "lint": {},
    "deploy": {},
    "ghost#build": {},
    "web#test": { "dependsOn": ["web#test"] },
    "test": { "dependsOn": ["test"] }
  }
}`;
    const d = analyzeTurboJson(text, model, root);
    const byCode = (c: string) => d.filter((x) => x.code === c).map((x) => text.slice(x.start, x.end));
    expect(byCode('pipeline-key')).toEqual(['"pipeline"']);
    expect(byCode('unknown-task')).toEqual(['"codegen"']);
    expect(byCode('unknown-package')).toEqual(['"nope#build"', '"ghost#build"']);
    expect(byCode('package-missing-script')).toEqual(['"web#lint"']);
    expect(byCode('task-without-script')).toEqual(['"deploy"']);
    expect(byCode('legacy-env-dependency')).toEqual(['"$API"']);
    expect(byCode('self-dependency')).toEqual(['"test"']);
    expect(d.find((x) => x.code === 'pipeline-key')?.severity).toBe('warning');
    expect(d.find((x) => x.code === 'unknown-package')?.severity).toBe('error');
    expect(d.find((x) => x.code === 'task-without-script')?.severity).toBe('info');
  });

  it('accepts a clean config', () => {
    const text = JSON.stringify({ tasks: { build: { dependsOn: ['^build'] }, 'web#dev': { with: ['@repo/ui#build'] }, '//#format': {} } });
    expect(analyzeTurboJson(text, model, root)).toEqual([]);
  });

  it('validates package configurations', () => {
    const text = `{ "tasks": { "web#build": {}, "build": {}, "lint": {} } }`;
    const d = analyzeTurboJson(text, model, { isRoot: false, packageName: 'web' });
    expect(d.map((x) => x.code).sort()).toEqual(['missing-extends', 'package-task-key', 'task-without-script']);
    const ok = analyzeTurboJson(`{ "extends": ["//"], "tasks": { "build": { "dependsOn": ["^build"] } } }`, model, { isRoot: false, packageName: 'web' });
    expect(ok).toEqual([]);
  });

  it('survives invalid JSON', () => {
    expect(() => analyzeTurboJson('{ "tasks": { "build": { "dependsOn": [', model, root)).not.toThrow();
  });
});

describe('completion', () => {
  it('detects dependsOn inside a string and offers task refs', () => {
    const text = `{ "tasks": { "build": { "dependsOn": ["^b"] } } }`;
    const ctx = getCompletionContext(text, at(text, '^b', 2))!;
    expect(ctx.kind).toBe('dependsOn');
    expect(ctx.inString).toBe(true);
    expect(ctx.prefix).toBe('^b');
    expect(text.slice(ctx.replaceStart, ctx.replaceEnd)).toBe('"^b"');
    const labels = completionCandidates(ctx, model, root).map((c) => c.label);
    expect(labels).toContain('^build');
    expect(labels).not.toContain('^lint');
  });

  it('offers pkg#task and root tasks in empty dependsOn arrays', () => {
    const text = `{ "tasks": { "build": { "dependsOn": [] } } }`;
    const ctx = getCompletionContext(text, at(text, '[]', 1))!;
    expect(ctx.kind).toBe('dependsOn');
    expect(ctx.inString).toBe(false);
    const labels = completionCandidates(ctx, model, root).map((c) => c.label);
    expect(labels).toEqual(expect.arrayContaining(['build', '^build', 'web#dev', '@repo/ui#lint', '//#format']));
  });

  it('skips values already present', () => {
    const text = `{ "tasks": { "build": { "dependsOn": ["^build", ""] } } }`;
    const ctx = getCompletionContext(text, at(text, '""', 1))!;
    const labels = completionCandidates(ctx, model, root).map((c) => c.label);
    expect(labels).not.toContain('^build');
  });

  it('suggests task keys', () => {
    const text = `{ "tasks": { "build": {}, "" } }`;
    const ctx = getCompletionContext(text, at(text, '""', 1))!;
    expect(ctx.kind).toBe('taskKey');
    const labels = completionCandidates(ctx, model, root).map((c) => c.label);
    expect(labels).toEqual(expect.arrayContaining(['dev', 'test', 'lint', 'web#test', '//#format']));
    expect(labels).not.toContain('build');
  });

  it('suggests inputs, outputLogs, env and extends', () => {
    const inputs = `{ "tasks": { "build": { "inputs": [""] } } }`;
    let ctx = getCompletionContext(inputs, at(inputs, '[""', 2))!;
    expect(completionCandidates(ctx, model, root).map((c) => c.label)).toEqual(expect.arrayContaining(['$TURBO_DEFAULT$', '$TURBO_ROOT$/']));

    const logs = `{ "tasks": { "build": { "outputLogs": "" } } }`;
    ctx = getCompletionContext(logs, at(logs, ': ""', 3))!;
    expect(ctx.kind).toBe('outputLogs');
    expect(completionCandidates(ctx, model, root).map((c) => c.label)).toEqual(['full', 'hash-only', 'new-only', 'errors-only', 'none']);

    const env = `{ "globalEnv": [""], "tasks": { "build": { "env": [] } } }`;
    ctx = getCompletionContext(env, at(env, '[""', 2))!;
    expect(ctx.kind).toBe('env');
    expect(completionCandidates(ctx, model, root, ['MY_TOKEN', 'lowercase']).map((c) => c.label)).toEqual(expect.arrayContaining(['MY_TOKEN', 'NEXT_PUBLIC_*']));
    ctx = getCompletionContext(env, at(env, '[]', 1))!;
    expect(ctx.kind).toBe('env');

    const ext = `{ "extends": [""] }`;
    ctx = getCompletionContext(ext, at(ext, '[""', 2))!;
    expect(completionCandidates(ctx, model, { isRoot: false, packageName: 'web' }).map((c) => c.label)).toEqual(['//']);
  });

  it('suggests outputs, with, globalDependencies and package-config task keys', () => {
    const outputs = `{ "tasks": { "build": { "outputs": [""] } } }`;
    let ctx = getCompletionContext(outputs, at(outputs, '[""', 2))!;
    expect(ctx.kind).toBe('outputs');
    expect(completionCandidates(ctx, model, root).map((c) => c.label)).toEqual(expect.arrayContaining(['dist/**', '.next/**']));

    const withTask = `{ "tasks": { "dev": { "with": [""] } } }`;
    ctx = getCompletionContext(withTask, at(withTask, '[""', 2))!;
    expect(ctx.kind).toBe('with');
    const withLabels = completionCandidates(ctx, model, root).map((c) => c.label);
    expect(withLabels).toContain('build');
    expect(withLabels).not.toContain('^build');

    const globalDeps = `{ "globalDependencies": [""] }`;
    ctx = getCompletionContext(globalDeps, at(globalDeps, '[""', 2))!;
    expect(ctx.kind).toBe('inputs');

    const pkgKeys = `{ "extends": ["//"], "tasks": { "" } }`;
    ctx = getCompletionContext(pkgKeys, at(pkgKeys, '""', 1))!;
    const pkgLabels = completionCandidates(ctx, model, { isRoot: false, packageName: 'web' }).map((c) => c.label);
    expect(pkgLabels).toEqual(expect.arrayContaining(['build', 'dev', 'lint']));
    expect(pkgLabels).not.toContain('web#dev');
  });

  it('returns nothing for unrelated positions', () => {
    const text = `{ "tasks": { "build": { "cache": false } } }`;
    expect(getCompletionContext(text, at(text, 'false', 1))).toBeUndefined();
  });
});

describe('navigation helpers', () => {
  const text = `{ "extends": ["//"], "tasks": { "build": { "dependsOn": ["^build", "web#dev"], "with": ["lint"] } } }`;

  it('collects refs and finds them by offset', () => {
    const refs = collectTaskRefs(text);
    expect(refs.map((r) => `${r.kind}:${r.value}`)).toEqual(['key:build', 'dependsOn:^build', 'dependsOn:web#dev', 'with:lint', 'extends://']);
    expect(refAtOffset(text, at(text, 'web#dev', 2))?.value).toBe('web#dev');
    expect(refAtOffset(text, at(text, '"tasks"', 2))).toBeUndefined();
  });

  it('resolves targets', () => {
    const refs = collectTaskRefs(text);
    const topo = refs.find((r) => r.value === '^build')!;
    expect(resolveRefTargets(model, topo, root).map((t) => t.pkg.name)).toEqual(['@repo/ui', 'web']);
    // package config: ^build only targets dependencies of the package
    expect(resolveRefTargets(model, topo, { isRoot: false, packageName: 'web' }).map((t) => t.pkg.name)).toEqual(['@repo/ui']);
    const explicit = refs.find((r) => r.value === 'web#dev')!;
    expect(resolveRefTargets(model, explicit, root).map((t) => t.command)).toEqual(['next dev']);
  });

  it('finds scripts and task keys', () => {
    const pkg = `{\n  "name": "web",\n  "scripts": {\n    "build": "next build",\n    "dev": "next dev"\n  }\n}`;
    const r = findScriptRange(pkg, 'dev')!;
    expect(pkg.slice(r.start, r.end)).toBe('"dev"');
    expect(scriptAtOffset(pkg, at(pkg, '"build"', 2))).toMatchObject({ name: 'build', command: 'next build' });
    expect(scriptAtOffset(pkg, at(pkg, '"next build"', 2))).toBeUndefined();
    const k = findTaskKeyRange(text, 'build')!;
    expect(text.slice(k.start, k.end)).toBe('"build"');
    const pipe = `{ "pipeline": { "build": {} } }`;
    const pr = pipelineKeyRange(pipe)!;
    expect(pipe.slice(pr.start, pr.end)).toBe('"pipeline"');
  });

  it('describes task references', () => {
    const refs = collectTaskRefs(text);
    expect(describeRef(refs.find((r) => r.kind === 'extends')!)).toContain('Extends the root');
    expect(describeRef(refs.find((r) => r.value === '^build')!)).toContain('topological');
    expect(describeRef(refs.find((r) => r.value === 'web#dev')!)).toContain('web');
    expect(describeRef(refs.find((r) => r.kind === 'with')!)).toContain('Runs alongside');
  });
});

describe('languagePresentation', () => {
  const text = `{ "extends": ["//"], "tasks": { "build": { "dependsOn": ["^build", "web#dev"] } } }`;

  it('builds turbo ref hover markdown with targets', () => {
    const ref = collectTaskRefs(text).find((r) => r.value === 'web#dev')!;
    const md = turboRefHoverMarkdown(ref, model, root, text);
    expect(md).toContain('web\\#dev');
    expect(md).toContain('next dev');
    expect(md).toContain('Targets 1 package');
  });

  it('builds package script hover for missing and located tasks', () => {
    expect(packageScriptHoverMarkdown('orphan', false, [])).toContain('not configured');
    expect(
      packageScriptHoverMarkdown('build', false, [
        { file: '/r/turbo.json', relativePath: 'turbo.json', key: 'build', definition: { dependsOn: ['^build'] } },
      ]),
    ).toMatch(/turbo task.*build[\s\S]*Before it runs/);
  });

  it('resolves unambiguous document links', () => {
    const links = resolveDocumentLinks(text, model, { isRoot: false, packageName: 'web' }, '/r/turbo.json', (pkgJson, script) => {
      if (pkgJson.endsWith('web/package.json') && script === 'dev') return { line: 4, character: 4 };
      return undefined;
    });
    expect(links.some((l) => l.tooltip === 'Open root turbo.json' && l.targetPath === '/r/turbo.json')).toBe(true);
    const scriptLink = links.find((l) => l.tooltip.includes('web#dev') || l.tooltip.includes('"dev"'));
    expect(scriptLink).toMatchObject({ targetPath: '/r/apps/web/package.json', line: 4, character: 4 });
  });
});
