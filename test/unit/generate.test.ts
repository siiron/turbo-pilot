import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { collectSources, discoverGenerators, findGeneratorConfigs } from '../../src/features/generate/discovery';
import {
  assignRunNames,
  buildCustomArgs,
  buildWorkspaceArgs,
  choiceToken,
  encodeAnswer,
  initialAnswer,
  isRequired,
  matchesWorkspaceGlobs,
  packageBaseName,
  suggestDestination,
  validatePackageName,
} from '../../src/features/generate/genArgs';
import { generatorScaffold } from '../../src/features/generate/scaffold';
import type { GeneratorInfo, PromptChoice, PromptInfo } from '../../src/features/generate/types';
import {
  answersFor,
  createGenUiState,
  inferTypeFromFolder,
  joinRoot,
  missingRequiredPrompts,
  pickDefaultSelection,
  promptFieldError,
  relativeTo,
  WORKSPACE_ID,
  workspaceErrors,
} from '../../src/webviews/generate/state';

const fixture = path.resolve(__dirname, '../../fixtures/sample-monorepo');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-gen-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ch = (values: unknown[]): PromptChoice[] =>
  values.map((v, index) =>
    v === null
      ? { name: '', value: null, valueType: 'other', separator: true, index }
      : typeof v === 'object'
        ? { ...(v as any), valueType: typeof (v as any).value === 'string' ? 'string' : 'other', index }
        : { name: String(v), value: v, valueType: typeof v === 'string' ? 'string' : 'number', index },
  ) as PromptChoice[];

function gen(prompts: PromptInfo[], extra: Partial<GeneratorInfo> = {}): GeneratorInfo {
  return { id: 'root/x', name: 'x', workspace: 'root', configPath: '', configRelPath: '', destBasePath: '', prompts, runName: 'x', ...extra };
}

