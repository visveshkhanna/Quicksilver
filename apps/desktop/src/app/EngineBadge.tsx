// Each engine's logo, from Simple Icons (CC0), in its own colour. A colour
// too pale for the light theme or too dark for the dark one is moved
// towards the page's contrast, so every logo stays visible on both.

import {
  type SimpleIcon,
  siClickhouse,
  siDuckdb,
  siMariadb,
  siMongodb,
  siMysql,
  siPostgresql,
  siRedis,
  siSnowflake,
  siSqlite,
  siTurso,
} from 'simple-icons'
import type { Engine } from '../ipc/types'
import { engineInfo } from '../lib/engines'

const LOGOS: Partial<Record<Engine, SimpleIcon>> = {
  postgres: siPostgresql,
  mysql: siMysql,
  mariadb: siMariadb,
  sqlite: siSqlite,
  duckdb: siDuckdb,
  clickhouse: siClickhouse,
  mongodb: siMongodb,
  redis: siRedis,
  snowflake: siSnowflake,
  turso: siTurso,
}

/** Engines with no logo in the set get two letters on a tile. */
const LETTERS: Partial<Record<Engine, [string, string]>> = {
  mssql: ['Ms', '#a91d22'],
}

function luminance(hex: string): number {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
}

/** The logo's colour for each theme: its own, unless it would vanish there. */
function tones(hex: string): { light: string; dark: string } {
  const l = luminance(hex)
  const own = `#${hex}`
  return {
    light: l > 0.55 ? `color-mix(in srgb, ${own} 55%, black)` : own,
    dark: l < 0.08 ? `color-mix(in srgb, ${own} 35%, white)` : own,
  }
}

/** The engine's logo; `color` puts the connection's marker on its corner. */
export function EngineBadge({ engine, color }: { engine: Engine; color?: string | null }) {
  const logo = LOGOS[engine]
  const name = engineInfo(engine).name
  const marker = color && (
    <span
      className="absolute -right-0.5 -bottom-0.5 size-[7px] rounded-full ring-2 ring-panel"
      style={{ background: color }}
    />
  )
  if (!logo) {
    const [letters, background] = LETTERS[engine] ?? ['Db', '#6b7280']
    return (
      <span
        aria-hidden
        title={name}
        className="relative grid size-4 shrink-0 place-items-center rounded-[4px] text-[8.5px] leading-none font-bold tracking-tight text-white"
        style={{ background }}
      >
        {letters}
        {marker}
      </span>
    )
  }
  const { light, dark } = tones(logo.hex)
  return (
    <span
      aria-hidden
      title={name}
      className="relative inline-flex size-4 shrink-0 items-center justify-center text-(--logo-light) dark:text-(--logo-dark)"
      style={{ '--logo-light': light, '--logo-dark': dark } as React.CSSProperties}
    >
      <svg viewBox="0 0 24 24" className="size-[15px]" fill="currentColor" role="img" aria-label={name}>
        <path d={logo.path} />
      </svg>
      {marker}
    </span>
  )
}
