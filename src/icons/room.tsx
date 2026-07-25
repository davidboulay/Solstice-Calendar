// A meeting-room glyph (door in a wall) for room/resource attendees.
export const RoomIcon = ({ className }: { className?: string }) => (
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
    {/* Room walls */}
    <path d="M2.5 13.5V2.5h11v11" />
    <path d="M2.5 13.5h11" />
    {/* Door */}
    <path d="M6 13.5V6h4v7.5" />
    {/* Handle */}
    <circle cx="9" cy="10" r="0.45" fill="currentColor" stroke="none" />
  </svg>
)
