// Installs the site's own npm dependencies when they are missing.
//
// apps/docs is a standalone npm project, outside the repository's pnpm
// workspace. A host that installs the workspace by itself (Cloudflare Workers
// Builds sees the root pnpm-lock.yaml and runs `pnpm install`) never installs
// these, so the build would fail on `next: not found`. With them present
// (local work, CI after `npm ci`) this does nothing.

import { execSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
if (!existsSync(join(root, 'node_modules', 'next', 'package.json'))) {
  console.log('apps/docs: installing its npm dependencies (npm ci)')
  execSync('npm ci --no-audit --no-fund', { cwd: root, stdio: 'inherit' })
}
