'use client';
import { Eye, FunctionSquare, Table2 } from 'lucide-react';
import { useEffect, useState } from 'react';

type Item = { schema: string; name: string; kind: 'table' | 'view' | 'function'; where: string };

/** What Mod+P finds for each query, in the order Quicksilver ranks it. */
const SCENES: { query: string; items: Item[] }[] = [
  {
    query: 'ord',
    items: [
      { schema: 'sales', name: 'orders', kind: 'table', where: 'prod / shop' },
      { schema: 'sales', name: 'order_lines', kind: 'table', where: 'prod / shop' },
      { schema: 'sales', name: 'recent_orders', kind: 'view', where: 'prod / shop' },
      { schema: 'archive', name: 'orders_2024', kind: 'table', where: 'prod / warehouse' },
    ],
  },
  {
    query: 'billing.inv',
    items: [
      { schema: 'billing', name: 'invoices', kind: 'table', where: 'prod / shop' },
      { schema: 'billing', name: 'invoice_items', kind: 'table', where: 'prod / shop' },
      { schema: 'billing', name: 'overdue_invoices', kind: 'view', where: 'prod / shop' },
    ],
  },
  {
    query: 'cust',
    items: [
      { schema: 'sales', name: 'customers', kind: 'table', where: 'prod / shop' },
      { schema: 'crm', name: 'customer_notes', kind: 'table', where: 'staging / crm' },
      { schema: 'sales', name: 'top_customers', kind: 'view', where: 'prod / shop' },
      { schema: 'public', name: 'merge_customers', kind: 'function', where: 'prod / shop' },
    ],
  },
];

const ICONS = { table: Table2, view: Eye, function: FunctionSquare };

/** The characters of `schema.name` the query matched. */
function marks(query: string, item: Item): Set<number> {
  const at = new Set<number>();
  const dot = query.lastIndexOf('.');
  const schemaPart = dot >= 0 ? query.slice(0, dot) : '';
  const namePart = dot >= 0 ? query.slice(dot + 1) : query;
  for (let i = 0; i < schemaPart.length; i++) at.add(i);
  if (dot >= 0) at.add(item.schema.length);
  const offset = item.schema.length + 1;
  const found = item.name.indexOf(namePart);
  if (namePart && found >= 0) for (let i = 0; i < namePart.length; i++) at.add(offset + found + i);
  return at;
}

export function PaletteDemo() {
  const [scene, setScene] = useState(0);
  const [typed, setTyped] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState(false);
  const current = SCENES[scene] ?? SCENES[0];
  const query = current.query.slice(0, typed);
  const done = typed >= current.query.length;

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setTyped(current.query.length);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    if (!done) timer = setTimeout(() => setTyped((t) => t + 1), 95 + Math.random() * 70);
    else if (cursor === 0 && !picked) timer = setTimeout(() => setCursor(1), 1100);
    else if (!picked) timer = setTimeout(() => setPicked(true), 700);
    else
      timer = setTimeout(() => {
        setPicked(false);
        setCursor(0);
        setTyped(0);
        setScene((s) => (s + 1) % SCENES.length);
      }, 900);
    return () => clearTimeout(timer);
  }, [done, cursor, picked, current.query.length]);

  // Before the query is typed, the list shows where it is heading.
  const items = current.items;
  return (
    <div className="relative mx-auto w-full max-w-xl min-w-0">
      <div className="absolute -inset-8 -z-10 rounded-[40px] bg-[radial-gradient(closest-side,var(--qs-glow),transparent)] blur-2xl" />
      <div className="overflow-hidden rounded-2xl border bg-fd-popover shadow-2xl shadow-black/20">
        <div className="flex items-center gap-3 border-b px-4 py-3.5">
          <span className="font-mono text-[15px]">
            {query}
            <span className="ml-px inline-block h-[1.1em] w-[2px] translate-y-[3px] animate-pulse bg-fd-primary" />
          </span>
          {!query && <span className="text-[15px] text-fd-muted-foreground">Table, view or function in any database…</span>}
        </div>
        <ul className="min-h-[220px] py-1.5">
          {items.map((item, i) => {
            const Icon = ICONS[item.kind];
            const full = `${item.schema}.${item.name}`;
            const hit = query.length >= 2 ? marks(query, item) : new Set<number>();
            const on = i === cursor;
            return (
              <li
                key={full}
                className={`flex items-center gap-3 px-4 py-2 text-sm transition-colors duration-200 ${on ? (picked ? 'bg-fd-primary/25' : 'bg-fd-primary/12') : ''}`}
              >
                <Icon className="size-4 shrink-0 text-fd-muted-foreground" />
                <span className="shrink-0 font-mono">
                  {[...full].map((ch, j) =>
                    hit.has(j) ? (
                      // biome-ignore lint/suspicious/noArrayIndexKey: characters are positional
                      <b key={j} className="font-semibold text-fd-primary">
                        {ch}
                      </b>
                    ) : (
                      // biome-ignore lint/suspicious/noArrayIndexKey: characters are positional
                      <span key={j}>{ch}</span>
                    ),
                  )}
                </span>
                <span className="truncate text-fd-muted-foreground">
                  {item.where} · {item.kind}
                </span>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-2 border-t px-4 py-2.5 text-xs text-fd-muted-foreground">
          <kbd className="keycap">↵</kbd> open and show in the navigator
          <span className="ml-auto">reading 12 databases in the background</span>
        </div>
      </div>
    </div>
  );
}
