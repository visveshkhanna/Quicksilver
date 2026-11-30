// "Allow anything": agents run writes and schema changes without asking.
// Choosing it takes a second, deliberate click in a warning of its own.

import * as Dialog from '@radix-ui/react-dialog'
import { Icon } from '../../app/icons'
import { Button } from '../../app/ui'

/** The warning shown before a connection lets agents do anything. */
export function ConfirmFullAccess({
  name,
  onConfirm,
  onCancel,
}: {
  name: string
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-overlay" />
        <Dialog.Content
          role="alertdialog"
          className="fixed top-[22vh] left-1/2 z-[60] w-[min(460px,calc(100vw-32px))] -translate-x-1/2 rounded-lg border border-danger/50 bg-popover p-4 shadow-2xl outline-none"
          onOpenAutoFocus={(e) => {
            // Cancel, not the dangerous choice, has focus.
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
          }}
        >
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-danger/15 text-danger">
              <Icon name="warning" className="size-5" />
            </span>
            <div className="min-w-0">
              <Dialog.Title className="m-0 text-[14px] font-semibold">
                Let agents do anything on {name}?
              </Dialog.Title>
              <Dialog.Description className="m-0 mt-1.5 text-[12px] leading-relaxed text-muted">
                Agents will run any statement here without asking you first: inserts, updates, deletes, and
                schema changes like DROP TABLE. A mistaken or misled agent can destroy data. You still see
                every statement in Quicksilver, after it ran.
              </Dialog.Description>
              <p className="m-0 mt-2 text-[12px] leading-relaxed text-muted">
                Use this only on a database you can throw away, like a local development copy.
              </p>
            </div>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={onCancel} autoFocus>
              Cancel
            </Button>
            <Button kind="danger" onClick={onConfirm}>
              Allow anything
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
