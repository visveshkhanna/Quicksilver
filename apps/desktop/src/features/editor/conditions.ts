// Completing conditions (WHERE, AND, OR, ON, HAVING): after a column, the
// operators its type allows; after an operator, values that fit: true and
// false, dates relative to now, and the values the column actually holds
// most often; after a whole condition, what can follow it.

// biome-ignore-all lint/suspicious/noTemplateCurlyInString: CodeMirror snippets mark their fields with ${}

import { type Completion, snippetCompletion } from '@codemirror/autocomplete'
import { clauseOf } from './keywords'
import { statementTokens, type Token } from './sqlContext'

/** A column as a condition names it: `name`, or `alias.name`. */
export type ColumnRef = { qualifier: string | null; name: string }

/** Where the cursor is in a condition. */
export type ConditionWant =
  | { kind: 'operator'; column: ColumnRef; from: number }
  | { kind: 'value'; column: ColumnRef; operator: string; from: number }
  | { kind: 'next'; from: number }

const isName = (t: Token | undefined): t is Token =>
  t !== undefined && (t.kind === 'word' || t.kind === 'quoted')
const word = (t: Token | undefined) => (t?.kind === 'word' ? t.text.toUpperCase() : null)

/** Words a condition starts after. */
const STARTS = new Set(['WHERE', 'AND', 'OR', 'NOT', 'ON', 'HAVING', 'WHEN'])
/** Words that are operators, never column names. */
const OPERATOR_WORDS = new Set(['LIKE', 'ILIKE', 'IN', 'IS', 'BETWEEN', 'NOT', 'AND', 'OR'])
/** Values that end a condition. */
const VALUE_WORDS = new Set(['TRUE', 'FALSE', 'NULL'])

/** The column reference ending at `end` (exclusive) in `t`, and where it starts. */
function columnBefore(t: Token[], end: number): { column: ColumnRef; start: number } | null {
  const last = t[end - 1]
  if (!isName(last) || (last.kind === 'word' && OPERATOR_WORDS.has(last.text.toUpperCase()))) return null
  if (t[end - 2]?.text === '.' && isName(t[end - 3])) {
    return { column: { qualifier: (t[end - 3] as Token).text, name: last.text }, start: end - 3 }
  }
  return { column: { qualifier: null, name: last.text }, start: end - 1 }
}

/** Whether a condition may start right after index `i` (exclusive) in `t`. */
function startsAfter(t: Token[], i: number): boolean {
  const prev = t[i - 1]
  return prev === undefined || prev.text === '(' || STARTS.has(word(prev) ?? '')
}

/** The operator ending at `end` in `t`: its text and where it starts. */
function operatorBefore(t: Token[], end: number): { operator: string; start: number } | null {
  const last = t[end - 1]
  const prev = t[end - 2]
  if (!last) return null
  if (last.kind === 'punct') {
    if (last.text === '=' && prev?.kind === 'punct' && /[<>!]/.test(prev.text) && prev.end === last.start) {
      return { operator: prev.text + last.text, start: end - 2 }
    }
    if (last.text === '>' && prev?.text === '<' && prev.end === last.start)
      return { operator: '<>', start: end - 2 }
    if (/^[=<>]$/.test(last.text)) return { operator: last.text, start: end - 1 }
    return null
  }
  const w = word(last)
  if (w === 'LIKE' || w === 'ILIKE' || w === 'BETWEEN' || w === 'IS') {
    return word(prev) === 'NOT' ? { operator: `NOT ${w}`, start: end - 2 } : { operator: w, start: end - 1 }
  }
  if (w === 'NOT' && word(prev) === 'IS') return { operator: 'IS NOT', start: end - 2 }
  return null
}

/**
 * What the cursor at `cursor` in `sql` is completing in a condition, or
 * `null` when it is not in one.
 */
