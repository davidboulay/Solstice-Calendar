/** A person silhouette with a question mark — shown on an event that has
 * invitees but no acceptances yet (once anyone accepts, the check version is
 * used instead). Mirrors Google Calendar's RSVP indicator. */
export const UserQuestionIcon = ({ className }: { className?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <circle cx="6" cy="4.3" r="2.6" fill="currentColor" stroke="none" />
    <path d="M1.7 14v-1c0-2 1.6-3.4 3.6-3.4h1.4c1 0 1.9 0.35 2.6 0.95" fill="none" />
    <text
      x="11.8"
      y="14.6"
      fontSize="9"
      fontWeight="700"
      textAnchor="middle"
      fill="currentColor"
      stroke="none"
      fontFamily="sans-serif"
    >
      ?
    </text>
  </svg>
)
