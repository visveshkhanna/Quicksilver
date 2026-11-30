// Keywords that fit where the cursor is: statements at the start, then the
// clauses that may follow the one being written (FROM after SELECT, WHERE
// and JOIN after FROM, SET after UPDATE …). Generic SQL, with what each
// dialect adds (ILIKE and ON CONFLICT on Postgres, RETURNING on Postgres
// and SQLite).

import type { Completion } from '@codemirror/autocomplete'
import type { Token } from './sqlContext'

const kw = (label: string, boost: number, detail?: string): Completion => ({
  label,
  type: 'keyword',
  boost,
  detail,
  apply: /[(]$/.test(label) ? label : `${label} `,
})

/** Statements a script can start with, the commonest first. */
function starters(dialect: string): Completion[] {
  const list = [
    kw('SELECT', 9),
    kw('WITH', 6, 'a common table expression'),
    kw('INSERT INTO', 7),
    kw('UPDATE', 7),
    kw('DELETE FROM', 6),
    kw('EXPLAIN', 5),
    kw('CREATE TABLE', 4),
    kw('CREATE INDEX', 3),
    kw('CREATE VIEW', 3),
    kw('ALTER TABLE', 3),
    kw('DROP TABLE', 2),
    kw('BEGIN', 2),
    kw('COMMIT', 2),
    kw('ROLLBACK', 2),
  ]
  if (dialect === 'postgres') list.push(kw('TRUNCATE', 1), kw('SHOW', 1), kw('SET', 1))
  if (dialect === 'sqlite') list.push(kw('PRAGMA', 1), kw('VACUUM', 1))
  return list
}

/** The clause words that start a part of a statement, longest first. */
const CLAUSES: string[][] = [
  ['INSERT', 'INTO'],
  ['DELETE', 'FROM'],
  ['ORDER', 'BY'],
  ['GROUP', 'BY'],
  ['ON', 'CONFLICT'],
  ['SELECT'],
  ['FROM'],
  ['JOIN'],
  ['ON'],
  ['WHERE'],
  ['HAVING'],
  ['LIMIT'],
  ['OFFSET'],
  ['UPDATE'],
  ['SET'],
  ['VALUES'],
  ['RETURNING'],
  ['WITH'],
  ['UNION'],
]

const upper = (t: Token | undefined) => (t?.kind === 'word' ? t.text.toUpperCase() : '')

/** The clause the cursor is in: the last clause word at the top level. */
export function clauseOf(tokens: Token[]): string | null {
  let depth = 0
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i] as Token
    if (t.text === ')') depth++
    else if (t.text === '(') {
      if (depth === 0) {
        // Inside parentheses: a subquery reads as a statement of its own.
        return upper(tokens[i + 1]) === 'SELECT' ? clauseOf(tokens.slice(i + 1)) : 'PAREN'
      }
      depth--
    }
    if (depth > 0) continue
    for (const words of CLAUSES) {
      const at = i - words.length + 1
      if (at < 0) continue
      if (words.every((w, k) => upper(tokens[at + k]) === w)) return words.join(' ')
    }
  }
  return null
}

/**
 * Keywords for the cursor after `before` (the statement's tokens before the
 * word being typed).
 */
export function keywordOptions(before: Token[], dialect: string): Completion[] {
  if (before.length === 0) return starters(dialect)
  const pg = dialect === 'postgres'
  const returning = pg || dialect === 'sqlite'
  const tail = [kw('ORDER BY', 5), kw('LIMIT', 4)]
  switch (clauseOf(before)) {
    case 'SELECT':
      return [
        kw('FROM', 9),
        kw('DISTINCT', 4),
        kw('AS', 5),
        kw('CASE', 3),
        kw('count(', 3, 'aggregate'),
        kw('sum(', 3, 'aggregate'),
        kw('avg(', 2, 'aggregate'),
        kw('min(', 2, 'aggregate'),
        kw('max(', 2, 'aggregate'),
        kw('coalesce(', 2),
      ]
    case 'FROM':
    case 'JOIN':
      return [
        kw('WHERE', 9),
        kw('JOIN', 7),
        kw('LEFT JOIN', 7),
        kw('INNER JOIN', 6),
        kw('ON', 6),
        kw('AS', 4),
        kw('GROUP BY', 5),
        ...tail,
      ]
    case 'ON':
    case 'WHERE':
      return [
        kw('AND', 9),
        kw('OR', 8),
        kw('NOT', 5),
        kw('IN', 5),
        kw('IS NULL', 5),
        kw('IS NOT NULL', 5),
        kw('LIKE', 4),
        ...(pg ? [kw('ILIKE', 4)] : []),
        kw('BETWEEN', 4),
        kw('EXISTS', 3),
        kw('GROUP BY', 5),
        ...tail,
        ...(returning ? [kw('RETURNING', 2)] : []),
      ]
    case 'GROUP BY':
      return [kw('HAVING', 8), ...tail]
    case 'HAVING':
      return [kw('AND', 8), kw('OR', 7), ...tail]
    case 'ORDER BY':
      return [kw('DESC', 9), kw('ASC', 8), kw('NULLS LAST', 5), kw('NULLS FIRST', 4), kw('LIMIT', 7)]
    case 'LIMIT':
      return [kw('OFFSET', 9)]
    case 'UPDATE':
      return [kw('SET', 9)]
    case 'SET':
      return [kw('WHERE', 9), ...(returning ? [kw('RETURNING', 4)] : [])]
    case 'INSERT INTO':
      return [kw('VALUES', 9), kw('SELECT', 7), kw('DEFAULT VALUES', 3)]
    case 'VALUES':
      return [...(returning ? [kw('RETURNING', 6), kw('ON CONFLICT', 5)] : [])]
    case 'ON CONFLICT':
      return [kw('DO NOTHING', 8), kw('DO UPDATE SET', 8)]
    case 'DELETE FROM':
      return [kw('WHERE', 9), ...(returning ? [kw('RETURNING', 4)] : [])]
    case 'WITH':
      return [kw('AS', 8), kw('SELECT', 6)]
    case 'UNION':
      return [kw('ALL', 7), kw('SELECT', 8)]
    default:
      return []
  }
}
