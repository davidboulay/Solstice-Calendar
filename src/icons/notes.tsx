// Lines of text on a page — the "Notes" section of an event.
export const NotesIcon = ({ className }: { className?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    {/* Ragged lines of prose, the last one short so it reads as text. */}
    <path d="M2.75 4h10.5" />
    <path d="M2.75 7.25h10.5" />
    <path d="M2.75 10.5h10.5" />
    <path d="M2.75 13.75h6" />
  </svg>
)
