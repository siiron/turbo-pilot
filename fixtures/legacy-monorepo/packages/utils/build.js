// Tiny cross-platform "build": copies src/*.js into dist/.
const fs = require('node:fs');
const path = require('node:path');
const out = path.join(__dirname, process.argv[2] || 'dist');
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(path.join(__dirname, 'src'))) {
  fs.copyFileSync(path.join(__dirname, 'src', f), path.join(out, f));
}
console.log(`built ${path.basename(__dirname)} -> ${path.relative(__dirname, out)}`);
