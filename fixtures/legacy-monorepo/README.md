# legacy-monorepo (test fixture)

A tiny npm-workspaces Turborepo pinned to **turbo 1.13.x** with legacy configuration
(`pipeline`, `outputMode`, `dotEnv`/`globalDotEnv`, `$ENV` entries in `dependsOn`,
`experimentalUI`, unversioned `$schema`, a package-level `turbo.json`, no `packageManager`).

Used to exercise the Turbo Console "Migrate" wizard and the `@turbo/codemod` transforms.
Do not migrate this folder in place: copy it somewhere else first, e.g.

```sh
cp -r fixtures/legacy-monorepo /tmp/legacy && cd /tmp/legacy && git init && git add -A && git commit -m init && npm install
```
