---
title: Security Policy
description: "How to report a vulnerability in forge privately, and which versions receive a fix."
---

# Security policy

## Reporting a vulnerability

**Report it privately through [GitHub's vulnerability form](https://github.com/y-core/forge/security/advisories/new)**, never in a public issue or
discussion. You need a GitHub account.

Say which version you use, what an attacker gains and what they must already control. A failing test or a small Worker that shows the fault is the
fastest to act on. Remove real secrets and personal data first.

## Supported versions

**Only the latest [release](https://github.com/y-core/forge/releases) receives security fixes.** forge is pre-1.0 and has no maintenance branches,
so a fix ships in a new release that may also hold breaking changes. Read the **Breaking Changes** section of [`CHANGELOG.md`](CHANGELOG.md)
before you upgrade.
