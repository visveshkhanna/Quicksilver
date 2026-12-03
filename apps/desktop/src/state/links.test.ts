// What the joins of a linked query say about links between its sources.

import { describe, expect, it } from 'vitest'
import { crossSourceJoins, isLinked } from './links'

const sources = [
  { profileId: 'pg', database: 'app', alias: 'prod' },
  { profileId: 'lite', database: null, alias: 'crm' },
]

describe('crossSourceJoins', () => {
  it('finds equalities between two sources, by alias or table name', () => {
    const joins = crossSourceJoins(
      `select * from prod.public.users u
         join crm.main.accounts on accounts."user_id" = u.id
         join prod.public.orders o on o.user_id = u.id
        where u.id = 3`,
      sources,
    )
    expect(joins).toEqual([
      {
        from: { profileId: 'lite', database: null, schema: 'main', table: 'accounts', column: 'user_id' },
        to: { profileId: 'pg', database: 'app', schema: 'public', table: 'users', column: 'id' },
      },
    ])
    const [join] = joins
    if (!join) throw new Error('no join found')
    // Saved the other way round, it is still the same link.
    expect(isLinked([{ id: 1, from: join.to, to: join.from, createdMs: 1 }], join.from, join.to)).toBe(true)
  })
})
