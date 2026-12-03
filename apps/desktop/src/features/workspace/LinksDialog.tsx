// The joins Quicksilver remembers between a linked query's sources.

import { Icon } from '../../app/icons'
import { Modal } from '../../app/ui'
import { closeDialog, useApp } from '../../state/app'
import { forgetLink, linksAmong, useLinks } from '../../state/links'

export function LinksDialog({ tabId }: { tabId: string }) {
  const sources = useApp((s) => s.tabs.find((t) => t.id === tabId)?.linked ?? null)
  const links = useLinks((s) => s.links)
  const among = sources ? linksAmong(links, sources) : []
  return (
    <Modal
      title="Links"
      description="Columns of different databases that hold the same values. They come back as JOIN … ON conditions in completion, and agents see them."
      onClose={closeDialog}
      width={620}
    >
      <div className="px-4 pb-4">
        {among.length === 0 ? (
          <p className="m-0 text-muted">
            None between these sources yet. Join two of them in a query and run it: Quicksilver offers to
            remember the join.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {among.map(({ link, from, to }) => (
              <li key={link.id} className="flex items-center gap-2 rounded border border-border px-2 py-1.5">
                <Icon name="link" className="size-3 shrink-0 text-accent" />
                <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
                  {from}.{link.from.schema}.{link.from.table}.{link.from.column} = {to}.{link.to.schema}.
                  {link.to.table}.{link.to.column}
                </span>
                <button
                  type="button"
                  onClick={() => void forgetLink(link.id)}
                  className="rounded px-1.5 py-0.5 text-[12px] text-muted hover:bg-raised hover:text-danger"
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}
