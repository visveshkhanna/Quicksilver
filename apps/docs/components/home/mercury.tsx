/**
 * Liquid mercury: chrome blobs that drift and merge (a blur, then a sharp
 * alpha threshold, the "goo" trick), lit from above. Pure SVG and CSS.
 */
export function Mercury({ className = '' }: { className?: string }) {
  const blobs = [
    { cx: 380, cy: 260, r: 150, drift: '19s', dx: '70px', dy: '-40px', s: '1.12' },
    { cx: 560, cy: 300, r: 115, drift: '15s', dx: '-80px', dy: '30px', s: '0.92' },
    { cx: 700, cy: 220, r: 80, drift: '23s', dx: '-60px', dy: '50px', s: '1.2' },
    { cx: 250, cy: 330, r: 70, drift: '17s', dx: '90px', dy: '-20px', s: '1.15' },
    { cx: 470, cy: 140, r: 55, drift: '21s', dx: '40px', dy: '70px', s: '1.3' },
  ];
  return (
    <svg viewBox="0 0 960 480" className={className} aria-hidden>
      <defs>
        <filter id="goo" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="22" result="blur" />
          <feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 28 -12" result="goo" />
          <feComposite in="SourceGraphic" in2="goo" operator="atop" />
        </filter>
        <linearGradient id="chrome" x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--m1)' }} />
          <stop offset="0.28" style={{ stopColor: 'var(--m2)' }} />
          <stop offset="0.5" style={{ stopColor: 'var(--m3)' }} />
          <stop offset="0.62" style={{ stopColor: 'var(--m4)' }} />
          <stop offset="1" style={{ stopColor: 'var(--m5)' }} />
        </linearGradient>
        <radialGradient id="shine" cx="0.35" cy="0.25" r="0.6">
          <stop offset="0" stopColor="#fff" stopOpacity="0.9" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g filter="url(#goo)">
        {blobs.map((b) => (
          <circle
            key={`${b.cx}-${b.cy}`}
            className="mercury-blob"
            cx={b.cx}
            cy={b.cy}
            r={b.r}
            fill="url(#chrome)"
            style={{ '--drift': b.drift, '--dx': b.dx, '--dy': b.dy, '--s': b.s } as React.CSSProperties}
          />
        ))}
      </g>
      <ellipse cx="360" cy="190" rx="90" ry="38" fill="url(#shine)" opacity="0.55" className="mercury-blob" style={{ '--drift': '19s', '--dx': '70px', '--dy': '-40px' } as React.CSSProperties} />
    </svg>
  );
}
