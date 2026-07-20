/** A person silhouette with a check — shown on an event when every guest has
 * accepted the invitation (mirrors Google Calendar's indicator). */
export const UserCheckIcon = ({ className }: { className?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <circle cx="6" cy="4.3" r="2.6" fill="currentColor" stroke="none" />
    <path d="M1.7 14v-1c0-2 1.6-3.4 3.6-3.4h1.4c1 0 1.9 0.35 2.6 0.95" fill="none" />
    <path d="M9.9 12 11.4 13.5 14.3 10.2" fill="none" />
  </svg>
)
