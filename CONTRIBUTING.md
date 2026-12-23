# Contributing to Prisme Concord

Thank you for helping build **Prisme Concord**!

## Core Principles

1. **License Compliance (`GPL-3.0-or-later`)**: All contributions are licensed under GNU GPL v3.0 or later, matching `third_party/concord`.
2. **Zero Personal Assets or Secrets**: Never commit personal proxy configs, subscription URLs, server IPs, device serials, private keys, API keys, or copyrighted/personal artwork. All UI/character customization belongs in external `.zip` Companion Packs ([`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)).
3. **Submodule & Vendor Discipline**:
   - Keep `third_party/concord` pinned to clean, reviewed upstream commits.
   - Keep `web/src/components/liquid-glass/` verbatim; apply visual tweaks via tokens, wrapper layouts, or sibling components.
4. **Trilingual Parity**: Keep user-facing UI strings aligned across `en`, `zh-CN`, and `ja` in `web/src/lib/i18n.tsx`, and keep `README.md`, `README.zh-CN.md`, and `README.ja.md` in sync for major feature changes.

## Commit Message Style

Use concise [Conventional Commits](https://www.conventionalcommits.org/):

- `feat(scope): ...` — new user-facing capability
- `fix(scope): ...` — bug fix or security hardening
- `docs(scope): ...` — documentation or README updates
- `ci: ...` — build scripts or GitHub Actions workflows
- `refactor(scope): ...` / `test(scope): ...` — internal improvements or tests

For unit tests that verify secret redaction or isolation, construct synthetic tokens dynamically rather than embedding raw secret-scanner patterns.

## Local Verification Checklist

Before opening a pull request, run the relevant verification gates:

```bash
python3 scripts/test_pack_cli.py
python3 scripts/check_rpc_schema.py
(cd web && npx tsc --noEmit && npm test && npm run build)
(cd android && ./gradlew testDebugUnitTest)
```
