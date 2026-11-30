# Quicksilver

A fast, keyboard-first database client for PostgreSQL and SQLite, on macOS,
Windows and Linux, that AI agents can use too, with you in control.

**[Download](https://github.com/visveshkhanna/Quicksilver/releases/latest)** ·
**[Website and docs](https://quicksilver.visvesh.dev)** ·
[Changelog](CHANGELOG.md)

- **A million rows that scroll like ten.** A canvas grid pages rows from Rust.
- **Every action on a key.** Switch database, find any table in any database,
  run any command, all from the keyboard; every shortcut rebindable.
- **Nothing changes until you have read it.** Edits collect in a draft; Rust
  writes every statement, checks it, shows it to you, and runs it in one
  transaction.
- **AI agents over MCP.** Claude Code, Cursor and other agents query your
  databases through Quicksilver: read-only unless you approve a change, and
  every query they run shows up live in the app.

Builds are not code-signed yet; see
[Installation](https://quicksilver.visvesh.dev/docs/installation) for opening
them the first time.

## Engines

PostgreSQL (and servers that speak its protocol, such as Redshift) and SQLite
today. Planned: MySQL, MariaDB, DuckDB, SQL Server, ClickHouse, MongoDB, Redis
(and Valkey), Snowflake and Turso.

## Building from source

You need [Rust](https://rustup.rs) (stable), Node.js 24 and pnpm 10. On Linux,
also install the system packages in
[`scripts/install-linux-deps.sh`](scripts/install-linux-deps.sh).

```sh
pnpm install
pnpm dev          # run the app with hot reload
pnpm build        # build installers into target/release/bundle
```

## Development databases

```sh
docker compose -f dev/compose.yaml up -d postgres   # or leave the name off for all
```

The connection details are in [AGENTS.md](AGENTS.md#development-databases).

## Licence

[Apache-2.0](LICENSE).
