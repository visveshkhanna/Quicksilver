'use client';
// Downloads, from the latest GitHub release, read in the visitor's browser so
// the site never goes stale between deploys. The button offers the installer
// for the visitor's OS; every other one is listed under it. Without a release
// (or without GitHub), it links to the releases page.

import { ArrowRight, Download as DownloadIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { gitConfig, releasesUrl } from '@/lib/shared';

type Asset = { name: string; browser_download_url: string; size: number };
type Release = { tag_name: string; html_url: string; published_at: string; assets: Asset[] };
type Os = 'macos' | 'windows' | 'linux';
type Installer = { os: Os; label: string; url: string; size: number; primary: boolean };

const OS_NAMES: Record<Os, string> = { macos: 'macOS', windows: 'Windows', linux: 'Linux' };

/** What each release file is, by the names Tauri gives them. */
function describe(asset: Asset): Installer | null {
  const n = asset.name.toLowerCase();
  const base = { url: asset.browser_download_url, size: asset.size };
  if (n.endsWith('.sig') || n.endsWith('.json') || n.endsWith('.tar.gz')) return null;
  if (n.endsWith('.dmg')) return { ...base, os: 'macos', label: 'Apple silicon and Intel (.dmg)', primary: true };
  if (n.endsWith('-setup.exe')) return { ...base, os: 'windows', label: 'x64 installer (.exe)', primary: true };
  if (n.endsWith('.msi')) return { ...base, os: 'windows', label: 'x64 (.msi)', primary: false };
  const arm = /(arm64|aarch64)/.test(n);
  const arch = arm ? 'arm64' : 'x64';
  if (n.endsWith('.appimage')) return { ...base, os: 'linux', label: `${arch} AppImage`, primary: !arm };
  if (n.endsWith('.deb')) return { ...base, os: 'linux', label: `${arch} (.deb)`, primary: false };
  if (n.endsWith('.rpm')) return { ...base, os: 'linux', label: `${arch} (.rpm)`, primary: false };
  return null;
}

function visitorOs(): Os | null {
  const ua = `${navigator.userAgent} ${navigator.platform}`.toLowerCase();
  if (/iphone|ipad|android/.test(ua)) return null;
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('win')) return 'windows';
  if (ua.includes('linux')) return 'linux';
  return null;
}

const mb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;

function useLatest() {
  const [state, setState] = useState<{ release: Release | null; installers: Installer[]; os: Os | null; done: boolean }>(
    { release: null, installers: [], os: null, done: false },
  );
  useEffect(() => {
    const os = visitorOs();
    fetch(`https://api.github.com/repos/${gitConfig.user}/${gitConfig.repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((r) => (r.ok ? (r.json() as Promise<Release>) : null))
      .then((release) =>
        setState({
          release,
          installers: (release?.assets ?? []).map(describe).filter((x): x is Installer => x !== null),
          os,
          done: true,
        }),
      )
      .catch(() => setState({ release: null, installers: [], os, done: true }));
  }, []);
  return state;
}

/** The one button: the installer for this visitor, or the releases page. */
export function DownloadButton({ className = '' }: { className?: string }) {
  const { release, installers, os } = useLatest();
  const mine = installers.find((i) => i.os === os && i.primary);
  const version = release?.tag_name.replace(/^v/, '');
  const look = `inline-flex items-center gap-2 rounded-full bg-fd-primary px-5 py-2.5 font-medium text-fd-primary-foreground shadow-lg shadow-fd-primary/25 transition hover:brightness-110 ${className}`;
  if (mine && os) {
    return (
      <a href={mine.url} className={look}>
        <DownloadIcon className="size-4" /> Download for {OS_NAMES[os]}
        {version && <span className="font-normal opacity-75">{version}</span>}
      </a>
    );
  }
  return (
    <a href={release?.html_url ?? `${releasesUrl}/latest`} className={look}>
      <DownloadIcon className="size-4" /> Download{version ? ` ${version}` : ''}
    </a>
  );
}

/** Every installer in the latest release, by OS, the visitor's first. */
export function Downloads() {
  const { release, installers, os, done } = useLatest();
  if (!done) return <p className="text-sm text-fd-muted-foreground">Looking up the latest release…</p>;
  if (!release || installers.length === 0) {
    return (
      <p>
        Download the latest release from{' '}
        <a href={`${releasesUrl}/latest`} className="font-medium text-fd-primary">
          GitHub
        </a>
        .
      </p>
    );
  }
  const order: Os[] = ['macos', 'windows', 'linux'].sort((a, b) => Number(b === os) - Number(a === os)) as Os[];
  return (
    <div className="not-prose my-6 flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <DownloadButton />
        <a
          href={release.html_url}
          className="inline-flex items-center gap-1 text-sm text-fd-muted-foreground hover:text-fd-foreground"
        >
          Quicksilver {release.tag_name.replace(/^v/, '')}, released{' '}
          {new Date(release.published_at).toLocaleDateString(undefined, { dateStyle: 'medium' })}: notes and
          checksums <ArrowRight className="size-3.5" />
        </a>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {order.map((o) => (
          <div key={o} className="rounded-xl border bg-fd-card p-4">
            <p className="m-0 font-semibold">{OS_NAMES[o]}</p>
            <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0 text-sm">
              {installers
                .filter((i) => i.os === o)
                .sort((a, b) => Number(b.primary) - Number(a.primary))
                .map((i) => (
                  <li key={i.url}>
                    <a href={i.url} className="text-fd-primary hover:underline">
                      {i.label}
                    </a>{' '}
                    <span className="text-fd-muted-foreground">{mb(i.size)}</span>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
