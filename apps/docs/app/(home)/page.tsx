import {
  ArrowRight,
  Bot,
  Braces,
  Database,
  Eye,
  FileClock,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  MoonStar,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Table2,
  Check,
} from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { DownloadButton } from '@/components/download';
import { AgentDemo } from '@/components/home/agent-demo';
import { Mercury } from '@/components/home/mercury';
import { PaletteDemo } from '@/components/home/palette-demo';
import { ProductWindow } from '@/components/home/product-window';
import { Caps } from '@/components/keys';
import siteData from '@/lib/generated/site-data.json';
import { description, githubUrl } from '@/lib/shared';

type Binding = { id: string; keys: string; title: string; scope?: string };

const bindings = siteData.bindings as Binding[];
const engines = siteData.engines as { id: string; name: string; available: boolean; fileBased: boolean }[];

/** The keys for a binding, spelled for macOS, as the app ships them. */
function mac(id: string): string {
  const keys = bindings.find((b) => b.id === id)?.keys ?? '';
  const symbols: Record<string, string> = {
    Mod: '⌘',
    Shift: '⇧',
    Alt: '⌥',
    Ctrl: '⌃',
    Enter: '↩',
    Backspace: '⌫',
    ArrowDown: '↓',
    ArrowUp: '↑',
  };
  return keys
    .split('+')
    .map((k) => symbols[k] ?? k)
    .join('');
}

const FEATURED = [
  ['switch-database', 'Switch database'],
  ['go-to-object', 'Go to any table'],
  ['command-palette', 'Every command'],
  ['run-statement', 'Run the statement'],
  ['explain-statement', 'Explain it'],
  ['show-history', 'History'],
  ['run-favourite', 'Run a favourite'],
  ['review-changes', 'Review and save'],
] as const;

export default function HomePage() {
  return (
    <main className="relative flex flex-1 flex-col overflow-x-clip">
      <Hero />
      <Numbers />
      <Agents />
      <Keyboard />
      <Safety />
      <Features />
      <Engines />
      <Closing />
    </main>
  );
}

function Hero() {
  return (
    <section className="relative isolate px-6 pt-16 pb-10 sm:pt-24">
      <div className="hero-grid absolute inset-0 -z-20" />
      {/* Mercury pooling at both edges of the page, framing the headline. */}
      <div className="pointer-events-none absolute top-10 -left-[24rem] -z-10 hidden w-[52rem] -rotate-12 md:block xl:-left-[19rem]">
        <Mercury className="w-full" />
      </div>
      <div className="pointer-events-none absolute top-40 -right-[26rem] -z-10 hidden w-[52rem] scale-x-[-1] rotate-[8deg] md:block xl:-right-[20rem]">
        <Mercury className="w-full" />
      </div>
      <div className="mx-auto flex max-w-4xl flex-col items-center text-center">
        <Link
          href="/docs/guides/ai-agents"
          className="group mb-8 inline-flex items-center gap-2 rounded-full border bg-fd-background/70 py-1 pr-3 pl-1 text-sm text-fd-muted-foreground backdrop-blur transition-colors hover:text-fd-foreground"
        >
          <span className="rounded-full bg-fd-primary px-2 py-0.5 text-xs font-medium text-fd-primary-foreground">
            New
          </span>
          AI agents over MCP: Claude Code, Cursor and more, with you in control
          <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
        </Link>
        <h1 className="text-5xl font-semibold tracking-[-0.04em] text-balance sm:text-7xl">
          The database client that <span className="chrome-text">keeps up</span> with your keyboard
        </h1>
        <p className="mt-6 max-w-2xl text-lg text-balance text-fd-muted-foreground">{description}</p>
        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <DownloadButton />
          <Link
            href="/docs/quick-start"
            className="inline-flex items-center gap-2 rounded-full border bg-fd-background/70 px-5 py-2.5 font-medium backdrop-blur transition-colors hover:bg-fd-accent"
          >
            Get started <ArrowRight className="size-4" />
          </Link>
          <a
            href={githubUrl}
            className="inline-flex items-center gap-2 rounded-full border bg-fd-background/70 px-5 py-2.5 font-medium backdrop-blur transition-colors hover:bg-fd-accent"
          >
            <GitBranch className="size-4" /> Source on GitHub
          </a>
        </div>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm text-fd-muted-foreground">
          {(
            [
              ['switch-database', 'switch'],
              ['go-to-object', 'go to'],
              ['run-statement', 'run'],
            ] as const
          ).map(([id, label]) => (
            <span key={id} className="inline-flex items-center gap-2">
              <Caps keys={mac(id)} split={false} /> {label}
            </span>
          ))}
        </div>
      </div>
      <div className="relative mx-auto mt-20 max-w-6xl">
        <div className="absolute -inset-x-10 top-10 -bottom-10 -z-10 rounded-[48px] bg-[radial-gradient(60%_60%_at_50%_40%,var(--qs-glow),transparent)] blur-3xl" />
        <ProductWindow
          name="hero"
          tilt
          alt="Quicksilver with a query in the editor, its rows in the grid and the selected row in the inspector"
          title="Quicksilver: staging-pg / quicksilver_dev"
        />
      </div>
    </section>
  );
}

