import { extractUrls, normalizeConferenceUrl } from "./meeting-links"

/**
 * Opening an event's location on a map.
 *
 * Only for a location that is actually a place. The same field carries three
 * quite different things, and two of them make a useless map search:
 *
 *  - A booked room. Google writes the resource's name into `location`, so
 *    "ACME-26-Quiet Room (3)" would be handed to Maps as a search term.
 *  - A meeting URL. Google puts Zoom links there, which the panel already turns
 *    into a Join button.
 *  - A place: an address, a venue, a city. This one.
 */
const MAPS_SEARCH = "https://www.google.com/maps/search/?api=1&query="

/** Google Maps search for a place, or null when the text isn't one. */
export function mapsUrl(location: string | null | undefined): string | null {
  const place = location?.trim()
  if (!place) return null
  // A URL of any kind is not a place. Checked two ways because a bare
  // "meet.jit.si/x" has no scheme for extractUrls to find.
  if (extractUrls(place).length > 0) return null
  if (normalizeConferenceUrl(place)) return null
  return MAPS_SEARCH + encodeURIComponent(place)
}

/**
 * Whether this event's location should be a link to a map.
 *
 * A room's name matches one of the event's room attendees, which is how a
 * booked room is told apart from a place someone typed.
 */
export function locationIsMappable(
  location: string | null | undefined,
  roomNames: (string | null)[],
): boolean {
  const place = location?.trim()
  if (!place || !mapsUrl(place)) return false
  return !roomNames.some((name) => name?.trim() && name.trim() === place)
}
