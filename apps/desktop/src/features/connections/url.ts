// The connection form's URL, written from its fields. Reading a URL back
// into fields is Rust's job (`parse_url`); this only writes one for display,
// so the URL field always says what the other fields say. It never holds a
// password.

import type { ProfileFields } from '../../ipc/store'
import type { Engine } from '../../ipc/types'
import { engineInfo } from '../../lib/engines'

const SCHEMES: Partial<Record<Engine, string>> = {
  postgres: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
  duckdb: 'duckdb',
  mssql: 'sqlserver',
  clickhouse: 'clickhouse',
  mongodb: 'mongodb',
  redis: 'redis',
  snowflake: 'snowflake',
}

/** Percent-encodes what would end a URL part early, leaving `@` readable where it is safe. */
function part(text: string): string {
  return encodeURIComponent(text)
}

/** The URL for `fields`, or `''` when there is nothing to say yet. */
export function formatUrl(fields: ProfileFields): string {
  const scheme = SCHEMES[fields.engine] ?? fields.engine
  if (engineInfo(fields.engine).fileBased) {
    if (!fields.path) return ''
    return `${scheme}://${fileUrlPath(fields.path)}`
  }
  if (!fields.host && !fields.user && !fields.database) return ''
  const user = fields.user ? `${part(fields.user)}@` : ''
  const host = fields.host?.includes(':') ? `[${fields.host}]` : (fields.host ?? '')
  const port = fields.port ? `:${fields.port}` : ''
  const database = fields.database ? `/${part(fields.database)}` : ''
  const query = new URLSearchParams()
  if (fields.sslMode !== 'prefer') query.set('sslmode', fields.sslMode)
  if (fields.sslRootCert) query.set('sslrootcert', fields.sslRootCert)
  for (const [key, value] of Object.entries(fields.options)) query.set(key, value)
  const search = query.size > 0 ? `?${query.toString()}` : ''
  return `${scheme}://${user}${host}${port}${database}${search}`
}

/**
 * A file path as the part of a URL after `scheme://`, the way Rust reads it
 * back (`ConnectionConfig::from_url`):
 *
 * - `/tmp/a.db` → `/tmp/a.db`
 * - `C:\Users\a.db` → `/C:/Users/a.db`
 * - `\\server\share\a.db` (a Windows share) → `server/share/a.db`
 *
 * Spaces and other characters a URL cannot hold are percent-encoded.
 */
export function fileUrlPath(path: string): string {
  const encode = (p: string) => encodeURI(p).replace(/[?#]/g, encodeURIComponent)
  if (/^\\\\[^\\]/.test(path)) return encode(path.slice(2).replace(/\\/g, '/'))
  if (/^[A-Za-z]:([\\/]|$)/.test(path)) return `/${encode(path.replace(/\\/g, '/'))}`
  return encode(path.startsWith('/') ? path : `/${path}`)
}