describe('answer encoding (node-plop bypass semantics)', () => {
  const list: PromptInfo = { name: 'style', type: 'list', message: 'Style', choices: ch(['css', 'tailwind', null, 'none']) };

  it('encodes confirm, list, checkbox and text', () => {
    expect(encodeAnswer({ name: 'c', type: 'confirm', message: '' }, true)).toEqual({ token: 'true' });
    expect(encodeAnswer({ name: 'c', type: 'confirm', message: '' }, false)).toEqual({ token: 'false' });
    expect(encodeAnswer(list, 3)).toEqual({ token: 'none' });
    const cb: PromptInfo = { name: 'f', type: 'checkbox', message: '', choices: ch(['a', 'b,c', 'd']) };
    expect(encodeAnswer(cb, [0, 2])).toEqual({ token: 'a,d' });
    expect(encodeAnswer(cb, [1])).toEqual({ token: '1' });
    expect(encodeAnswer(cb, [])).toHaveProperty('interactive');
    expect(encodeAnswer({ name: 'n', type: 'input', message: '' }, 'My Button')).toEqual({ token: 'My Button' });
    expect(encodeAnswer({ name: 'n', type: 'input', message: '' }, '')).toHaveProperty('interactive');
    expect(encodeAnswer({ name: 'n', type: 'input', message: '', default: 'def' }, '')).toEqual({ token: 'def' });
    expect(encodeAnswer({ name: 'n', type: 'input', message: '' }, '_')).toHaveProperty('interactive');
    expect(encodeAnswer({ name: 'n', type: 'input', message: '' }, '--flag')).toHaveProperty('interactive');
    expect(encodeAnswer({ name: 'n', type: 'number', message: '' }, 4)).toEqual({ token: '4' });
    expect(encodeAnswer({ name: 'n', type: 'autocomplete', message: '' }, 'x')).toHaveProperty('interactive');
    expect(encodeAnswer({ name: 'n', type: 'input', message: '', conditional: true }, 'x')).toHaveProperty('interactive');
  });

  it('handles edge cases across prompt types', () => {
    expect(encodeAnswer({ name: 'h', type: 'input', message: '', hidden: true }, 'x')).toEqual({ interactive: 'never asked (`when: false`)' });
    expect(encodeAnswer({ name: 'n', type: 'number', message: '', default: 7 }, undefined)).toEqual({ token: '7' });
    expect(encodeAnswer({ name: 'n', type: 'number', message: '' }, '')).toEqual({ interactive: 'no value' });
    expect(encodeAnswer({ name: 'n', type: 'number', message: '' }, -3)).toEqual({ interactive: 'negative numbers are asked in the terminal' });
    expect(encodeAnswer({ name: 'l', type: 'list', message: '', dynamicChoices: true }, 0)).toEqual({ interactive: 'choices are computed at runtime' });
    expect(encodeAnswer({ name: 'l', type: 'list', message: '', choices: ch(['a']) }, 99)).toEqual({ interactive: 'no choice selected' });
    expect(encodeAnswer({ name: 'c', type: 'checkbox', message: '', dynamicChoices: true }, [0])).toEqual({ interactive: 'choices are computed at runtime' });
    expect(encodeAnswer({ name: 'c', type: 'checkbox', message: '', choices: ch(['a']) }, [99])).toEqual({ interactive: 'a selected choice cannot be expressed as text' });
    expect(encodeAnswer({ name: 'e', type: 'editor', message: '' }, 'line1\nline2')).toEqual({ interactive: 'multi-line values are asked in the terminal' });
    expect(encodeAnswer({ name: 't', type: 'input', message: '' }, '___')).toEqual({ interactive: 'value "_" is reserved by turbo gen' });
  });

  it('avoids ambiguous choice tokens', () => {
    // choices ["1", "0"]: "1" selects choice 0 (by value); every token for choice 1 ("0", "1")
    // matches choice 0 first → must be answered interactively.
    const p: PromptInfo = { name: 'n', type: 'list', message: '', choices: ch(['1', '0']) };
    expect(encodeAnswer(p, 0)).toEqual({ token: '1' });
    expect(choiceToken(p, p.choices![1])).toBeUndefined();
    expect(encodeAnswer(p, 1)).toHaveProperty('interactive');
    const keyed: PromptInfo = { name: 'n', type: 'expand', message: '', choices: ch([{ key: 'y', name: 'Overwrite', value: 'overwrite' }]) };
    expect(encodeAnswer(keyed, 0)).toEqual({ token: 'overwrite' });
    const objs: PromptInfo = { name: 'n', type: 'list', message: '', choices: ch([{ name: 'Big', value: { size: 1 } }, { name: 'Small', value: { size: 2 } }]) };
    expect(encodeAnswer(objs, 1)).toEqual({ token: 'Small' });
  });

  it('builds turbo gen args, trimming trailing skips', () => {
    const g = gen([
      { name: 'name', type: 'input', message: '' },
      list,
      { name: 'withTest', type: 'confirm', message: '', default: true },
      { name: 'later', type: 'input', message: '', conditional: true },
    ]);
    const r = buildCustomArgs(g, { name: 'Foo', style: 1, withTest: false, later: 'x' });
    expect(r.args).toEqual(['gen', 'x', '--args', 'Foo', 'tailwind', 'false']);
    expect(r.interactive.map((i) => i.name)).toEqual(['later']);
    const skipFirst = buildCustomArgs(g, { name: '', style: 0, withTest: true });
    expect(skipFirst.args).toEqual(['gen', 'x', '--args', '_', 'css', 'true']);
    expect(buildCustomArgs(gen([], { dynamicPrompts: true }), {}).fullyInteractive).toBe(true);
    expect(buildCustomArgs(g, {}, true).args).toEqual(['gen', 'x']);
  });

  it('computes initial answers and required flags', () => {
    expect(initialAnswer(list)).toBe(0);
    expect(initialAnswer({ ...list, default: 'none' })).toBe(3);
    expect(initialAnswer({ ...list, default: 1 })).toBe(1);
    expect(initialAnswer({ name: 'c', type: 'checkbox', message: '', choices: ch([{ name: 'a', value: 'a', checked: true }, 'b']) })).toEqual([0]);
    expect(initialAnswer({ name: 'c', type: 'confirm', message: '' })).toBe(false);
    expect(isRequired({ name: 'n', type: 'input', message: '' })).toBe(true);
    expect(isRequired({ name: 'n', type: 'input', message: '', default: 'x' })).toBe(false);
    expect(isRequired({ name: 'n', type: 'input', message: '', default: 'x', hasValidate: true })).toBe(true);
    expect(isRequired(list)).toBe(false);
  });

  it('qualifies generator names', () => {
    const gens = assignRunNames([
      { name: 'component', workspace: 'root' },
      { name: 'component', workspace: 'web' },
      { name: 'page', workspace: '@repo/ui' },
      { name: 'run', workspace: 'root' },
      { name: 'story', workspace: '@repo/ui' },
      { name: 'story', workspace: '@repo/x' },
    ] as any[]);
    expect(gens.map((g) => g.runName)).toEqual(['root/component', 'web/component', 'page', 'root/run', 'story', 'story']);
    expect(gens.map((g) => !!g.ambiguous)).toEqual([false, false, false, false, true, true]);
  });
});

