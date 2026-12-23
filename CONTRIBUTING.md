# Contributing to Prisme Concord

Thank you for helping build **Prisme Concord**!

## Core Principles

1. **License Compliance (GPL-3.0)**: All contributions are licensed under GNU GPL v3.0.
2. **Zero Personal Assets or Secrets**: Never commit personal proxy configs, subscription URLs, server IPs, private keys, or copyrighted/personal artwork. All UI customization belongs in external Companion Packs (`docs/COMPANION_PACK_SPEC.md`).
3. **Submodule Discipline**: Keep `third_party/concord` pinned to reviewed upstream commits. Do not introduce local forks inside the submodule unless submitted upstream.
4. **Minimal Error Surface**: Prefer clear, explicit state transitions and verify builds (`cargo build`, `gradlew assembleDebug`, and `tsc --noEmit` when editing `web/`) before opening a PR.
