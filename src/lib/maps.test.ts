import { describe, expect, it } from "vitest"

import { locationIsMappable, mapsUrl } from "./maps"

describe("mapsUrl", () => {
  it("builds a Maps search for a place", () => {
    expect(mapsUrl("10 Downing Street, London")).toBe(
      "https://www.google.com/maps/search/?api=1&query=10%20Downing%20Street%2C%20London",
    )
    expect(mapsUrl("  Café de Flore  ")).toBe(
      "https://www.google.com/maps/search/?api=1&query=Caf%C3%A9%20de%20Flore",
    )
  })

  it("refuses a URL, which is a meeting and not a place", () => {
    // Google puts Zoom links in `location`; the panel shows those as a Join
    // button, and Maps would search for the URL as text.
    expect(mapsUrl("https://us06web.zoom.us/j/1234")).toBeNull()
    expect(mapsUrl("meet.jit.si/Room")).toBeNull() // no scheme, still a link
    expect(mapsUrl("Zoom: https://us06web.zoom.us/j/1")).toBeNull()
  })

  it("refuses nothing at all", () => {
    for (const v of ["", "   ", null, undefined]) expect(mapsUrl(v)).toBeNull()
  })
})

describe("locationIsMappable", () => {
  it("links a place", () => {
    expect(locationIsMappable("HQ, 5 rue de Rivoli", [])).toBe(true)
  })

  it("does not link a booked room", () => {
    // Google writes the resource's name into `location`, so the only way to
    // tell it from a typed place is that it matches a room attendee.
    const rooms = ["ACME-26-Quiet Room (3)", null]
    expect(locationIsMappable("ACME-26-Quiet Room (3)", rooms)).toBe(false)
    expect(locationIsMappable("  ACME-26-Quiet Room (3) ", rooms)).toBe(false)
    // A different place on an event that also has a room is still a place.
    expect(locationIsMappable("Paris", rooms)).toBe(true)
  })

  it("does not link a meeting URL", () => {
    expect(locationIsMappable("https://us06web.zoom.us/j/1", [])).toBe(false)
  })
})