describe('workspace generator helpers', () => {
  const globs = ['apps/*', 'packages/*'];

  it('builds args', () => {
    expect(buildWorkspaceArgs({ name: '@repo/foo', type: 'package', method: 'empty', destination: 'packages/foo' })).toEqual([
      'gen', 'workspace', '--name=@repo/foo', '--type=package', '--empty', '--destination=packages/foo',
    ]);
    expect(buildWorkspaceArgs({ name: 'site', type: 'app', method: 'copy', copySource: 'web', showAllDependencies: true })).toEqual([
      'gen', 'workspace', '--name=site', '--type=app', '--copy=web', '--show-all-dependencies',
    ]);
  });

  it('suggests and validates destinations', () => {
    expect(packageBaseName('@repo/foo')).toBe('foo');
    expect(suggestDestination(globs, 'package', '@repo/foo')).toBe('packages/foo');
    expect(suggestDestination(globs, 'app', 'site')).toBe('apps/site');
    expect(suggestDestination(globs, 'app', 'site', 'apps')).toBe('apps/site');
    expect(suggestDestination(globs, 'app', 'site', 'apps/web')).toBe('apps/site');
    expect(suggestDestination(globs, 'package', '', 'packages\\ui')).toBe('packages/my-package');
    expect(suggestDestination(['libs/*'], 'package', 'core', 'unmatched/dir')).toBe('libs/core');
    expect(suggestDestination(['*'], 'app', 'demo', 'existing')).toBe('demo');
    expect(suggestDestination([], 'app', '')).toBe('apps/my-app');
    expect(matchesWorkspaceGlobs('packages/foo', globs)).toBe(true);
    expect(matchesWorkspaceGlobs('packages/foo/bar', globs)).toBe(false);
    expect(matchesWorkspaceGlobs('libs/x', ['libs/**', '!libs/internal'])).toBe(true);
    expect(matchesWorkspaceGlobs('libs/internal', ['libs/**', '!libs/internal'])).toBe(false);
    expect(validatePackageName('@repo/foo')).toBeUndefined();
    expect(validatePackageName('Foo Bar')).toBeDefined();
  });
});