function Numbers() {
  const items: [string, string][] = [
    ['5M rows', 'streamed with a 168 MB peak: the grid holds only what is on screen'],
    ['100,000', 'rows read per statement by default, without rewriting your SQL'],
    ['1 transaction', 'for every save: each change must hit exactly one row, or none stays'],
    ['0', 'telemetry. Saved passwords are AES-256-GCM encrypted on disk'],
  ];
  return (
    <section className="px-6 py-16">
      <dl className="mx-auto grid max-w-6xl grid-cols-1 gap-px overflow-hidden rounded-2xl border bg-fd-border sm:grid-cols-2 lg:grid-cols-4">
        {items.map(([n, label]) => (
          <div key={n} className="bg-fd-background p-6">
            <dt className="chrome-text text-3xl font-semibold tracking-tight">{n}</dt>
            <dd className="mt-2 text-sm text-fd-muted-foreground">{label}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const CLIENTS = ['Claude Code', 'Cursor', 'VS Code', 'Windsurf', 'Codex', 'Gemini CLI', 'Claude Desktop'];

function Agents() {
  const guards: [ReactNode, string, string][] = [
    [<Lock key="l" className="size-4" />, 'Off until you say so', 'Each connection is invisible to agents until you open it to them.'],
    [<ShieldCheck key="s" className="size-4" />, 'Read-only, for real', 'Agent queries run on a session the database itself keeps read-only.'],
    [<Check key="c" className="size-4" />, 'Writes need your yes', 'An agent proposes; you read every statement and approve or decline.'],
    [<Eye key="e" className="size-4" />, 'Nothing out of sight', 'Every agent query opens live in its own tab, and stays in History.'],
  ];
  return (
    <section className="relative px-6 py-24">
      <div className="absolute inset-0 -z-10 bg-[radial-gradient(50%_40%_at_50%_30%,var(--qs-glow),transparent)] opacity-60" />
      <div className="mx-auto max-w-6xl">
        <div className="mx-auto max-w-3xl text-center">
          <Eyebrow>AI agents · MCP</Eyebrow>
          <h2 className="mt-3 text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
            Your agent explores the data. <span className="chrome-text">You watch every query.</span>
          </h2>
          <p className="mt-4 text-lg text-fd-muted-foreground">
            Quicksilver has an MCP server built in. Claude Code, Cursor and other agents use your connections, with the
            passwords Quicksilver already holds, to find tables, follow joins, run and explain queries, and open
            results for you. Each one shows up live in the app, and nothing is written unless you approve it.
          </p>
        </div>
        <div className="mt-14">
          <AgentDemo />
        </div>
        <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {guards.map(([icon, title, text]) => (
            <li key={title} className="rounded-2xl border bg-fd-card/70 p-5">
              <span className="grid size-8 place-items-center rounded-lg border bg-fd-background text-fd-primary">
                {icon}
              </span>
              <h3 className="mt-3 font-semibold">{title}</h3>
              <p className="mt-1 text-sm text-fd-muted-foreground">{text}</p>
            </li>
          ))}
        </ul>
        <div className="mt-10 flex flex-col items-center gap-4">
          <ul className="flex flex-wrap justify-center gap-2">
            {CLIENTS.map((c) => (
              <li key={c} className="inline-flex items-center gap-1.5 rounded-full border bg-fd-background/70 px-3 py-1 text-sm">
                <Bot className="size-3.5 text-fd-primary" /> {c}
              </li>
            ))}
            <li className="rounded-full px-3 py-1 text-sm text-fd-muted-foreground">and any MCP client</li>
          </ul>
          <Link
            href="/docs/guides/ai-agents"
            className="inline-flex items-center gap-2 rounded-full bg-fd-primary px-5 py-2.5 font-medium text-fd-primary-foreground shadow-lg shadow-fd-primary/25 transition hover:brightness-110"
          >
            Set up an agent in a minute <ArrowRight className="size-4" />
          </Link>
        </div>
      </div>
    </section>
  );
}

function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="font-mono text-xs tracking-[0.2em] text-fd-primary uppercase">{children}</p>;
}

function Keyboard() {
  return (
    <section className="px-6 py-20">
      <div className="mx-auto grid max-w-6xl items-center gap-14 lg:grid-cols-[1fr_1.1fr]">
        <div className="min-w-0">
          <Eyebrow>Keyboard first</Eyebrow>
          <h2 className="mt-3 text-4xl font-semibold tracking-tight text-balance">
            Every table in every database, three keys away
          </h2>
          <p className="mt-4 text-fd-muted-foreground">
            <Caps keys={mac('go-to-object')} split={false} /> searches the tables of every database on your
            connections, read in the background. The exact name ranks first, then names that start with what you
            typed. Type <code className="text-fd-foreground">schema.name</code> to narrow it down.
          </p>
          <ul className="mt-8 grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
            {FEATURED.map(([id, label]) => (
              <li key={id} className="flex items-center justify-between gap-3 border-b border-dashed pb-2.5 text-sm">
                <span>{label}</span>
                <Caps keys={mac(id)} split={false} />
              </li>
            ))}
          </ul>
          <Link
            href="/docs/reference/shortcuts"
            className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-fd-primary hover:underline"
          >
            All {bindings.length} shortcuts, every one rebindable <ArrowRight className="size-3.5" />
          </Link>
        </div>
        <PaletteDemo />
      </div>
    </section>
  );
}

function Safety() {
  const steps: [ReactNode, string, string][] = [
    [<Table2 key="t" className="size-5" />, 'You edit', 'Change cells, delete rows, design a table.'],
    [<Braces key="b" className="size-5" />, 'Rust writes it', 'The UI never sends SQL. Rust generates every statement.'],
    [<ScanSearch key="s" className="size-5" />, 'A gate checks it', 'Parsed back and matched against the catalog.'],
    [<FileClock key="f" className="size-5" />, 'You read it', 'The exact statements, before anything runs.'],
    [<ShieldCheck key="c" className="size-5" />, 'One transaction', 'Each change hits one row, or none of it stays.'],
  ];
  return (
    <section className="relative px-6 py-24">
      <div className="absolute inset-0 -z-10 bg-gradient-to-b from-transparent via-fd-card/60 to-transparent" />
      <div className="mx-auto max-w-6xl">
        <div className="mx-auto max-w-2xl text-center">
          <Eyebrow>Safe by construction</Eyebrow>
          <h2 className="mt-3 text-4xl font-semibold tracking-tight text-balance">
            Nothing changes until you have read it
          </h2>
          <p className="mt-4 text-fd-muted-foreground">
            Edits collect in a draft. <Caps keys={mac('review-changes')} split={false} /> shows the statements
            Quicksilver will run, and you can take any one back out first.
          </p>
        </div>
        <div className="relative mt-14">
          <div className="absolute top-7 right-[10%] left-[10%] hidden h-px bg-gradient-to-r from-transparent via-fd-border to-transparent md:block">
            <span className="wire-run absolute -top-[3px] size-[7px] -translate-x-1/2 rounded-full bg-fd-primary shadow-[0_0_12px_4px_var(--qs-glow)]" />
          </div>
          <ol className="grid gap-6 md:grid-cols-5">
            {steps.map(([icon, title, text], i) => (
              <li key={title} className="relative flex flex-col items-center text-center">
                <span className="relative grid size-14 place-items-center rounded-2xl border bg-fd-background text-fd-primary shadow-sm">
                  {icon}
                  <span className="absolute -top-2 -right-2 grid size-5 place-items-center rounded-full bg-fd-primary font-mono text-[10px] text-fd-primary-foreground">
                    {i + 1}
                  </span>
                </span>
                <h3 className="mt-4 font-semibold">{title}</h3>
                <p className="mt-1 text-sm text-fd-muted-foreground">{text}</p>
              </li>
            ))}
          </ol>
        </div>
        <div className="mx-auto mt-16 max-w-5xl">
          <ProductWindow
            name="review"
            alt="The review dialog listing an UPDATE and a DELETE that will run in one transaction"
            position="50% 0%"
            aspect="16 / 8"
          />
        </div>
      </div>
    </section>
  );
}

function Card({
  icon,
  title,
  children,
  className = '',
  visual,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  className?: string;
  visual?: ReactNode;
}) {
  return (
    <div
      className={`group relative flex flex-col overflow-hidden rounded-2xl border bg-fd-card/70 p-6 transition-colors hover:border-fd-primary/40 ${className}`}
    >
      <div className="absolute -top-24 -right-24 size-48 rounded-full bg-[radial-gradient(closest-side,var(--qs-glow),transparent)] opacity-0 transition-opacity duration-500 group-hover:opacity-100" />
      <span className="grid size-9 place-items-center rounded-lg border bg-fd-background text-fd-primary">{icon}</span>
      <h3 className="mt-4 text-lg font-semibold tracking-tight">{title}</h3>
      <div className="mt-1.5 text-sm text-fd-muted-foreground">{children}</div>
      {visual && <div className="mt-6 flex-1">{visual}</div>}
    </div>
  );
}

function Shot({ name, alt, position, aspect = '16 / 11' }: { name: string; alt: string; position: string; aspect?: string }) {
  return (
    <div className="relative overflow-hidden rounded-xl border shadow-lg" style={{ aspectRatio: aspect }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/screens/${name}-light.webp`}
        alt={alt}
        loading="lazy"
        className="absolute inset-0 size-full scale-[1.6] object-cover dark:hidden"
        style={{ objectPosition: position, transformOrigin: position }}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/screens/${name}-dark.webp`}
        alt={alt}
        loading="lazy"
        className="absolute inset-0 hidden size-full scale-[1.6] object-cover dark:block"
        style={{ objectPosition: position, transformOrigin: position }}
      />
    </div>
  );
}

function Features() {
  return (
    <section className="px-6 py-20">
      <div className="mx-auto max-w-6xl">
        <div className="max-w-2xl">
          <Eyebrow>Everything in reach</Eyebrow>
          <h2 className="mt-3 text-4xl font-semibold tracking-tight text-balance">
            Built for the hundredth query of the day
          </h2>
        </div>
        <div className="mt-12 grid gap-4 md:grid-cols-6">
          <Card
            className="md:col-span-3"
            icon={<FileClock className="size-4" />}
            title="History and favourites"
            visual={
              <Shot name="history" alt="The History panel with a favourite pinned above today's runs" position="100% 0%" />
            }
          >
            Every run is kept, searchable, with repeats folded into one. Star the ones you need again, name them, and
            run them from anywhere with <Caps keys={mac('run-favourite')} split={false} />.
          </Card>
          <Card
            className="md:col-span-3"
            icon={<Layers className="size-4" />}
            title="Design a table, watch the SQL"
            visual={
              <Shot name="designer" alt="The table designer with columns, an index and a check, and the SQL beside it" position="40% 15%" />
            }
          >
            Columns, keys, indexes, foreign keys picked from your tables, and checks. The CREATE statements update beside
            you as you type, and run in one transaction.
          </Card>
          <Card className="md:col-span-2" icon={<Database className="size-4" />} title="A million rows, no waiting">
            A canvas grid pages rows from Rust as you scroll. Resize, pin, hide and sort columns, and copy as TSV, CSV,
            JSON or INSERT statements.
          </Card>
          <Card className="md:col-span-2" icon={<Lock className="size-4" />} title="Read-only means read-only">
            Enforced by the database connection itself: SQLite opens the file read-only, and Postgres starts every
            transaction read-only.
          </Card>
          <Card className="md:col-span-2" icon={<KeyRound className="size-4" />} title="Passwords without prompts">
            Saved passwords are encrypted in a file only you can read, so connecting never waits on a keychain dialog.
            Or fetch one from a command, like an RDS auth token.
          </Card>
          <Card className="md:col-span-2" icon={<Sparkles className="size-4" />} title="Explain, format, fix">
            Plans as a tree with costs, formatting as one undo step, and the server's error underlined where it happened.
          </Card>
          <Card className="md:col-span-2" icon={<MoonStar className="size-4" />} title="Light, dark, or the system's">
            Both themes are designed, not inverted. Even the grid's canvas repaints when macOS switches.
          </Card>
          <Card className="md:col-span-2" icon={<ArrowRight className="size-4" />} title="Moving from another client?">
            Import DBeaver's connections, folders and saved passwords in one step, with more clients to come. They go
            straight into the encrypted store.
          </Card>
        </div>
      </div>
    </section>
  );
}

function Engines() {
  return (
    <section className="px-6 py-16">
      <div className="mx-auto max-w-4xl text-center">
        <Eyebrow>Engines</Eyebrow>
        <h2 className="mt-3 text-3xl font-semibold tracking-tight">PostgreSQL and SQLite today. More on the way.</h2>
        <ul className="mt-8 flex flex-wrap justify-center gap-2.5">
          {engines.map((e) => (
            <li
              key={e.id}
              className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm ${
                e.available
                  ? 'border-fd-primary/40 bg-fd-primary/10 font-medium text-fd-foreground shadow-[0_0_24px_-6px_var(--qs-glow)]'
                  : 'text-fd-muted-foreground opacity-70'
              }`}
            >
              <span className={`size-1.5 rounded-full ${e.available ? 'bg-emerald-500' : 'bg-fd-muted-foreground/50'}`} />
              {e.name}
              {!e.available && <span className="text-xs">planned</span>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Closing() {
  return (
    <section className="px-6 pt-10 pb-28">
      <div className="relative mx-auto max-w-5xl overflow-hidden rounded-3xl border bg-fd-card px-8 py-16 text-center">
        <div className="pointer-events-none absolute inset-x-0 -bottom-64 mx-auto max-w-4xl opacity-60 [mask-image:linear-gradient(to_bottom,transparent,black_60%)]">
          <Mercury className="w-full" />
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/logo.svg" alt="" width={72} height={72} className="relative mx-auto drop-shadow-xl" />
        <h2 className="relative mt-6 text-4xl font-semibold tracking-tight text-balance">
          Fast enough to <span className="chrome-text">disappear</span>
        </h2>
        <p className="relative mx-auto mt-4 max-w-xl text-fd-muted-foreground">
          Free and open source under Apache-2.0, for macOS, Windows and Linux.
        </p>
        <div className="relative mt-8 flex flex-wrap justify-center gap-3">
          <DownloadButton />
          <Link
            href="/docs/installation"
            className="inline-flex items-center gap-2 rounded-full border bg-fd-background/70 px-5 py-2.5 font-medium backdrop-blur transition-colors hover:bg-fd-accent"
          >
            All downloads
          </Link>
          <Link
            href="/docs/quick-start"
            className="inline-flex items-center gap-2 rounded-full border bg-fd-background/70 px-5 py-2.5 font-medium backdrop-blur transition-colors hover:bg-fd-accent"
          >
            Quick start
          </Link>
        </div>
      </div>
    </section>
  );
}
