// The Markdown agents write: paragraphs, headings, lists, tables, quotes,
// fenced code and inline code, bold, italics and links. Rendered as React
// elements, never as HTML, so nothing an agent writes can run or inject
// markup. Links show their address on hover and never navigate.

import { Fragment, type ReactNode } from 'react'

type Block =
  | { kind: 'code'; lang: string; text: string; open: boolean }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'quote'; text: string }
  | { kind: 'paragraph'; text: string }

/** Splits Markdown into blocks. An unclosed fence (still streaming) is open code. */
export function blocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const out: Block[] = []
  let i = 0
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim())
  while (i < lines.length) {
    const line = lines[i] as string
    const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(line)
    if (fence) {
      const marker = fence[1] as string
      const body: string[] = []
      i++
      while (i < lines.length && !(lines[i] as string).trim().startsWith(marker))
        body.push(lines[i++] as string)
      const open = i >= lines.length
      i++
      out.push({ kind: 'code', lang: (fence[2] ?? '').toLowerCase(), text: body.join('\n'), open })
      continue
    }
    if (line.trim() === '') {
      i++
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      out.push({ kind: 'heading', level: (heading[1] as string).length, text: heading[2] as string })
      i++
      continue
    }
    if (
      line.trim().startsWith('|') &&
      /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '') &&
      (lines[i + 1] ?? '').includes('-')
    ) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && (lines[i] as string).trim().startsWith('|'))
        rows.push(cells(lines[i++] as string))
      out.push({ kind: 'table', head, rows })
      continue
    }
    const bullet = /^\s*([-*+]|\d+[.)])\s+/
    if (bullet.test(line)) {
      const ordered = /^\s*\d/.test(line)
      const items: string[] = []
      while (i < lines.length && bullet.test(lines[i] as string)) {
        let item = (lines[i] as string).replace(bullet, '')
        i++
        // A wrapped item continues on indented lines.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i] as string) && !bullet.test(lines[i] as string)) {
          item += ` ${(lines[i] as string).trim()}`
          i++
        }
        items.push(item)
      }
      out.push({ kind: 'list', ordered, items })
      continue
    }
    if (line.startsWith('>')) {
      const quote: string[] = []
      while (i < lines.length && (lines[i] as string).startsWith('>'))
        quote.push((lines[i++] as string).replace(/^>\s?/, ''))
      out.push({ kind: 'quote', text: quote.join(' ') })
      continue
    }
    const paragraph: string[] = []
    while (
      i < lines.length &&
      (lines[i] as string).trim() !== '' &&
      !/^\s*(```|~~~|#{1,6}\s|>|\|)/.test(lines[i] as string) &&
      !bullet.test(lines[i] as string)
    ) {
      paragraph.push(lines[i++] as string)
    }
    out.push({ kind: 'paragraph', text: paragraph.join('\n') })
  }
  return out
}

/** Inline Markdown: `code`, **bold**, *italics* and [links](https://…). */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const pattern =
    /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g
  let last = 0
  let key = 0
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    const [, code, bold, bold2, em, label, href] = match
    if (code !== undefined) {
      out.push(
        <code key={key++} className="rounded bg-raised px-1 font-mono text-[0.92em]">
          {code}
        </code>,
      )
    } else if (bold !== undefined || bold2 !== undefined) {
      out.push(<strong key={key++}>{bold ?? bold2}</strong>)
    } else if (em !== undefined) {
      out.push(<em key={key++}>{em}</em>)
    } else if (label !== undefined && href !== undefined) {
      // Not a link: in the app's window it would navigate away.
      out.push(
        <span key={key++} title={href} className="text-accent underline decoration-dotted">
          {label}
        </span>,
      )
    }
    last = at + match[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/** Text with its line breaks kept. */
function lines(text: string): ReactNode {
  return text.split('\n').map((line, i, all) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
    <Fragment key={i}>
      {inline(line)}
      {i < all.length - 1 && <br />}
    </Fragment>
  ))
}

/** Renders Markdown; `code` draws fenced blocks (SQL gets its own actions). */
export function Markdown({
  source,
  code,
}: {
  source: string
  code: (block: { lang: string; text: string; open: boolean }) => ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 leading-relaxed">
      {blocks(source).map((block, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional
        <Fragment key={i}>{render(block, code)}</Fragment>
      ))}
    </div>
  )
}

function render(block: Block, code: (block: { lang: string; text: string; open: boolean }) => ReactNode) {
  switch (block.kind) {
    case 'code':
      return code(block)
    case 'heading':
      return <p className="m-0 font-semibold">{inline(block.text)}</p>
    case 'list': {
      const List = block.ordered ? 'ol' : 'ul'
      return (
        <List className={`m-0 flex flex-col gap-0.5 pl-5 ${block.ordered ? 'list-decimal' : 'list-disc'}`}>
          {block.items.map((item, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: items are positional
            <li key={j}>{inline(item)}</li>
          ))}
        </List>
      )
    }
    case 'table':
      return (
        <div className="overflow-x-auto rounded border border-border">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className="bg-raised">
                {block.head.map((h, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
                  <th key={j} className="border-b border-border px-2 py-1 text-left font-semibold">
                    {inline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
                <tr key={r} className="border-b border-border last:border-0">
                  {row.map((cell, c) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
                    <td key={c} className="px-2 py-1 align-top font-mono text-[11.5px]">
                      {inline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'quote':
      return (
        <blockquote className="m-0 border-l-2 border-border pl-2 text-muted">{inline(block.text)}</blockquote>
      )
    case 'paragraph':
      return <p className="m-0">{lines(block.text)}</p>
  }
}