describe('generator discovery', () => {
  it('finds root and package configs', () => {
    const configs = findGeneratorConfigs(fixture, [{ name: 'web', absPath: path.join(fixture, 'apps/web'), isRoot: false }]);
    expect(configs.map((c) => [path.relative(fixture, c.configPath).split(path.sep).join('/'), c.workspace])).toEqual([['turbo/generators/config.ts', 'root']]);
  });

  it('loads the fixture generator through the fake Plop API', async () => {
    const res = await discoverGenerators({
      root: fixture,
      packages: [],
      loaderPath: path.join(tmp, 'loader.cjs'),
      node: { command: 'node' },
    });
    expect(res.errors).toEqual([]);
    expect(res.generators).toHaveLength(1);
    const g = res.generators[0];
    expect(g).toMatchObject({ id: 'root/react-component', name: 'react-component', description: 'Adds a new react component', runName: 'react-component', configRelPath: 'turbo/generators/config.ts' });
    expect(g.prompts.map((p) => [p.name, p.type])).toEqual([
      ['name', 'input'],
      ['style', 'list'],
      ['withTest', 'confirm'],
    ]);
    expect(g.prompts[1].choices?.map((c) => c.value)).toEqual(['css', 'tailwind', 'none']);
    expect(g.prompts[2].default).toBe(true);
  }, 60_000);

  it('discovers the scaffolded starter config', async () => {
    const root = path.join(tmp, 'scaffold');
    for (const f of generatorScaffold(true, ['packages/ui'])) {
      fs.mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true });
      fs.writeFileSync(path.join(root, f.path), f.content);
    }
    const res = await discoverGenerators({ root, packages: [], loaderPath: path.join(tmp, 'loader3.cjs'), node: { command: 'node' } });
    expect(res.errors).toEqual([]);
    expect(res.generators[0].prompts.map((p) => p.name)).toEqual(['package', 'name', 'kind', 'withTest']);
    expect(buildCustomArgs(res.generators[0], { package: 0, name: 'Foo', kind: 1, withTest: true }).args).toEqual(['gen', 'module', '--args', 'packages/ui', 'Foo', 'const', 'true']);
  }, 60_000);

  it('handles helpers, ESM, function choices, when/validate, separators and errors', async () => {
    const root = path.join(tmp, 'repo');
    const pkg = path.join(root, 'packages', 'ui');
    fs.mkdirSync(path.join(root, 'turbo', 'generators'), { recursive: true });
    fs.mkdirSync(path.join(pkg, 'turbo', 'generators'), { recursive: true });
    fs.mkdirSync(path.join(root, 'packages', 'broken', 'turbo', 'generators'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), '{"name":"repo"}');
    fs.writeFileSync(
      path.join(root, 'turbo', 'generators', 'helpers.ts'),
      `export const kinds: string[] = ['a', 'b'];\nexport function describe(n: number): string { return 'n=' + n; }\n`,
    );
    fs.writeFileSync(
      path.join(root, 'turbo', 'generators', 'config.ts'),
      `import type { PlopTypes } from "@turbo/gen";
import { kinds, describe as d } from "./helpers.js";
import missing from "definitely-not-installed-pkg";
interface X { a: number }
export default function (plop: PlopTypes.NodePlopAPI): void {
  plop.setHelper("up", (s: string) => s.toUpperCase());
  plop.setActionType("custom", () => "ok");
  void missing;
  plop.setGenerator("thing", {
    description: d(1),
    prompts: [
      { type: "input", name: "name", message: "Name?", validate: (v: string) => !!v || "required" },
      { type: "list", name: "kind", message: () => "Kind?", choices: () => kinds, default: () => "b" },
      { type: "checkbox", name: "feat", message: "Features", choices: [{ name: "Lint", value: "lint", checked: true }, { type: "separator", line: "--" }, "test"] },
      { type: "list", name: "dyn", message: "Dyn", choices: (answers: any) => [answers.kind] },
      { type: "confirm", name: "maybe", message: "Maybe?", when: (a: any) => a.kind === "a" },
      { type: "number", name: "n", message: "N", default: 3 },
    ],
    actions: [],
  });
  plop.setGenerator("dynamic", { description: "dyn", prompts: async (inquirer: any) => ({}), actions: [] });
}
`,
    );
    fs.writeFileSync(
      path.join(pkg, 'turbo', 'generators', 'config.mjs'),
      `export default function (plop) { plop.setGenerator("story", { prompts: [{ name: "title", message: "Title" }], actions: [] }); }\n`,
    );
    fs.writeFileSync(path.join(root, 'packages', 'broken', 'turbo', 'generators', 'config.js'), `module.exports = function () { throw new Error("boom"); };\n`);

    const sources = collectSources(path.join(root, 'turbo', 'generators', 'config.ts'), root);
    expect(Object.keys(sources).map((f) => path.basename(f)).sort()).toEqual(['config.ts', 'helpers.ts']);

    const res = await discoverGenerators({
      root,
      packages: [
        { name: '@repo/ui', absPath: pkg, isRoot: false },
        { name: 'broken', absPath: path.join(root, 'packages', 'broken'), isRoot: false },
      ],
      loaderPath: path.join(tmp, 'loader2.cjs'),
      node: { command: 'node' },
    });
    expect(res.errors.map((e) => [e.workspace, e.message.includes('boom')])).toEqual([['broken', true]]);
    expect(res.warnings.join('\n')).toContain('definitely-not-installed-pkg');
    expect(res.generators.map((g) => [g.id, g.runName])).toEqual([
      ['root/thing', 'thing'],
      ['root/dynamic', 'dynamic'],
      ['@repo/ui/story', 'story'],
    ]);
    const thing = res.generators[0];
    expect(thing.description).toBe('n=1');
    const [name, kind, feat, dyn, maybe, n] = thing.prompts;
    expect(name).toMatchObject({ type: 'input', message: 'Name?', hasValidate: true });
    expect(kind).toMatchObject({ message: 'Kind?', default: 'b' });
    expect(kind.choices?.map((c) => c.value)).toEqual(['a', 'b']);
    expect(feat.choices?.map((c) => [c.name, !!c.separator, !!c.checked])).toEqual([
      ['Lint', false, true],
      ['--', true, false],
      ['test', false, false],
    ]);
    expect(dyn.dynamicChoices).toBe(true);
    expect(maybe.conditional).toBe(true);
    expect(n).toMatchObject({ type: 'number', default: 3 });
    expect(res.generators[1].dynamicPrompts).toBe(true);
    expect(res.generators[2].prompts[0]).toMatchObject({ name: 'title', type: 'input', message: 'Title' });

    const args = buildCustomArgs(thing, { name: 'Btn', kind: 0, feat: [0, 2], dyn: undefined, maybe: true, n: 5 });
    expect(args.args).toEqual(['gen', 'thing', '--args', 'Btn', 'a', 'lint,test', '_', '_', '5']);
  }, 60_000);
});

