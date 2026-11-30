'use client';
import { useEffect, useRef, useState } from 'react';

/**
 * A screenshot of the app in a window frame, in the reader's theme. It sits
 * tipped back and settles flat as it scrolls into view.
 */
export function ProductWindow({
  name,
  alt,
  title = 'Quicksilver',
  tilt = false,
  className = '',
  position = 'top',
  aspect = '16 / 10',
}: {
  name: string;
  alt: string;
  title?: string;
  tilt?: boolean;
  className?: string;
  position?: string;
  aspect?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(!tilt);
  useEffect(() => {
    if (!tilt || !ref.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry && entry.intersectionRatio > 0.35) setSettled(true);
      },
      { threshold: [0, 0.35, 0.6] },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [tilt]);
  return (
    <div ref={ref} className={`${tilt ? 'window-tilt' : ''} ${className}`} data-settled={settled}>
      <div className="overflow-hidden rounded-xl border border-black/10 bg-fd-card shadow-[0_30px_80px_-20px_rgb(0_0_0/0.35),0_0_0_1px_rgb(255_255_255/0.04)_inset] dark:border-white/10 dark:shadow-[0_40px_120px_-30px_rgb(0_0_0/0.9)]">
        <div className="flex h-8 items-center gap-2 border-b border-black/5 bg-fd-secondary/80 px-3 dark:border-white/5">
          <span className="size-3 rounded-full bg-[#ff5f57]" />
          <span className="size-3 rounded-full bg-[#febc2e]" />
          <span className="size-3 rounded-full bg-[#28c840]" />
          <span className="min-w-0 flex-1 truncate text-center text-xs text-fd-muted-foreground">{title}</span>
          <span className="w-12" />
        </div>
        <div className="relative w-full overflow-hidden" style={{ aspectRatio: aspect }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/screens/${name}-light.webp`}
            alt={alt}
            className="absolute inset-0 size-full object-cover dark:hidden"
            style={{ objectPosition: position }}
            loading={tilt ? 'eager' : 'lazy'}
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/screens/${name}-dark.webp`}
            alt={alt}
            className="absolute inset-0 hidden size-full object-cover dark:block"
            style={{ objectPosition: position }}
            loading={tilt ? 'eager' : 'lazy'}
          />
        </div>
      </div>
    </div>
  );
}