export function conditionAt(sql: string, cursor: number): ConditionWant | null {
  const before = statementTokens(sql, cursor).filter((t) => t.end <= cursor)
  // The word, number or string being typed, if the cursor is at its end.
  let end = before.length
  let from = cursor
  const typing = before[end - 1]
  if (typing && typing.end === cursor && typing.kind !== 'punct') {
    from = typing.start
    end--
  }

  // `col op ▮`, or `col IN (a, ▮`, or `col BETWEEN a AND ▮`.
  const op = operatorBefore(before, end)
  if (op) {
    const col = columnBefore(before, op.start)
    if (col && startsAfter(before, col.start))
      return { kind: 'value', column: col.column, operator: op.operator, from }
  }
  if (before[end - 1]?.text === '(' || before[end - 1]?.text === ',') {
    let i = end - 1
    let depth = 0
    for (; i >= 0; i--) {
      const text = (before[i] as Token).text
      if (text === ')') depth++
      else if (text === '(') {
        if (depth === 0) break
        depth--
      }
    }
    if (i > 0 && word(before[i - 1]) === 'IN') {
      const notIn = word(before[i - 2]) === 'NOT'
      const col = columnBefore(before, i - (notIn ? 2 : 1))
      if (col && startsAfter(before, col.start))
        return { kind: 'value', column: col.column, operator: 'IN', from }
    }
  }
  if (word(before[end - 1]) === 'AND' && end >= 4) {
    // `col BETWEEN a AND ▮`
    const between = operatorBefore(before, end - 2)
    if (between?.operator.endsWith('BETWEEN')) {
      const col = columnBefore(before, between.start)
      if (col && startsAfter(before, col.start))
        return { kind: 'value', column: col.column, operator: 'BETWEEN', from }
    }
  }

  // `col ▮`: only once a space follows the name (or an operator word is typed).
  const col = columnBefore(before, end)
  const spaced = from !== cursor || (before[end - 1]?.end ?? cursor) < cursor
  if (col && spaced && startsAfter(before, col.start)) return { kind: 'operator', column: col.column, from }

  // `col op value ▮`: what may follow.
  const last = before[end - 1]
  const ended =
    last !== undefined &&
    last.end < cursor &&
    (last.kind === 'string' ||
      last.kind === 'number' ||
      VALUE_WORDS.has(word(last) ?? '') ||
      last.text === ')')
  const clause = clauseOf(before.slice(0, end))
  if (ended && end >= 3 && (clause === 'WHERE' || clause === 'ON' || clause === 'HAVING'))
    return { kind: 'next', from }
  return null
}

/** What a column's type is, for choosing operators and values. */
export type Category = 'number' | 'text' | 'boolean' | 'date' | 'json' | 'uuid' | 'array' | 'binary' | 'other'

export function categoryOf(dbType: string): Category {
  const t = dbType.toLowerCase()
  if (t.endsWith('[]') || t.startsWith('_') || t === 'array') return 'array'
  if (/^bool/.test(t)) return 'boolean'
  if (/(int|serial|numeric|decimal|real|double|float|money)/.test(t)) return 'number'
  if (/(timestamp|date|time|interval)/.test(t)) return 'date'
  if (/json/.test(t)) return 'json'
  if (t === 'uuid') return 'uuid'
  if (/(bytea|blob|binary)/.test(t)) return 'binary'
  if (/(char|text|clob|string|citext|name|enum)/.test(t) || t === '') return 'text'
  return 'other'
}

const op = (label: string, detail: string, boost = 0, template?: string): Completion =>
  template
    ? snippetCompletion(template, { label, detail, type: 'keyword', boost })
    : { label, detail, type: 'keyword', boost, apply: `${label} ` }

/** The operators that fit a column of `category`, the likeliest first. */
export function operatorOptions(category: Category, dialect: string, nullable: boolean): Completion[] {
  const pg = dialect === 'postgres'
  const options: Completion[] = []
  switch (category) {
    case 'boolean':
      options.push(
        op('IS TRUE', 'is true', 9, 'IS TRUE'),
        op('IS FALSE', 'is false', 8, 'IS FALSE'),
        op('=', 'equals', 5),
      )
      break
    case 'number':
      options.push(
        op('=', 'equals', 9),
        op('>', 'greater than', 8),
        op('<', 'less than', 8),
        op('>=', 'at least', 7),
        op('<=', 'at most', 7),
        op('<>', 'not equal', 6),
        op('BETWEEN … AND …', 'a range', 5, 'BETWEEN ${low} AND ${high}'),
        op('IN (…)', 'one of', 4, 'IN (${})'),
      )
      break
    case 'date':
      options.push(
        op('>=', 'on or after', 9),
        op('<', 'before', 8),
        op('BETWEEN … AND …', 'a range', 7, 'BETWEEN ${from} AND ${to}'),
        op('=', 'exactly', 5),
        op('>', 'after', 5),
        op('<=', 'on or before', 5),
      )
      break
    case 'text':
      options.push(
        op('=', 'equals', 9),
        op(
          pg ? "ILIKE '%…%'" : "LIKE '%…%'",
          pg ? 'contains, any case' : 'contains',
          8,
          `${pg ? 'ILIKE' : 'LIKE'} '%\${}%'`,
        ),
        op("LIKE '…%'", 'starts with', 7, "LIKE '${}%'"),
        op('IN (…)', 'one of', 6, 'IN (${})'),
        op('<>', 'not equal', 5),
        op("NOT LIKE '%…%'", 'does not contain', 3, "NOT LIKE '%${}%'"),
      )
      break
    case 'uuid':
      options.push(op('=', 'equals', 9), op('IN (…)', 'one of', 6, 'IN (${})'), op('<>', 'not equal', 5))
      break
    case 'json':
      if (pg)
        options.push(
          op("->> 'key' = …", 'a field equals', 9, "->> '${key}' = '${value}'"),
          op('@> …', 'contains', 8, "@> '{${}}'"),
          op("? 'key'", 'has the key', 7, "? '${key}'"),
        )
      break
    case 'array':
      if (pg)
        options.push(
          op('@> ARRAY[…]', 'contains all', 9, '@> ARRAY[${}]'),
          op('&& ARRAY[…]', 'overlaps', 8, '&& ARRAY[${}]'),
        )
      break
    default:
      options.push(op('=', 'equals', 9), op('<>', 'not equal', 5), op('IN (…)', 'one of', 4, 'IN (${})'))
  }
  options.push(
    op('IS NULL', 'no value', nullable ? 6 : -5, 'IS NULL'),
    op('IS NOT NULL', 'has a value', nullable ? 5 : -5, 'IS NOT NULL'),
  )
  return options
}