describe('generate webview state helpers', () => {
  it('infers workspace type from folder and computes relative/joined paths', () => {
    expect(inferTypeFromFolder('apps/web')).toBe('app');
    expect(inferTypeFromFolder('app')).toBe('app');
    expect(inferTypeFromFolder('packages/ui')).toBe('package');
    expect(inferTypeFromFolder('libs/core')).toBe('package');
    expect(inferTypeFromFolder('tools/scripts')).toBeUndefined();
    expect(relativeTo('/repo', '/repo/apps/web')).toBe('apps/web');
    expect(relativeTo('/repo', '/repo')).toBe('.');
    expect(relativeTo('', 'apps/web')).toBe('apps/web');
    expect(joinRoot('C:\\repo', 'apps/web/index.ts')).toBe('C:\\repo\\apps\\web\\index.ts');
    expect(joinRoot('/repo', 'apps/web/index.ts')).toBe('/repo/apps/web/index.ts');
  });

  it('validates workspace options and prompt fields', () => {
    const state = {
      loading: false,
      packages: [{ name: 'web', relativePath: 'apps/web', kind: 'app' as const, isRoot: false }],
      workspaceGlobs: ['apps/*', 'packages/*'],
    };
    expect(workspaceErrors({ name: 'web', type: 'app', method: 'empty', destination: 'apps/web' }, state)).toMatchObject({
      name: 'A package named "web" already exists',
      destination: 'A package already exists at this location',
    });
    expect(workspaceErrors({ name: 'new-pkg', type: 'package', method: 'copy', copySource: 'https://gitlab.com/a/b', destination: 'other/new-pkg' }, state)).toMatchObject({
      copySource: 'Only GitHub URLs are supported',
      destinationWarn: expect.stringContaining('Not matched by the workspace globs'),
    });

    const reqPrompt: PromptInfo = { name: 'component', type: 'input', message: 'Name?' };
    expect(promptFieldError(reqPrompt, '', false)).toBeUndefined();
    expect(promptFieldError(reqPrompt, '  ', true)).toBe('This value is required.');
    expect(promptFieldError(reqPrompt, 'Button', true)).toBeUndefined();
  });

  it('prefills path prompts from folder, picks default selection, and detects missing required prompts', () => {
    const gen: GeneratorInfo = {
      id: '@repo/ui/comp',
      name: 'comp',
      runName: 'comp',
      workspace: '@repo/ui',
      configPath: '/repo/packages/ui/turbo/generators/config.ts',
      configRelPath: 'packages/ui/turbo/generators/config.ts',
      destBasePath: '/repo/packages/ui',
      prompts: [
        { name: 'name', type: 'input', message: 'Name' },
        { name: 'dir', type: 'input', message: 'Dir' },
      ],
      dynamicPrompts: false,
      ambiguous: false,
    };
    const uiState = createGenUiState({
      loading: false,
      root: '/repo',
      folder: 'packages/ui/src/buttons',
      folderPackage: '@repo/ui',
      packages: [],
      workspaceGlobs: ['packages/*'],
      discovery: { configs: [], generators: [gen], errors: [], warnings: [] },
    });
    pickDefaultSelection(uiState);
    expect(uiState.selected).toBe('@repo/ui/comp');
    const a = answersFor(uiState, gen);
    expect(a.dir).toBe('src/buttons');
    expect(missingRequiredPrompts(gen, a).map((p) => p.name)).toEqual(['name']);

    const emptyState = createGenUiState({ loading: false, packages: [], workspaceGlobs: [] });
    pickDefaultSelection(emptyState);
    expect(emptyState.selected).toBe(WORKSPACE_ID);
  });
});
