# Contributing to Quicksilver

Thanks for helping with Quicksilver. Bug reports, new engines, import sources, docs fixes and code are all welcome. This guide covers how to get set up, how to make a change, and what a pull request needs.

Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md). To report a security problem, follow the [security policy](SECURITY.md) instead of opening an issue.

[AGENTS.md](AGENTS.md) is the reference for how Quicksilver is built: its architecture, the **product rules** every change keeps, and the conventions. Read it before a larger change; this guide links into it rather than repeating it.

- [Finding something to do](#finding-something-to-do)
- [Setting up](#setting-up)
- [Making a change](#making-a-change)
- [Checklist for pull requests](#checklist-for-pull-requests)
- [Code style](#code-style)
- [Tests](#tests)
- [Documentation](#documentation)
- [Adding a database engine](#adding-a-database-engine)
- [Adding an import source](#adding-an-import-source)
- [Adding an MCP tool](#adding-an-mcp-tool)
- [Releases](#releases)

## Finding something to do

- Issues labelled [`good first issue`](https://github.com/visveshkhanna/Quicksilver/labels/good%20first%20issue) and [`help wanted`](https://github.com/visveshkhanna/Quicksilver/labels/help%20wanted) are a good start.
- A database engine on the [planned list](https://quicksilver.visvesh.dev/docs/reference/engines) is a larger, well-defined project: see [Adding a database engine](#adding-a-database-engine).
- Another client's connections to import, such as DataGrip or TablePlus: see [Adding an import source](#adding-an-import-source).

For anything larger than a small fix, open an issue or a [discussion](https://github.com/visveshkhanna/Quicksilver/discussions) first, so we can agree on the approach before you spend time on it.

## Setting up

You need [Rust](https://rustup.rs) (stable; `rust-toolchain.toml` picks the version), Node.js 24 and pnpm 10. On Linux, also install the system packages in [`scripts/install-linux-deps.sh`](scripts/install-linux-deps.sh).

```sh
git clone https://github.com/<you>/Quicksilver && cd Quicksilver
corepack enable
pnpm install
pnpm dev
```

| Command | What it does |
|---|---|
| `pnpm dev` | runs the app with hot reload. Development builds keep their data in a `dev/` folder of their own, so the Quicksilver you use day to day is not touched. |
| `pnpm check` | Biome, TypeScript, the UI tests and the version check. |
| `cargo test --workspace` | the Rust tests; no database needed. |
| `cargo test --workspace -- --ignored` | the live tests, against the development databases. |
| `pnpm tauri build` | installers in `target/release/bundle`. |

Development databases for every engine, with seed data:

```sh
docker compose -f dev/compose.yaml up -d postgres   # or leave the name off for all
```

Their URLs are in [AGENTS.md](AGENTS.md#development-databases).

### Layout

| Path | What it does |
|---|---|
| `apps/desktop/src` | the React UI: `features/`, `app/`, `state/`, `ipc/`, `keymap/` |
| `apps/desktop/src-tauri` | the Tauri shell: thin commands that call `qs-service` |
| `apps/docs` | the website and docs (a standalone npm project) |
| `crates/qs-mcp` | the MCP server agents use: tools, rules and safety |
| `crates/qs-service` | the one API the UI reaches: sessions, results, cancel |
| `crates/qs-io` | import and export |
| `crates/qs-store` | profiles, saved passwords, history, layout, catalog cache |
| `crates/qs-drivers` | one module per engine, behind cargo features |
| `crates/qs-net` | TLS, password commands |
| `crates/qs-sql` | statement splitting, generated SQL and the gates that check it |
| `crates/qs-core` | shared domain types, no I/O |

Dependencies only point down this list, and nothing below `src-tauri` depends on Tauri.

## Making a change

1. Fork the repository and create a branch from `main`, named after the change: `fix-tls-verify-full`, `engine-mysql`.
2. Make the change, with tests. Keep each commit to one logical change that builds and passes the tests on its own.
3. Add a line to the `Unreleased` section of [CHANGELOG.md](CHANGELOG.md) if users will notice the change, under `Added`, `Changed`, `Fixed` or `Removed`.
4. Update the [docs](#documentation) if behaviour, a shortcut or a setting changed.
5. Run the checks in the [checklist](#checklist-for-pull-requests), push, and open a pull request against `main`.

### Commit messages

- A subject line in the imperative, under about 72 characters, without a trailing period: `Honour sslmode=verify-full with a custom root certificate`.
- A body, after a blank line, that says why the change is needed and anything a reviewer would not see from the diff.
- One logical change per commit. Formatting-only changes go in their own commit.

## Checklist for pull requests

- [ ] `cargo fmt --all --check` passes.
- [ ] `cargo clippy --workspace --all-targets -- -D warnings` passes.
- [ ] `cargo test --workspace` passes.
- [ ] `pnpm check` passes (`pnpm biome check --write .` fixes most lint problems).
- [ ] New behaviour and fixed bugs have tests.
- [ ] The [product rules](AGENTS.md#product-rules) still hold.
- [ ] Generated TypeScript types in `apps/desktop/src/ipc/generated` are committed with the Rust change that produced them.
- [ ] User-facing changes have a `CHANGELOG.md` entry and updated docs.

## Code style

- **Rust:** edition 2024, `cargo fmt`, clippy clean with `-D warnings`, no `unwrap()` outside tests, and a doc comment on every public item.
- **TypeScript:** strict, formatted by Biome. Every keyboard shortcut is defined in `apps/desktop/src/keymap/keymap.ts` and nowhere else.
- **SQL Quicksilver writes** lives in `crates/qs-sql/src/edit.rs` and is checked by a gate in `crates/qs-sql/src/gate.rs`. Never loosen a gate to make a generator pass: fix the generator.
- **Words the user reads** (errors, buttons, docs) say what happened and what to do about it, in plain language.

## Tests

- **Rust** tests sit beside the code. Generated statements are snapshot-tested with [insta](https://insta.rs): after an intended change, review the diff, then accept it with `INSTA_UPDATE=always cargo test -p qs-sql`.
- **Live tests** are `#[ignore]`d and run against `dev/compose.yaml`. Every driver passes the shared checks in `crates/qs-drivers/tests/conformance.rs`.
- **UI** tests run in jsdom against a fake backend (`apps/desktop/src/test/backend.ts`). jsdom has no layout or canvas: drive the grid with the keyboard, and focus inputs rather than clicking them.

## Documentation

The website and docs live in `apps/docs`, built with [Fumadocs](https://fumadocs.dev). Pages are MDX files in `apps/docs/content/docs`.

```sh
cd apps/docs
npm ci
npm run dev            # http://localhost:3000
npm run build && npm run check-links
```

The changelog, keyboard shortcuts and engines pages are generated from the code on every build; never edit them by hand.

## Adding a database engine

1. Add a module to `crates/qs-drivers` behind a cargo feature, and an arm for it in the `Connection` enum (`crates/qs-drivers/src/lib.rs`), as `postgres` and `sqlite` have: connect, run with a row cap, cancel, and the catalog (databases, schemas, objects, columns, keys).
2. Make it pass the shared conformance checks in `crates/qs-drivers/tests/conformance.rs`, against a service in `dev/compose.yaml`.
3. Describe it in `qs-service` (`EngineInfo`): name, quoting, default schema and what it can do. The UI and the docs' engines page follow from that.
4. Give it a dialect in `qs-sql` if its SQL differs, with gate tests for every statement Quicksilver generates for it.

Driver types never leave `qs-drivers`: the rest of the app sees typed cells.

## Adding an import source

Each client Quicksilver imports from is a `Source` in `crates/qs-io/src/import.rs` with a module of its own, like `dbeaver.rs`: find the client's files on each OS, describe what is there without handing a password out (`scan`), and save the chosen connections through the store (`import`). Add the variant, the module, tests with sample files (never real passwords), and a section in the docs' import guide.

## Adding an MCP tool

Tools are described in `crates/qs-mcp/src/tools.rs` (`TOOLS`), each with the rule that allows it (`Rule` in `crates/qs-mcp/src/lib.rs`). A tool must respect a connection's agent access, run reads on a read-only session, send writes through the approval, and show what it runs in the app. Add a test in `crates/qs-mcp/src/tests.rs` and a row in the docs' agents guide.

## Releases

Maintainers release like this:

1. Set the version everywhere with `pnpm version:set X.Y.Z`, and move the `Unreleased` section of [CHANGELOG.md](CHANGELOG.md) under `## [X.Y.Z] - YYYY-MM-DD`. Commit both.
2. Tag the commit and push the tag: `git tag -a vX.Y.Z -m "Quicksilver X.Y.Z" && git push origin vX.Y.Z`.

The [release workflow](.github/workflows/release.yml) checks the version and the changelog agree with the tag, drafts the release, builds macOS (universal), Windows and Linux (x64, arm64), signs the update bundles, attests build provenance, and publishes only when every platform's files are attached. The website is deployed by Cloudflare Workers Builds from `main`.
