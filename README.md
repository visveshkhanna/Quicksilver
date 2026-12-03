<div align="center">

<img src="apps/docs/public/brand/logo.svg" width="80" height="80" alt="">

# Quicksilver

**The database client that keeps up with your keyboard.**

A fast, native client for PostgreSQL and SQLite on macOS, Windows and Linux. A million rows that scroll like ten, every action on a key, every change shown to you before it runs, and AI agents that work through it in plain sight.

[![Release](https://img.shields.io/github/v/release/visveshkhanna/Quicksilver?color=3b6cf6&label=release)](https://github.com/visveshkhanna/Quicksilver/releases/latest)
[![CI](https://github.com/visveshkhanna/Quicksilver/actions/workflows/ci.yml/badge.svg)](https://github.com/visveshkhanna/Quicksilver/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-quicksilver.visvesh.dev-black)](https://quicksilver.visvesh.dev/docs)

**[Download](https://github.com/visveshkhanna/Quicksilver/releases/latest)** · [Website](https://quicksilver.visvesh.dev) · [Docs](https://quicksilver.visvesh.dev/docs) · [AI agents](https://quicksilver.visvesh.dev/docs/guides/ai-agents) · [Changelog](CHANGELOG.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.webp">
  <img alt="Quicksilver with a query in the editor, its rows in the grid and the selected row in the inspector" src=".github/assets/hero-light.webp">
</picture>

## Why Quicksilver

- **Fast with big results.** A canvas grid pages rows from Rust, so a million rows scroll like ten, and results too large for memory spill to disk.
- **One query across databases.** Join a PostgreSQL table with a SQLite file, or production with analytics, in a linked query: each database is read through a read-only connection and sent only the columns and filters it needs.
- **Keyboard first.** `⌘K` switches database from any connection, `⌘P` finds any table in any database, `⌘⇧P` runs any command. Hold `⌘` to see every button's shortcut, and rebind any of them.
- **Nothing changes until you have read it.** Edits collect in a draft. Rust writes every statement, checks it against the catalog, shows it to you, and runs it in one transaction.
- **AI agents, with you in control.** Claude Code, Cursor and other agents query your databases through Quicksilver's built-in MCP server: read-only unless you approve a change, and every query they run shows up live in the app.
- **Private.** Saved passwords are AES-256-GCM encrypted in a file only you can read, and there is no telemetry.

## Install

Download the latest release for your platform:

| Platform | Download |
| --- | --- |
| **macOS** 11+ (Apple silicon and Intel) | `.dmg` |
| **Windows** x64 | `.exe` installer or `.msi` |
| **Linux** x64 and arm64 | AppImage, `.deb` or `.rpm` |

**[→ Latest release on GitHub](https://github.com/visveshkhanna/Quicksilver/releases/latest)**

Builds are not code-signed yet, so your OS asks once before opening them. [Installation](https://quicksilver.visvesh.dev/docs/installation) says what to click. After that, Quicksilver updates itself: updates are signed with the project's own key, and nothing installs without your say.

## AI agents over MCP

Quicksilver has an MCP server built in. Turn it on under **Agents** in the title bar, choose what agents may do on each connection, and copy the setup for your agent: Claude Code, Cursor, VS Code, Windsurf, Codex, Gemini CLI, Claude Desktop, or any other MCP client.

```sh
claude mcp add --transport http quicksilver http://127.0.0.1:47817/c/claude-code/mcp \
  --header "Authorization: Bearer <your token>"
```

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/agent-live-dark.webp">
        <img alt="An agent's query shown live in a tab of its own, with its full result" src=".github/assets/agent-live-light.webp">
      </picture>
      <p align="center"><sub><b>Every agent query, live</b>, in a tab of its own, with its full result</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/agent-approval-dark.webp">
        <img alt="An agent proposing a CREATE INDEX, waiting for Approve or Decline" src=".github/assets/agent-approval-light.webp">
      </picture>
      <p align="center"><sub><b>Writes only with your yes</b>: every statement, and why</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/agents-dark.webp">
        <img alt="The AI agents settings: access per connection and rules for what agents may do" src=".github/assets/agents-light.webp">
      </picture>
      <p align="center"><sub><b>Per connection</b>: Off, Read, Ask for writes, or Allow anything</sub></p>
    </td>
    <td width="50%" valign="top">
      <ul>
        <li><b>Off until you allow it.</b> Agents see only the connections you open to them.</li>
        <li><b>Read-only, enforced by the database.</b> Agent reads run on a session the database itself keeps read-only.</li>
        <li><b>Writes need approval.</b> An agent proposes; you read every statement and approve or decline.</li>
        <li><b>Personal data masked</b> (emails, phones, tokens) unless you allow it.</li>
        <li><b>Fifteen tools</b>: connections, table search, describe, related tables, queries (across databases too), explain, show in the app, history, favourites, notes and proposed writes.</li>
        <li><b>Chat in the app</b> with your own Claude Code (<code>⌘L</code>), through the same tools, and notes it learns for you to keep.</li>
        <li><b>You know who is calling.</b> Each agent gets its own address, and the app lists every one that connected.</li>
      </ul>
    </td>
  </tr>
</table>

## Everything in reach

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/goto-dark.webp">
        <img alt="Go to any table, in any database, by name" src=".github/assets/goto-light.webp">
      </picture>
      <p align="center"><sub><b>⌘P</b>: any table in any database, three keys away</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/completion-dark.webp">
        <img alt="Completion offering the operators that fit a timestamp column" src=".github/assets/completion-light.webp">
      </picture>
      <p align="center"><sub><b>Completion that knows SQL</b>: clauses, columns, joins, operators by type, frequent values</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/review-dark.webp">
        <img alt="The review dialog listing an UPDATE and a DELETE that run in one transaction" src=".github/assets/review-light.webp">
      </picture>
      <p align="center"><sub><b>Safe editing</b>: review the exact statements, then save in one transaction</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/history-dark.webp">
        <img alt="The History panel with a favourite pinned above today's runs" src=".github/assets/history-light.webp">
      </picture>
      <p align="center"><sub><b>History and favourites</b>, run from anywhere with ⌘⇧L</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset=".github/assets/designer-dark.webp">
        <img alt="The table designer with columns, an index and a check, and the SQL beside it" src=".github/assets/designer-light.webp">
      </picture>
      <p align="center"><sub><b>Table designer</b>, with the SQL beside it as you go</sub></p>
    </td>
    <td width="50%" valign="top">
      <ul>
        <li><b>Explain</b> as a tree with costs, <b>format</b> as one undo step, and the server's error underlined where it happened.</li>
        <li><b>Read-only, read-write or full</b> per connection, enforced by the connection itself.</li>
        <li><b>TLS</b> with libpq's <code>sslmode</code>, connection and JDBC URLs, passwords from a command (RDS auth tokens).</li>
        <li><b>Copy rows</b> as TSV, CSV, JSON or <code>INSERT</code> statements.</li>
        <li><b>Import</b> DBeaver's connections, folders and saved passwords in one step.</li>
        <li><b>Light, dark or the system's</b> appearance, both designed.</li>
      </ul>
    </td>
  </tr>
</table>

## Engines

**PostgreSQL** (and servers that speak its protocol, such as Redshift) and **SQLite** today. Planned: MySQL, MariaDB, DuckDB, SQL Server, ClickHouse, MongoDB, Redis (and Valkey), Snowflake and Turso.

## Building from source

You need [Rust](https://rustup.rs) (stable), Node.js 24 and pnpm 10. On Linux, also install the system packages in [`scripts/install-linux-deps.sh`](scripts/install-linux-deps.sh).

```sh
pnpm install
pnpm dev          # run the app with hot reload
pnpm build        # build installers into target/release/bundle
```

Development databases for every engine, with seed data:

```sh
docker compose -f dev/compose.yaml up -d postgres   # or leave the name off for all
```

The connection details, the architecture and the project's rules are in [AGENTS.md](AGENTS.md).

## Contributing

Bug reports, new engines, import sources and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), and see [AGENTS.md](AGENTS.md) for the architecture and the product rules every change keeps. Questions and ideas go in [Discussions](https://github.com/visveshkhanna/Quicksilver/discussions); security problems go to the [security policy](SECURITY.md), not an issue. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Licence

[Apache-2.0](LICENSE). Free and open source.
