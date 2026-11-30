# Security policy

Quicksilver holds the keys to your databases: it saves passwords, connects to servers over TLS, writes SQL on your behalf, runs an MCP server that AI agents call, and updates itself. Reports about any of these are taken seriously.

## Supported versions

Security fixes go into the latest release. Please upgrade first (About Quicksilver, then Check for updates), and check whether the problem still happens.

| Version | Supported |
|---|---|
| Latest release | Yes |
| Older releases | No |

## Reporting a vulnerability

**Do not open a public issue.** Report it privately through [GitHub's vulnerability reporting](https://github.com/visveshkhanna/Quicksilver/security/advisories/new), or by email to [visveshkhanna@gmail.com](mailto:visveshkhanna@gmail.com).

Please include:

- the Quicksilver version (About Quicksilver) and operating system;
- what an attacker can do, and what they need first (another local user, a malicious web page, a malicious database server, a malicious or prompt-injected AI agent);
- steps to reproduce it, or a proof of concept. Never send real credentials.

You can expect an acknowledgement within a few days, and a fix or a plan within two weeks for confirmed issues. Once a fix is released, the advisory is published with credit to you, unless you prefer otherwise.

## What is in scope

- **Saved passwords.** A password ends up anywhere but the encrypted password store (`passwords.json`, AES-256-GCM, with its key in `passwords.key`, both readable only by you): in `profiles.json`, a log, the UI, or an agent's answer.
- **Connection modes.** A read-only connection writes, or a read-write connection changes the schema without asking.
- **Generated SQL.** A statement Quicksilver writes (an edit, a filter, a create) does more than the review showed, gets past its gate, or changes a row it could not name exactly.
- **TLS.** A `sslmode` is weakened instead of honoured or refused: a certificate not checked when the mode says it is, or a connection falling back to plain text.
- **AI agents (MCP).**
  - The server can be reached from anything but this computer, or without its token (including from a web page, through DNS rebinding or a missing `Origin` check).
  - An agent sees a connection set to Off, writes on a connection that does not allow it, or gets a write run without your approval.
  - A rule turned off under **What agents may do** can still be used, or personal data is shown to an agent that was not allowed it.
- **Updates.** The app installs an update whose signature does not match Quicksilver's updater key, or the release files can be swapped without the [build provenance](https://github.com/visveshkhanna/Quicksilver/attestations) check noticing.

Bugs in database servers, or in the AI agents that connect to Quicksilver, are out of scope; please report them to those projects. Builds are not code-signed with an Apple or Microsoft certificate, which is known and documented.
