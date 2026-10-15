// Launches a real VS Code instance with the extension and the sample monorepo,
// then runs test/e2e/suite/index.cjs inside the extension host.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionDevelopmentPath = path.resolve(here, '../..');
const extensionTestsPath = path.resolve(here, 'suite/index.cjs');
const workspace = path.resolve(extensionDevelopmentPath, 'fixtures/sample-monorepo');

try {
  await runTests({
    extensionDevelopmentPath,
    extensionTestsPath,
    launchArgs: [workspace, '--disable-extensions', '--skip-welcome', '--skip-release-notes'],
  });
} catch (err) {
  console.error('E2E tests failed', err);
  process.exit(1);
}
