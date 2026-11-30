import { describe, expect, it } from 'vitest'
import { engineInfo, qualifiedName, quoteIdent } from './engines'

describe('engine descriptions', () => {
  it('quote and qualify names the way each engine writes them', () => {
    expect(quoteIdent('we"ird', 'postgres')).toBe('"we""ird"')
    expect(quoteIdent('we`ird', 'mysql')).toBe('`we``ird`')
    expect(qualifiedName('public', 'orders', 'postgres')).toBe('"public"."orders"')
    // SQLite's only schema is never written.
    expect(qualifiedName('main', 'orders', 'sqlite')).toBe('"orders"')
  })

  it('come from the backend', () => {
    expect(engineInfo('postgres')).toMatchObject({ available: true, defaultSchema: 'public', schemas: true })
    expect(engineInfo('sqlite')).toMatchObject({ fileBased: true, databases: false })
    expect(engineInfo('mysql').transactionalDdl).toBe(false)
  })
})
