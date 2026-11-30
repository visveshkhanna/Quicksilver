<!--
Thanks for the pull request! Please read CONTRIBUTING.md first:
https://github.com/visveshkhanna/Quicksilver/blob/main/CONTRIBUTING.md
-->

## What this changes

<!-- What does this change, and why? Link the issue it fixes, e.g. "Fixes #12". -->

## How it was tested

<!-- Tests added, and anything you ran by hand: the OS, the engine and its version, the steps. -->

## Checklist

- [ ] `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo test --workspace` pass
- [ ] `pnpm check` passes (Biome, TypeScript, tests, version check)
- [ ] New behaviour and fixed bugs have tests
- [ ] The [product rules](https://github.com/visveshkhanna/Quicksilver/blob/main/AGENTS.md#product-rules) still hold (generated SQL is gated, passwords never reach the UI, agents never write on their own)
- [ ] Generated TypeScript types (`apps/desktop/src/ipc/generated`) are committed with the Rust change
- [ ] User-facing changes have a `CHANGELOG.md` entry under `Unreleased` and updated docs in `apps/docs/content/docs`
- [ ] Each commit is one logical change with a clear message
