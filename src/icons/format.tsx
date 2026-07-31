// Toolbar glyphs for the notes editor. 16px grid, stroked like the rest.
const box = {
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.3,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
}

export const BulletListIcon = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" {...box} className={className}>
    <path d="M6 4h8M6 8h8M6 12h8" />
    <circle cx="2.75" cy="4" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="2.75" cy="8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="2.75" cy="12" r="0.9" fill="currentColor" stroke="none" />
  </svg>
)

export const NumberedListIcon = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" {...box} className={className}>
    <path d="M6 4h8M6 8h8M6 12h8" />
    {/* 1. 2. 3. — drawn small enough to read as numerals, not strokes */}
    <text
      x="1"
      y="5.4"
      fontSize="5.2"
      fill="currentColor"
      stroke="none"
      fontFamily="system-ui, sans-serif"
    >
      1
    </text>
    <text
      x="1"
      y="9.4"
      fontSize="5.2"
      fill="currentColor"
      stroke="none"
      fontFamily="system-ui, sans-serif"
    >
      2
    </text>
    <text
      x="1"
      y="13.4"
      fontSize="5.2"
      fill="currentColor"
      stroke="none"
      fontFamily="system-ui, sans-serif"
    >
      3
    </text>
  </svg>
)

export const LinkIcon = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" {...box} className={className}>
    {/* Two half-links overlapping at the middle. */}
    <path d="M6.5 9.5 9.5 6.5" />
    <path d="M7.6 4.6 8.9 3.3a2.6 2.6 0 0 1 3.7 3.7l-1.3 1.3" />
    <path d="M8.4 11.4 7.1 12.7a2.6 2.6 0 0 1-3.7-3.7l1.3-1.3" />
  </svg>
)

export const ClearFormatIcon = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" {...box} className={className}>
    {/* A struck-through "T" — remove formatting. */}
    <path d="M3 3.5h8M7 3.5V12" />
    <path d="M9.5 13.5 14 9" />
    <path d="M9.5 9 14 13.5" />
  </svg>
)
