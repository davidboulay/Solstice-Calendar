import { cn } from "@/lib/utils"

/**
 * A small colored icon for each month, beside the mini calendar's "December
 * 2026". Northern-hemisphere seasons. Line icons on a 24-unit box, drawn in
 * the month's color over a light tint of it (`duo`).
 */
const MONTHS: { name: string; color: string; strokes: string[]; duo?: string[] }[] = [
  {
    name: "snowflake",
    color: "#4f8fd6",
    strokes: [
      "M12 21.5L12 2.5",
      "M20.23 16.75L3.77 7.25",
      "M20.23 7.25L3.77 16.75",
      "M9.88 4.68L12 6.8L14.12 4.68",
      "M4.6 10.18L7.5 9.4L6.72 6.5",
      "M6.72 17.5L7.5 14.6L4.6 13.82",
      "M14.12 19.32L12 17.2L9.88 19.32",
      "M19.4 13.82L16.5 14.6L17.28 17.5",
      "M17.28 6.5L16.5 9.4L19.4 10.18",
    ],
  },
  {
    name: "heart",
    color: "#e0607e",
    strokes: [
      "M12 20s-7.5-4.4-7.5-9.8A4.1 4.1 0 0 1 12 7.8a4.1 4.1 0 0 1 7.5 2.4C19.5 15.6 12 20 12 20Z",
    ],
    duo: [
      "M12 20s-7.5-4.4-7.5-9.8A4.1 4.1 0 0 1 12 7.8a4.1 4.1 0 0 1 7.5 2.4C19.5 15.6 12 20 12 20Z",
    ],
  },
  {
    name: "sprout",
    color: "#4f9e4f",
    strokes: [
      "M12 21v-9",
      "M12 12C12 8.2 9.6 5.8 5 5.8c0 4.1 2.7 6.2 7 6.2Z",
      "M12 14.5c0-3.4 2.2-5.4 6.5-5.4 0 3.4-2.2 5.4-6.5 5.4Z",
    ],
    duo: [
      "M12 12C12 8.2 9.6 5.8 5 5.8c0 4.1 2.7 6.2 7 6.2Z",
      "M12 14.5c0-3.4 2.2-5.4 6.5-5.4 0 3.4-2.2 5.4-6.5 5.4Z",
    ],
  },
  {
    name: "umbrella",
    color: "#3f86c4",
    strokes: [
      "M3 12a9 9 0 0 1 18 0c-1.5-1.2-3-1.2-4.5 0-1.5-1.2-3-1.2-4.5 0-1.5-1.2-3-1.2-4.5 0-1.5-1.2-3-1.2-4.5 0Z",
      "M12 12v6.8a2 2 0 0 1-4 0",
      "M12 3V2",
    ],
    duo: [
      "M3 12a9 9 0 0 1 18 0c-1.5-1.2-3-1.2-4.5 0-1.5-1.2-3-1.2-4.5 0-1.5-1.2-3-1.2-4.5 0-1.5-1.2-3-1.2-4.5 0Z",
    ],
  },
  {
    name: "tulip",
    color: "#d0609f",
    strokes: [
      "M12 13c-3.6 0-5.6-2.6-5.6-6.8l2.8 1.9L12 3.5l2.8 4.6 2.8-1.9c0 4.2-2 6.8-5.6 6.8Z",
      "M12 13v8",
      "M12 18.5c-2.6 0-4.2-1.3-4.7-3.2 2.6 0 4.2 1.3 4.7 3.2Z",
    ],
    duo: [
      "M12 13c-3.6 0-5.6-2.6-5.6-6.8l2.8 1.9L12 3.5l2.8 4.6 2.8-1.9c0 4.2-2 6.8-5.6 6.8Z",
      "M12 18.5c-2.6 0-4.2-1.3-4.7-3.2 2.6 0 4.2 1.3 4.7 3.2Z",
    ],
  },
  {
    name: "sun",
    color: "#e99a10",
    strokes: [
      "M12 7.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9Z",
      "M12 2v2",
      "M12 20v2",
      "M2 12h2",
      "M20 12h2",
      "m4.9 4.9 1.4 1.4",
      "m17.7 17.7 1.4 1.4",
      "m4.9 19.1 1.4-1.4",
      "m17.7 6.3 1.4-1.4",
    ],
    duo: ["M12 7.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9Z"],
  },
  {
    name: "sailboat",
    color: "#1f97b0",
    strokes: ["M11 3v11.5H4.5Z", "M13.5 6.5l5.5 8h-5.5Z", "M3 17.5h18l-2.2 3.5H5.2Z"],
    duo: ["M11 3v11.5H4.5Z", "M13.5 6.5l5.5 8h-5.5Z"],
  },
  {
    name: "ice cream",
    color: "#ec7f57",
    strokes: ["M8 11.5l4 9.5 4-9.5", "M7 11.5a5 5 0 1 1 10 0Z", "M9.2 14.5h5.6"],
    duo: ["M7 11.5a5 5 0 1 1 10 0Z"],
  },
  {
    name: "apple",
    color: "#c9452f",
    strokes: [
      "M12 8c-2-1.6-7.5-1.2-7.5 4.4 0 4.5 3 9.1 5.2 9.1 1 0 1.4-.6 2.3-.6s1.3.6 2.3.6c2.2 0 5.2-4.6 5.2-9.1C19.5 6.8 14 6.4 12 8Z",
      "M12 8c0-1.8.5-3.4 1.5-4.5",
      "M13.5 5.5c1.3-1.5 3-1.8 4.5-1.2-.5 1.6-2.4 2.4-4.5 1.2Z",
    ],
    duo: [
      "M12 8c-2-1.6-7.5-1.2-7.5 4.4 0 4.5 3 9.1 5.2 9.1 1 0 1.4-.6 2.3-.6s1.3.6 2.3.6c2.2 0 5.2-4.6 5.2-9.1C19.5 6.8 14 6.4 12 8Z",
    ],
  },
  {
    name: "pumpkin",
    color: "#e07a1f",
    strokes: [
      "M12 7.5c-5.2 0-8.5 2.8-8.5 6.6S6.8 20.5 12 20.5s8.5-2.6 8.5-6.4-3.3-6.6-8.5-6.6Z",
      "M12 7.5c-1.9 1.9-2.6 4.3-2.6 6.5s.7 4.6 2.6 6.5",
      "M12 7.5c1.9 1.9 2.6 4.3 2.6 6.5s-.7 4.6-2.6 6.5",
      "M12 7.5V4.2l2-1.2",
    ],
    duo: ["M12 7.5c-5.2 0-8.5 2.8-8.5 6.6S6.8 20.5 12 20.5s8.5-2.6 8.5-6.4-3.3-6.6-8.5-6.6Z"],
  },
  {
    name: "leaf",
    color: "#b4652a",
    strokes: [
      "M5 19C5 10.5 10.8 4.5 20 4.5 20 13.5 14 19 5 19Z",
      "M5 19l10-10",
      "M10 14H6.8",
      "M13 11V7.6",
    ],
    duo: ["M5 19C5 10.5 10.8 4.5 20 4.5 20 13.5 14 19 5 19Z"],
  },
  {
    name: "fir tree",
    color: "#2f7d52",
    strokes: ["M12 2.5 6.5 10h3L5 16.5h14L14.5 10h3Z", "M12 16.5V21"],
    duo: ["M12 2.5 6.5 10h3L5 16.5h14L14.5 10h3Z"],
  },
]

export function MonthGlyph({ month, className }: { month: number; className?: string }) {
  const m = MONTHS[month] ?? MONTHS[0]
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("shrink-0", className)}
      style={{ color: m.color }}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* A light tint of the color under the outline: duotone. */}
      {m.duo?.map((d) => (
        <path key={`duo-${d}`} d={d} fill="currentColor" fillOpacity={0.22} stroke="none" />
      ))}
      {m.strokes.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}
