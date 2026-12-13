# Security Policy

## Supported Versions

Turbo Pilot is currently in preview (`0.1.x`). Security fixes are applied to the latest release on `main`.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately through [GitHub Security Advisories](https://github.com/siiron/turbo-pilot/security/advisories/new). Include as much detail as you can:

- Affected version and editor (VS Code, Cursor, etc.)
- Steps to reproduce or proof of concept
- Potential impact

You can expect an initial acknowledgement within a few days and updates as a fix is prepared.

## Security Model Notes

- Turbo Pilot runs local CLI commands (`turbo`, your package manager, and `@turbo/codemod` when you invoke the Migrate UI) in the active workspace.
- Turbo Pilot collects no telemetry.
- Remote cache tokens are never displayed, logged, or transmitted by the extension.
