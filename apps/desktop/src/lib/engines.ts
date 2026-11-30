// What the backend says about each engine: its name, how it quotes, its
// schemas and what it can do. The UI asks here instead of branching on the
// engine, so a new engine is described once, in Rust (`EngineInfo::of`).

import type { Engine } from '../ipc/generated/Engine'
import type { EngineInfo } from '../ipc/generated/EngineInfo'

export type { EngineInfo }

let known = new Map<Engine, EngineInfo>()

/** Replaces the known engines with what the backend reported. */
export function setEngines(list: EngineInfo[]) {
  known = new Map(list.map((e) => [e.id, e]))
}

/** What is known about `engine`; a plain-SQL description if nothing was reported. */
export function engineInfo(engine: Engine): EngineInfo {
  return (
    known.get(engine) ?? {
      id: engine,
      name: engine,
      defaultPort: null,
      fileBased: false,
      available: false,
      highlight: 'standard',
      formatter: 'sql',
      quote: 'double',
      defaultSchema: null,
      implicitSchema: null,
      databases: true,
      schemas: false,
      transactionalDdl: false,
    }
  )
}

/** The engines this build can connect to, in the order the backend lists them. */
export function availableEngines(): EngineInfo[] {
  return [...known.values()].filter((e) => e.available)
}

/** Quotes an identifier for `engine`'s SQL. */
export function quoteIdent(name: string, engine: Engine): string {
  return engineInfo(engine).quote === 'backtick'
    ? `\`${name.replaceAll('`', '``')}\``
    : `"${name.replaceAll('"', '""')}"`
}

/** `schema.name` as written in `engine`'s SQL; the implicit schema is left out. */
export function qualifiedName(schema: string | null, name: string, engine: Engine): string {
  const implicit = engineInfo(engine).implicitSchema
  return schema && schema !== implicit
    ? `${quoteIdent(schema, engine)}.${quoteIdent(name, engine)}`
    : quoteIdent(name, engine)
}
