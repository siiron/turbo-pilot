// End-to-end check of the codemod toolkit against a COPY of fixtures/legacy-monorepo.
// Needs network (npm registry) and takes ~30s, so it only runs with TC_MIGRATE_IT=<scratch dir>:
//   TC_MIGRATE_IT=/tmp/tc-it npx vitest run test/unit/migrate.integration.test.ts
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CodemodToolkit, fetchTurboVersions, previewInSandbox, snapshotFiles } from '../../src/features/migrate/codemodToolkit';
import { mergeCatalog, migrationPlan } from '../../src/features/migrate/codemodCatalog';

const scratch = process.env.TC_MIGRATE_IT;
const fixture = path.resolve(__dirname, '../../fixtures/legacy-monorepo');

function copyFixture(dest: string) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(fixture, dest, { recursive: true, filter: (src) => !src.includes(`${path.sep}node_modules`) });
}

describe.skipIf(!scratch)('migrate toolkit (integration)', () => {
  it('lists live transforms, previews accurately in a sandbox and applies', { timeout: 600_000 }, async () => {
    const root = path.join(scratch!, 'legacy-it');
    copyFixture(root);
    const tk = new CodemodToolkit({ storageDir: path.join(scratch!, 'storage') });
    const { transforms } = await tk.list();
    expect(transforms.map((t) => t.name)).toContain('rename-pipeline');
    const versions = await fetchTurboVersions(root);
    expect(versions.latest).toBeTruthy();
    const plan = migrationPlan(mergeCatalog(transforms), '1.13.4', versions.latest!).map((p) => p.name);
    expect(plan).toContain('rename-pipeline');

    const before = await snapshotFiles(root);
    const preview = await previewInSandbox(tk, root, plan, { toVersion: versions.latest });
    // Sandbox only: real files untouched.
    expect(await snapshotFiles(root)).toEqual(before);
    const finalTurbo = JSON.parse(preview.final.get('turbo.json')!);
    expect(finalTurbo.tasks).toBeTruthy();
    expect(finalTurbo.pipeline).toBeUndefined();
    expect(preview.combined.map((c) => c.path)).toEqual(expect.arrayContaining(['turbo.json', 'packages/utils/turbo.json']));

    // Apply for real: result must equal the preview.
    const results = await tk.run(root, plan, { toVersion: versions.latest });
    expect(results.every((r) => !r.fatalError)).toBe(true);
    const after = await snapshotFiles(root);
    for (const c of preview.combined) expect(after.get(c.path)).toEqual(preview.final.get(c.path));
  });
});