/** A SQL string literal. */
export const quoteLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`

/** Values that fit `category` after `operator`, besides the column's own. */
export function valueOptions(category: Category, operator: string, dialect: string): Completion[] {
  const pg = dialect === 'postgres'
  const value = (label: string, detail: string, boost = 0, template?: string): Completion =>
    template
      ? snippetCompletion(template, { label, detail, type: 'constant', boost })
      : { label, detail, type: 'constant', boost }
  if (operator === 'IS' || operator === 'IS NOT') {
    const list = [value('NULL', 'no value', 9)]
    if (category === 'boolean') list.push(value('TRUE', '', 8), value('FALSE', '', 8))
    return list
  }
  if (operator.endsWith('LIKE')) {
    return [
      value("'%…%'", 'contains', 9, "'%${}%'"),
      value("'…%'", 'starts with', 8, "'${}%'"),
      value("'%…'", 'ends with', 7, "'%${}'"),
    ]
  }
  switch (category) {
    case 'boolean':
      return [value('TRUE', '', 9), value('FALSE', '', 9)]
    case 'date':
      return pg
        ? [
            value('CURRENT_DATE', 'today', 9),
            value("now() - interval '7 days'", 'a week ago', 8),
            value("now() - interval '1 day'", 'a day ago', 8),
            value("date_trunc('month', now())", 'this month began', 7),
            value('now()', 'now', 6),
            value("'YYYY-MM-DD'", 'a date', 5, "'${YYYY-MM-DD}'"),
          ]
        : [
            value("date('now')", 'today', 9),
            value("datetime('now', '-7 days')", 'a week ago', 8),
            value("datetime('now', '-1 day')", 'a day ago', 8),
            value("date('now', 'start of month')", 'this month began', 7),
            value("datetime('now')", 'now', 6),
            value("'YYYY-MM-DD'", 'a date', 5, "'${YYYY-MM-DD}'"),
          ]
    default:
      return []
  }
}

/** Whether a column's own values are worth fetching to suggest. */
export const suggestsOwnValues = (category: Category) =>
  category === 'text' || category === 'number' || category === 'uuid' || category === 'other'

/** The column's own frequent values, written as SQL for its category. */
export function ownValueOptions(values: string[], category: Category): Completion[] {
  return values
    .filter((v) => v.length <= 120)
    .map((v, i) => ({
      label: category === 'number' ? v : quoteLiteral(v),
      detail: i === 0 ? 'most frequent' : undefined,
      type: 'text',
      boost: 10 - Math.min(i, 9) / 10,
    }))
}

/** What may follow a whole condition. */
export const NEXT_OPTIONS: Completion[] = [
  { label: 'AND', type: 'keyword', boost: 9, apply: 'AND ' },
  { label: 'OR', type: 'keyword', boost: 8, apply: 'OR ' },
  { label: 'ORDER BY', type: 'keyword', boost: 5, apply: 'ORDER BY ' },
  { label: 'LIMIT', type: 'keyword', boost: 4, apply: 'LIMIT ' },
]
