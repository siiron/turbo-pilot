// Source of the child-process script that loads generator configs with a fake Plop API.
// It is written to the extension's global storage and executed with `node <file>`; input (configs
// and pre-transpiled sources) arrives as JSON on stdin, the result is printed after RESULT_MARKER.

export const RESULT_MARKER = '__TURBO_CONSOLE_GENERATORS__';

export const LOADER_SCRIPT = String.raw`'use strict';
const Module = require('module');
const path = require('path');
const MARKER = ${JSON.stringify(RESULT_MARKER)};
const realExit = process.exit.bind(process);

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  let payload;
  try {
    payload = JSON.parse(input);
  } catch (e) {
    emit({ fatal: 'Invalid loader input: ' + e.message });
    return;
  }
  main(payload).then(emit, (e) => emit({ fatal: String((e && e.stack) || e) }));
});

function emit(obj) {
  process.stdout.write('\n' + MARKER + JSON.stringify(obj) + '\n', () => realExit(0));
}

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      t = setTimeout(() => reject(new Error(what + ' timed out after ' + ms + 'ms')), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

function makeStub() {
  const target = function () {};
  const stub = new Proxy(target, {
    get(_t, p) {
      if (p === '__esModule') return false;
      if (p === 'then') return undefined;
      if (p === Symbol.toPrimitive) return () => '';
      if (p === 'toString' || p === 'valueOf') return () => '';
      if (p === '__turboConsoleStub') return true;
      return stub;
    },
    apply() {
      return stub;
    },
    construct() {
      return stub;
    },
  });
  return stub;
}

function safeJson(v) {
  if (v === undefined) return undefined;
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : JSON.parse(s);
  } catch (e) {
    return String(v);
  }
}

function valueType(v) {
  const t = typeof v;
  return t === 'string' || t === 'number' || t === 'boolean' ? t : 'other';
}

// Answers object that throws when read: functions that don't depend on answers can be evaluated.
const DEPENDS = new Error('depends on answers');
const NO_ANSWERS = new Proxy({}, { get(_t, p) { if (typeof p === 'symbol' || p === 'then' || p === 'toJSON') return undefined; throw DEPENDS; }, has() { throw DEPENDS; }, ownKeys() { throw DEPENDS; } });

async function evaluate(v) {
  if (typeof v !== 'function') return { value: v };
  try {
    const r = await withTimeout(Promise.resolve(v.call({ async: () => () => {} }, NO_ANSWERS)), 3000, 'evaluation');
    return { value: r };
  } catch (e) {
    return { dynamic: true };
  }
}

function serChoice(c, index) {
  if (c === null || c === undefined) return null;
  if (typeof c === 'function' || (typeof c === 'object' && (c.type === 'separator' || c.__turboConsoleStub))) {
    return { name: (c && typeof c.line === 'string' && c.line.trim()) || '', value: null, valueType: 'other', separator: true, index };
  }
  if (typeof c !== 'object') return { name: String(c), value: c, valueType: valueType(c), index };
  const v = 'value' in c ? c.value : c.name;
  return {
    name: String(c.name !== undefined ? c.name : c.value !== undefined ? c.value : ''),
    value: safeJson(v),
    valueType: valueType(v),
    key: typeof c.key === 'string' ? c.key : undefined,
    checked: !!c.checked || undefined,
    disabled: !!c.disabled || undefined,
    index,
  };
}

async function serPrompt(p) {
  if (!p || typeof p !== 'object') return null;
  const out = { name: String(p.name || ''), type: typeof p.type === 'string' ? p.type : 'input' };
  const msg = await evaluate(p.message);
  out.message = typeof msg.value === 'string' && msg.value ? msg.value : out.name;
  if (p.default !== undefined) {
    const d = await evaluate(p.default);
    if (d.dynamic) out.dynamicDefault = true;
    else out.default = safeJson(d.value);
  }
  if (p.choices !== undefined) {
    const c = await evaluate(p.choices);
    if (c.dynamic || !Array.isArray(c.value)) out.dynamicChoices = true;
    else out.choices = c.value.map(serChoice).filter(Boolean);
  }
  if (typeof p.when === 'function') out.conditional = true;
  else if (p.when === false) out.hidden = true;
  if (typeof p.validate === 'function') out.hasValidate = true;
  if (typeof p.filter === 'function') out.hasFilter = true;
  if (typeof p.pageSize === 'number') out.pageSize = p.pageSize;
  return out;
}

function makePlop(cfg) {
  const generators = new Map();
  const helpers = {};
  const partials = {};
  const plop = {
    setGenerator(name, config) {
      generators.set(String(name), config || {});
      return config;
    },
    getGenerator(name) {
      const g = generators.get(name);
      return g ? Object.assign({ name }, g, { runPrompts: async () => ({}), runActions: async () => ({ changes: [], failures: [] }) }) : undefined;
    },
    getGeneratorList() {
      return [...generators.keys()].map((name) => ({ name, description: generators.get(name).description || '' }));
    },
    setHelper(n, fn) { helpers[n] = fn; },
    getHelper(n) { return helpers[n]; },
    getHelperList() { return Object.keys(helpers); },
    setPartial(n, s) { partials[n] = s; },
    getPartial(n) { return partials[n]; },
    getPartialList() { return Object.keys(partials); },
    setActionType() {},
    getActionType() { return undefined; },
    getActionTypeList() { return []; },
    setPrompt() {},
    setWelcomeMessage() {},
    setDefaultInclude() {},
    getDefaultInclude() { return {}; },
    setPlopfilePath() {},
    getPlopfilePath() { return path.dirname(cfg.configPath); },
    getDestBasePath() { return cfg.destBasePath; },
    renderString(s) { return s; },
    load() { return Promise.resolve(); },
    inquirer: makeStub(),
    handlebars: makeStub(),
  };
  plop.__generators = generators;
  return new Proxy(plop, {
    get(t, p) {
      if (p in t) return t[p];
      if (typeof p === 'symbol') return undefined;
      return () => undefined;
    },
  });
}

async function main({ root, configs, sources }) {
  const warnings = [];
  const norm = (p) => path.resolve(p).toLowerCase();
  const src = new Map(Object.entries(sources || {}).map(([k, v]) => [norm(k), v]));
  try { process.chdir(root); } catch (e) { /* ignore */ }
  process.exit = (code) => { throw new Error('Generator config called process.exit(' + code + ')'); };

  for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.jsx', '.js', '.mjs', '.cjs']) {
    const orig = Module._extensions[ext] || Module._extensions['.js'];
    Module._extensions[ext] = function (module, filename) {
      const code = src.get(norm(filename));
      if (code !== undefined) return module._compile(code, filename);
      return orig.call(this, module, filename);
    };
  }

  const FAKE = new Set(['@turbo/gen', 'node-plop', 'plop']);
  const fakeGen = { __esModule: true, default: makeStub(), PlopTypes: {} };
  const rootRequire = Module.createRequire(path.join(root, 'package.json'));
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (FAKE.has(request) || request.startsWith('@turbo/gen/')) return fakeGen;
    try {
      return origLoad.apply(this, arguments);
    } catch (e) {
      const bare = !request.startsWith('.') && !path.isAbsolute(request) && !request.startsWith('node:');
      if (!bare || (e && e.code !== 'MODULE_NOT_FOUND' && e.code !== 'ERR_REQUIRE_ESM')) throw e;
      try {
        return rootRequire(request);
      } catch (e2) {
        warnings.push('Module "' + request + '" could not be loaded (' + ((e && e.code) || 'error') + '); a stub was used.');
        return makeStub();
      }
    }
  };

  const results = [];
  for (const cfg of configs) {
    const res = { configPath: cfg.configPath, workspace: cfg.workspace, destBasePath: cfg.destBasePath, generators: [] };
    try {
      const mod = require(cfg.configPath);
      const fn = typeof mod === 'function' ? mod : mod && typeof mod.default === 'function' ? mod.default : null;
      if (!fn) throw new Error('The config must export a function, e.g. "export default function generator(plop) { … }".');
      const plop = makePlop(cfg);
      await withTimeout(Promise.resolve(fn(plop)), 15000, 'Loading the config');
      for (const [name, g] of plop.__generators) {
        const gen = { name, description: typeof g.description === 'string' ? g.description : undefined, prompts: [] };
        if (typeof g.prompts === 'function') gen.dynamicPrompts = true;
        else if (Array.isArray(g.prompts)) {
          for (const p of g.prompts) {
            const sp = await serPrompt(p);
            if (sp) gen.prompts.push(sp);
          }
        }
        res.generators.push(gen);
      }
    } catch (e) {
      res.error = String((e && (e.stack || e.message)) || e);
    }
    results.push(res);
  }
  return { results, warnings: [...new Set(warnings)] };
}
`;
