'use client';
import { useEffect, useState } from 'react';

/** Keys as keycaps, for macOS and for Windows and Linux; the reader's choice shows. */
export function Keys({ mac, other }: { mac: string; other: string }) {
  return (
    <>
      <span className="keys-mac">
        <Caps keys={mac} split={false} />
      </span>
      <span className="keys-other">
        <Caps keys={other} split />
      </span>
    </>
  );
}

/** One keycap per key: "⌘⇧P" splits by symbol, "Ctrl+Shift+P" by "+". */
export function Caps({ keys, split }: { keys: string; split: boolean }) {
  const parts = split ? keys.split('+') : (keys.match(/[⌘⇧⌥⌃↩⌫⌦⎋⇥↑↓←→]|[^⌘⇧⌥⌃↩⌫⌦⎋⇥↑↓←→]+/gu) ?? [keys]);
  return (
    <span className="inline-flex flex-wrap items-center gap-1 align-middle">
      {parts.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: keys are positional
        <kbd key={i} className="keycap">
          {p}
        </kbd>
      ))}
    </span>
  );
}

type Platform = 'mac' | 'other';

function read(): Platform {
  return document.documentElement.dataset.keys === 'other' ? 'other' : 'mac';
}

/** A switch between macOS keys and Windows and Linux keys, remembered. */
export function KeysNote() {
  const [platform, setPlatform] = useState<Platform>('mac');
  useEffect(() => setPlatform(read()), []);
  const pick = (next: Platform) => {
    document.documentElement.dataset.keys = next;
    try {
      localStorage.setItem('qs-keys', next);
    } catch {}
    setPlatform(next);
  };
  return (
    <div className="not-prose my-4 flex flex-wrap items-center gap-3 rounded-xl border bg-fd-card p-3 text-sm">
      <span className="text-fd-muted-foreground">Show keys for</span>
      <div className="flex rounded-lg border bg-fd-background p-0.5">
        {(
          [
            ['mac', 'macOS'],
            ['other', 'Windows and Linux'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={platform === id}
            onClick={() => pick(id)}
            className={`rounded-md px-3 py-1 transition-colors ${platform === id ? 'bg-fd-primary text-fd-primary-foreground' : 'text-fd-muted-foreground hover:text-fd-foreground'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <span className="text-fd-muted-foreground">
        <code>Mod</code> is ⌘ on macOS and Ctrl elsewhere.
      </span>
    </div>
  );
}

/** Before first paint: the platform the reader chose, or the one they are on. */
export const keysScript = `try{var k=localStorage.getItem('qs-keys');if(!k){k=/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent)?'mac':'other'}document.documentElement.dataset.keys=k}catch(e){}`;
