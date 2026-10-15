// Builds the extension host bundle (dist/extension.js) and one browser bundle per
// webview entry (src/webviews/<name>/main.ts -> dist/webviews/<name>.js + .css).
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

const webviewDir = 'src/webviews';
const webviewEntries = fs.existsSync(webviewDir)
  ? fs
      .readdirSync(webviewDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== 'shared' && fs.existsSync(path.join(webviewDir, d.name, 'main.ts')))
      .map((d) => ({ in: path.join(webviewDir, d.name, 'main.ts'), out: d.name }))
  : [];

const common = {
  bundle: true,
  sourcemap: !production,
  minify: production,
  logLevel: 'info',
};

const contexts = [
  await esbuild.context({
    ...common,
    entryPoints: { extension: 'src/extension.ts', mcp: 'src/mcp/server.ts' },
    outdir: 'dist',
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['vscode'],
    mainFields: ['module', 'main'],
  }),
];

if (webviewEntries.length) {
  contexts.push(
    await esbuild.context({
      ...common,
      entryPoints: webviewEntries,
      outdir: 'dist/webviews',
      platform: 'browser',
      format: 'iife',
      target: 'es2022',
      loader: { '.svg': 'text', '.ttf': 'file', '.woff2': 'file' },
    }),
  );
}

// Codicons font + css for webviews
fs.mkdirSync('dist/codicons', { recursive: true });
for (const f of ['codicon.css', 'codicon.ttf']) {
  fs.copyFileSync(path.join('node_modules/@vscode/codicons/dist', f), path.join('dist/codicons', f));
}

if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
} else {
  await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
}
