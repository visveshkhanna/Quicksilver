'use client';
import { Check, Sparkles, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';

/** What the agent does, one step at a time, and what Quicksilver shows for it. */
const STEPS = [
  { call: 'list_connections()', result: '3 connections · prod-pg read-only' },
  { call: 'search_tables("orders")', result: 'sales.orders · sales.order_lines' },
  { call: 'describe_table("sales.orders")', result: '9 columns · 2 foreign keys' },
  {
    call: 'run_query("prod-pg", "SELECT date_trunc(\'hour\', placed_at) …")',
    result: '24 rows · 41 ms · shown in Quicksilver',
  },
  { call: 'explain_query(…)', result: 'Seq Scan on orders (cost=0..48211)' },
  { call: 'propose_write("CREATE INDEX orders_placed_at_idx …")', result: 'waiting for your approval…' },
];

const ROWS: [string, string, string][] = [
  ['2026-11-29 17:00', '1,284', '212 ms'],
  ['2026-11-29 18:00', '1,511', '846 ms'],
  ['2026-11-29 19:00', '1,630', '1,902 ms'],
  ['2026-11-29 20:00', '1,402', '2,310 ms'],
];

export function AgentDemo() {
  const [step, setStep] = useState(0);
  const [approved, setApproved] = useState(false);
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setStep(STEPS.length);
      return;
    }
    const timer = setInterval(() => {
      setStep((s) => {
        if (s >= STEPS.length + 3) {
          setApproved(false);
          return 0;
        }
        if (s === STEPS.length + 1) setApproved(true);
        return s + 1;
      });
    }, 1300);
    return () => clearInterval(timer);
  }, []);
  const shown = Math.min(step, STEPS.length);
  const ran = step >= 4;
  const asking = step >= STEPS.length;

  return (
    <div className="grid gap-4 lg:grid-cols-[0.95fr_1.05fr]">
      {/* The agent, in its own terminal. */}
      <div className="flex min-h-[28rem] flex-col overflow-hidden rounded-2xl border bg-[#0b0b0c] font-mono text-[12.5px] text-zinc-300 shadow-xl">
        <div className="flex items-center gap-1.5 border-b border-white/10 px-4 py-2.5">
          <span className="size-2.5 rounded-full bg-white/15" />
          <span className="size-2.5 rounded-full bg-white/15" />
          <span className="size-2.5 rounded-full bg-white/15" />
          <span className="ml-3 text-xs text-zinc-500">claude — ~/shop</span>
        </div>
        <div className="flex flex-1 flex-col gap-2.5 p-4">
          <p className="text-zinc-100">
            <span className="text-[#6b93ff]">›</span> Checkout got slow yesterday evening. Find out why, using Quicksilver.
          </p>
          {STEPS.slice(0, shown).map((s, i) => (
            <div key={s.call} className="animate-[fade-in_300ms_ease-out]">
              <p className="truncate">
                <span className="text-emerald-400">⏺</span> <span className="text-zinc-500">quicksilver ·</span>{' '}
                {s.call}
              </p>
              <p className={`truncate pl-4 ${i === STEPS.length - 1 && !approved ? 'text-amber-300' : 'text-zinc-500'}`}>
                ⎿ {i === STEPS.length - 1 && approved ? 'approved · ran in 1.2 s' : s.result}
              </p>
            </div>
          ))}
          {approved && (
            <p className="mt-1 text-zinc-100">
              The 18:00 deploy dropped the index on <span className="text-[#6b93ff]">placed_at</span>; it is back, and
              the hourly query is down to 38 ms.
            </p>
          )}
        </div>
      </div>

      {/* Quicksilver, watching. */}
      <div className="relative flex min-h-[28rem] flex-col overflow-hidden rounded-2xl border bg-fd-card shadow-xl">
        <div className="flex items-center gap-2 border-b px-3 py-2 text-xs">
          <span className="font-semibold">Quicksilver</span>
          <span className="text-fd-muted-foreground">prod-pg ▸ shop</span>
          <span className="ml-auto inline-flex items-center gap-1.5 text-fd-muted-foreground">
            <Sparkles className="size-3.5" /> Agents
            <span className="size-1.5 rounded-full bg-emerald-500" />
          </span>
        </div>
        <div className="flex items-end gap-1 border-b px-2 pt-1.5 text-xs">
          <span className="rounded-t-md px-3 py-1.5 text-fd-muted-foreground">Query 1</span>
          <span className="inline-flex items-center gap-1.5 rounded-t-md border-x border-t border-b-2 border-b-fd-primary bg-fd-background px-3 py-1.5 font-medium">
            <Sparkles className="size-3 text-fd-primary" /> Claude Code
            {ran && !approved && <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />}
          </span>
        </div>
        <pre className="m-0 border-b bg-fd-background px-4 py-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">
          <span className="text-fd-muted-foreground">-- Claude Code · 21:04:12 · Slow checkouts{'\n'}</span>
          <span className="text-fd-primary">SELECT</span> date_trunc(<span className="text-emerald-600 dark:text-emerald-400">'hour'</span>, placed_at),{' '}
          <span className="text-fd-primary">count</span>(*), …{'\n'}
          <span className="text-fd-primary">FROM</span> sales.orders <span className="text-fd-primary">WHERE</span> placed_at {'>'}{' '}
          now() - interval <span className="text-emerald-600 dark:text-emerald-400">'1 day'</span>
        </pre>
        <div className="flex-1 bg-fd-background font-mono text-[12px]">
          <div className="grid grid-cols-3 border-b px-4 py-1.5 text-fd-muted-foreground">
            <span>hour</span>
            <span>checkouts</span>
            <span>p95</span>
          </div>
          {ROWS.map((r, i) => (
            <div
              key={r[0]}
              className={`grid grid-cols-3 border-b border-dashed px-4 py-1.5 transition-opacity duration-500 ${ran ? 'opacity-100' : 'opacity-0'}`}
              style={{ transitionDelay: `${i * 80}ms` }}
            >
              <span>{r[0]}</span>
              <span>{r[1]}</span>
              <span className={i >= 2 ? 'text-red-500' : ''}>{r[2]}</span>
            </div>
          ))}
        </div>

        {/* The approval: nothing is written without it. */}
        <div
          className={`absolute inset-x-4 bottom-4 rounded-xl border bg-fd-popover p-4 shadow-2xl transition-all duration-500 ${
            asking ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-4 opacity-0'
          }`}
        >
          {approved ? (
            <p className="m-0 flex items-center gap-2 text-sm font-medium">
              <span className="grid size-6 place-items-center rounded-full bg-emerald-500/15 text-emerald-500">
                <Check className="size-3.5" />
              </span>
              Approved. Ran in one transaction, shown above, kept in History.
            </p>
          ) : (
            <>
              <p className="m-0 flex items-center gap-2 text-sm font-semibold">
                <TriangleAlert className="size-4 text-amber-500" /> Claude Code wants to change prod-pg
              </p>
              <p className="m-0 mt-2 rounded-md border bg-fd-background px-3 py-2 font-mono text-[11.5px]">
                CREATE INDEX orders_placed_at_idx ON sales.orders (placed_at);
              </p>
              <div className="mt-3 flex justify-end gap-2 text-xs">
                <span className="rounded-md border px-3 py-1.5">Decline</span>
                <span className="rounded-md bg-fd-primary px-3 py-1.5 font-medium text-fd-primary-foreground">
                  Approve and run
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
