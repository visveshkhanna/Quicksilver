import { describe, expect, it } from 'vitest'
import { compareRanked, rankObject } from './rank'

/** Names ranked for `query`, best first, all in one database. */
function ranked(query: string, names: [string, string, string?][]): string[] {
  return names
    .map(([schema, name, kind = 'table']) => ({ schema, name, kind, rank: rankObject(query, schema, name) }))
    .filter((x) => x.rank !== null)
    .sort((a, b) =>
      compareRanked(
        { rank: a.rank as never, near: 0, kind: a.kind, name: a.name },
        { rank: b.rank as never, near: 0, kind: b.kind, name: b.name },
      ),
    )
    .map((x) => `${x.schema}.${x.name}`)
}

describe('Mod+P ranking', () => {
  it('puts the exact name, then its start, then a word start, then anywhere, then fuzzy', () => {
    expect(
      ranked('order', [
        ['public', 'reorders'],
        ['public', 'recent_orders'],
        ['public', 'order_items'],
        ['sales', 'order'],
        ['public', 'o_r_d_e_r'],
        ['public', 'customerOrders'],
      ]),
    ).toEqual([
      'sales.order',
      'public.order_items',
      'public.recent_orders',
      'public.customerOrders',
      'public.reorders',
      'public.o_r_d_e_r',
    ])
  })

  it('narrows by schema with schema.name', () => {
    const names: [string, string][] = [
      ['public', 'orders'],
      ['sales', 'orders'],
      ['sales', 'order_lines'],
    ]
    expect(ranked('sales.ord', names)).toEqual(['sales.orders', 'sales.order_lines'])
    // `order_lines` still has the letters of `orders`, in a lower tier.
    expect(ranked('sa.orders', names)).toEqual(['sales.orders', 'sales.order_lines'])
    expect(ranked('pub.lines', names)).toEqual([])
    expect(ranked('sales.', names)).toEqual(['sales.orders', 'sales.order_lines'])
  })

  it('breaks ties by nearness, then tables before views, then shorter names', () => {
    const a = rankObject('ord', 'x', 'orders')
    const b = rankObject('ord', 'x', 'orders_v')
    if (!a || !b) throw new Error('no match')
    expect(
      compareRanked(
        { rank: a, near: 1, kind: 'table', name: 'orders' },
        { rank: a, near: 0, kind: 'table', name: 'orders' },
      ),
    ).toBeGreaterThan(0)
    expect(
      compareRanked(
        { rank: a, near: 0, kind: 'view', name: 'orders' },
        { rank: a, near: 0, kind: 'table', name: 'orders' },
      ),
    ).toBeGreaterThan(0)
    expect(
      compareRanked(
        { rank: b, near: 0, kind: 'table', name: 'orders_v' },
        { rank: a, near: 0, kind: 'table', name: 'orders' },
      ),
    ).toBeGreaterThan(0)
  })

  it('highlights in schema.name', () => {
    expect(rankObject('ord', 'sales', 'orders')?.positions).toEqual([6, 7, 8])
    expect(rankObject('sa.or', 'sales', 'orders')?.positions).toEqual([0, 1, 6, 7])
    expect(rankObject('zzz', 'sales', 'orders')).toBeNull()
  })
})
