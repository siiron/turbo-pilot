---
name: prepare-release
description: Prepares a SemVer release of Turbo Pilot by reviewing changes since the last tag, updating package.json and CHANGELOG.md, running all local verification checks, and guiding the manual checklist before tagging. Use when preparing a new release version (e.g. 0.1.1 or 0.2.0).
disable-model-invocation: true
---

# Prepare Release

Prepare a clean, verified release of `siiron/turbo-pilot`. Pushing a `v*` tag triggers `.github/workflows/release.yml`, which publishes directly to Open VSX and VS Code Marketplace via OIDC and creates a GitHub Release.

## Release Checklist

Track progress through these steps:

```
- [ ] Verify clean main branch and inspect commits since last tag
- [ ] Confirm SemVer target version with the maintainer
- [ ] Update package.json, package-lock.json, and CHANGELOG.md
- [ ] Run full local verification suite
- [ ] Review relevant manual checks in docs/TESTING.md
- [ ] Open release PR to main and merge when CI is green
- [ ] Tag and push v<version> ONLY after explicit approval
```

## Step-by-Step Instructions

1. **Inspect current state**
   ```bash
   git checkout main && git pull --ff-only origin main
   git describe --tags --abbrev=0
   git log "$(git describe --tags --abbrev=0)"..HEAD --oneline
   ```
   Check `git status --short` and warn if untracked test artifacts exist inside `fixtures/`.

2. **Confirm target version**
   - Ask the maintainer to confirm the SemVer bump (`patch`, `minor`, or `major`) based on the commit list.
   - Remember `package.json` currently has `"preview": true`; confirm whether to keep or remove it when moving toward `1.0.0`.

3. **Update release metadata on a release branch**
   - Create branch `chore/release-v<version>`.
   - Update `"version"` in `package.json` and sync `package-lock.json` (`npm install --package-lock-only`).
   - Update `CHANGELOG.md` using [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format with today's date (`## [<version>] - YYYY-MM-DD`). Note that `release.yml` extracts release notes directly from the `## [<version>]` section.

4. **Run local verification**
   ```bash
   npm run typecheck
   npm run lint
   npm run check:dead-code
   npm test
   npm run build
   ```
   Optionally run `npm run package` to verify `.vsix` packaging locally (delete the temporary `.vsix` afterwards).

5. **Manual smoke check**
   - Refer to `docs/TESTING.md` and walk through the items relevant to what changed since the last release.

6. **PR first, tag second**
   - Open a PR (`chore: release v<version>`) against `main` and wait for both `ubuntu-latest` and `windows-latest` CI checks to pass.
   - After the PR is merged and local `main` is pulled, ask for explicit approval before running:
     ```bash
     git tag -a v<version> -m "Turbo Pilot <version>"
     git push origin v<version>
     ```
   - Monitor the resulting `release.yml` workflow run (`gh run list --repo siiron/turbo-pilot --workflow release.yml --limit 1`).
