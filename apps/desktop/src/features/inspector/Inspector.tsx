import { useEffect } from 'react'
import { Icon } from '../../app/icons'
import { HoldHint, shortcutLabel } from '../../app/Kbd'
import { keysFor } from '../../keymap/keymap'
import { loadNode, type NodeRef, nodeKey, profileById, showSide, togglePanel, useApp } from '../../state/app'
import { ChatPanel } from '../chat/ChatPanel'
import { HistoryPanel } from '../history/HistoryPanel'
import { NotesSection } from '../notes/Notes'
import { LinkedRows } from './LinkedRows'

/** The right panel: the inspector or the history, picked by the tabs at its top. */
export function SidePanel() {
  const side = useApp((s) => s.side)
  const keys = useApp((s) => shortcutLabel(keysFor('toggle-inspector', s.overrides)))
  const historyKeys = useApp((s) => shortcutLabel(keysFor('show-history', s.overrides)))
  const chatKeys = useApp((s) => shortcutLabel(keysFor('show-chat', s.overrides)))
  const name = side === 'inspector' ? 'Inspector' : side === 'history' ? 'History' : 'Chat'
  return (
    <aside className="flex h-full flex-col bg-panel" aria-label={name}>
      <div className="flex h-8 shrink-0 items-center gap-0.5 border-b border-border pr-1.5 pl-1.5 text-[12px]">
        <div role="tablist" aria-label="Side panel" className="flex gap-0.5">
          <SideTab on={side === 'inspector'} onClick={() => showSide('inspector')}>
            Inspector
          </SideTab>
          <SideTab
            on={side === 'history'}
            onClick={() => showSide('history')}
            hint="show-history"
            title={historyKeys ? `History and favourites (${historyKeys})` : 'History and favourites'}
          >
            History
          </SideTab>
          <SideTab
            on={side === 'chat'}
            onClick={() => showSide('chat')}
            hint="show-chat"
            title={chatKeys ? `Chat with your agent (${chatKeys})` : 'Chat with your agent'}
          >
            Chat
          </SideTab>
        </div>
        <button
          type="button"
          aria-label={`Hide the ${side}`}
          title={keys ? `Hide the panel (${keys})` : 'Hide the panel'}
          onClick={() => togglePanel('inspector')}
          className="ml-auto rounded p-1 text-muted hover:bg-raised hover:text-fg"
        >
          <Icon name="close" className="size-3" />
        </button>
      </div>
      {side === 'inspector' ? <Inspector /> : side === 'history' ? <HistoryPanel /> : <ChatPanel />}
    </aside>
  )
}

function SideTab({
  on,
  onClick,
  title,
  hint,
  children,
}: {
  on: boolean
  onClick: () => void
  title?: string
  hint?: string
  children: string
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      title={title}
      onClick={onClick}
      className={`relative rounded px-2 py-0.5 ${on ? 'bg-raised font-semibold text-fg' : 'text-muted hover:text-fg'}`}
    >
      {children}
      {hint && <HoldHint id={hint} />}
    </button>
  )
}

/** The selected row in full, or the selected object's details. */
function Inspector() {
  const selection = useApp((s) => s.selection)
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {!selection && <p className="p-3 text-muted">Select a row or an object to see it here.</p>}
      {selection?.kind === 'row' && (
        <dl className="m-0 p-3">
          {selection.columns.map((c, i) => {
            const value = selection.row[i] ?? null
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: columns can share names
              <div key={i} className="mb-2.5">
                <dt className="flex gap-1.5 text-[11px] text-muted">
                  <span className="font-semibold text-fg">{c.name}</span>
                  {c.dbType}
                </dt>
                <dd
                  className={`m-0 font-mono text-[12px] whitespace-pre-wrap select-text ${
                    c.typeTag === 'json' || c.typeTag === 'bytes' ? 'break-all' : '[overflow-wrap:anywhere]'
                  }`}
                >
                  {value === null ? (
                    <span className="text-muted italic">NULL</span>
                  ) : value === '' ? (
                    <span className="text-muted italic">empty string</span>
                  ) : (
                    pretty(value, c.typeTag)
                  )}
                </dd>
              </div>
            )
          })}
        </dl>
      )}
      {selection?.kind === 'row' && <LinkedRows columns={selection.columns} row={selection.row} />}
      {selection?.kind === 'node' && <NodeDetails node={selection.node} />}
    </div>
  )
}

function pretty(value: string, tag: string): string {
  if (tag !== 'json') return value
  try {
    return JSON.stringify(JSON.parse(value), null, 2)
  } catch {
    return value
  }
}

function NodeDetails({ node }: { node: NodeRef }) {
  const profile = profileById(node.profileId)
  const loaded = useApp((s) => s.tree[nodeKey(node)])
  useEffect(() => {
    if (node.kind === 'object') void loadNode(node)
  }, [node])
  if (!profile) return null
  const rows: [string, string][] = []
  if (node.kind === 'connection') {
    rows.push(['Connection', profile.name], ['Engine', profile.engine])
    if (profile.path) rows.push(['File', profile.path])
    else
      rows.push(
        ['Host', `${profile.host ?? ''}${profile.port ? `:${profile.port}` : ''}`],
        ['User', profile.user ?? ''],
      )
    rows.push(['Mode', { readOnly: 'read-only', readWrite: 'read-write', full: 'full' }[profile.mode]])
    if (!profile.path) rows.push(['TLS', profile.sslMode])
  } else if (node.kind === 'database') {
    rows.push(['Database', node.database], ['Connection', profile.name])
  } else if (node.kind === 'schema') {
    rows.push(['Schema', node.schema], ['Database', node.database])
  } else if (node.kind === 'object') {
    rows.push(
      ['Name', node.object.name],
      ['Kind', node.object.kind],
      ['Schema', node.schema],
      ['Database', node.database],
    )
  } else {
    rows.push(['Schema', node.schema])
  }
  return (
    <div className="p-3">
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="m-0 truncate select-text" title={v}>
              {v}
            </dd>
          </div>
        ))}
      </dl>
      {(node.kind === 'connection' || node.kind === 'database' || node.kind === 'object') && (
        <NotesSection
          profileId={node.profileId}
          database={node.kind === 'connection' ? null : node.database}
          subject={node.kind === 'object' ? `${node.schema}.${node.object.name}` : null}
        />
      )}
      {node.kind === 'object' && loaded?.status === 'ready' && loaded.columns && (
        <section aria-label="Columns" className="mt-4">
          <h3 className="m-0 mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
            Columns <span className="font-normal">{loaded.columns.length}</span>
          </h3>
          {/* Name, then type: the type wraps below a long name, never the name mid-word. */}
          <ul className="m-0 list-none p-0 text-[12px]">
            {loaded.columns.map((c) => (
              <li key={c.name} className="border-t border-border/60 py-1.5 select-text">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                    {c.name}
                    {c.primaryKeyPosition !== null && (
                      <span className="ml-1.5 text-[10px] font-semibold text-accent">PK</span>
                    )}
                  </span>
                  <span className="text-muted">
                    {c.dbType}
                    {!c.nullable && (
                      <span className="ml-1.5 rounded bg-raised px-1 text-[10px] whitespace-nowrap">
                        not null
                      </span>
                    )}
                  </span>
                </div>
                {c.default !== null && (
                  <div className="truncate text-[11px] text-muted" title={`default ${c.default}`}>
                    default <span className="font-mono">{c.default}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
