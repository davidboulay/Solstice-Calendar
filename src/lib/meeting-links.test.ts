import { describe, expect, it } from "vitest"

import {
  extractUrls,
  findMeetingLink,
  joinLabel,
  locationIsJustTheLink,
  meetingProviderLabel,
  normalizeConferenceUrl,
  prettyUrl,
} from "./meeting-links"

describe("meetingProviderLabel", () => {
  it("names the providers", () => {
    const cases: [string, string][] = [
      ["https://meet.google.com/hdq-ywmr-era", "Google Meet"],
      [
        "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc/0?context=%7b%7d",
        "Microsoft Teams",
      ],
      ["https://teams.live.com/meet/9351234", "Microsoft Teams"],
      ["https://us06web.zoom.us/j/85512345678?pwd=abc", "Zoom"],
      ["https://zendesk.zoom.us/j/123", "Zoom"],
      ["https://lojel.webex.com/meet/david", "Webex"],
      ["https://whereby.com/solstice", "Whereby"],
      ["https://meet.jit.si/SolsticeStandup", "Jitsi"],
      ["https://global.gotomeeting.com/join/123456789", "GoTo Meeting"],
      ["https://www.bigmarker.com/series/webinar/abc", "BigMarker"],
      ["https://chime.aws/1234567890", "Amazon Chime"],
      ["https://join.skype.com/abc", "Skype"],
    ]
    for (const [url, label] of cases) expect(meetingProviderLabel(url)).toBe(label)
  })

  it("is not fooled by a lookalike domain", () => {
    // Subdomains of a provider count; a domain that merely ends in the name
    // does not, or evilzoom.us would pass as Zoom.
    expect(meetingProviderLabel("https://not-zoom.us.evil.com/j/1")).toBeNull()
    expect(meetingProviderLabel("https://fakemeet.google.com.evil.tld/x")).toBeNull()
    expect(meetingProviderLabel("https://myzoom.us/j/1")).toBeNull()
  })

  it("rejects the Teams dial-in page, which is a phone number, not a meeting", () => {
    expect(meetingProviderLabel("https://dialin.teams.microsoft.com/abc-def?id=123456")).toBeNull()
  })

  it("rejects anything that isn't a conferencing host", () => {
    for (const url of [
      "https://docs.google.com/document/d/abc/edit",
      "https://www.doctolib.fr/rendez-vous",
      "https://lojel.slack.com/archives/C123",
      "https://linkedin.com/in/someone",
      "mailto:someone@example.com",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(meetingProviderLabel(url)).toBeNull()
    }
  })
})

describe("extractUrls", () => {
  it("pulls URLs out of prose without swallowing the punctuation after them", () => {
    expect(extractUrls("Join at https://us06web.zoom.us/j/8551234, password 12.")).toEqual([
      "https://us06web.zoom.us/j/8551234",
    ])
    expect(extractUrls("see https://example.com/a and https://example.com/b")).toEqual([
      "https://example.com/a",
      "https://example.com/b",
    ])
    expect(extractUrls("(https://example.com/x)")).toEqual(["https://example.com/x"])
    expect(extractUrls("no links here")).toEqual([])
  })

  it("keeps query strings and fragments, which meeting links depend on", () => {
    expect(
      extractUrls(
        "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=%7b%22a%22%7d",
      ),
    ).toEqual(["https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=%7b%22a%22%7d"])
  })
})

describe("findMeetingLink", () => {
  it("prefers the structured conference field", () => {
    const link = findMeetingLink({
      conference_url: "https://meet.google.com/abc-defg-hij",
      location: "https://us06web.zoom.us/j/1",
    })
    expect(link).toEqual({
      url: "https://meet.google.com/abc-defg-hij",
      label: "Google Meet",
      source: "conference",
    })
  })

  it("accepts a conference URL from a host it can't name", () => {
    const link = findMeetingLink({ conference_url: "https://video.acme-corp.internal/room/7" })
    expect(link?.label).toBe("Join meeting")
    expect(joinLabel(link!)).toBe("Join meeting")
  })

  it("finds a Zoom link that only exists in the location (how Google stores them)", () => {
    const link = findMeetingLink({
      conference_url: null,
      location: "https://triplewhale.zoom.us/j/98765?pwd=xyz",
    })
    expect(link).toEqual({
      url: "https://triplewhale.zoom.us/j/98765?pwd=xyz",
      label: "Zoom",
      source: "location",
    })
    expect(joinLabel(link!)).toBe("Join with Zoom")
  })

  it("finds a Teams link buried in the notes", () => {
    const link = findMeetingLink({
      description:
        "________<br>Microsoft Teams meeting<br>Join on your computer<br>" +
        '<a href="https://teams.microsoft.com/l/meetup-join/19%3ameeting_z/0?context=x">Click here to join</a>' +
        "<br>Or call in: https://dialin.teams.microsoft.com/abc?id=1",
    })
    expect(link?.label).toBe("Microsoft Teams")
    expect(link?.url).toContain("meetup-join")
    expect(link?.source).toBe("description")
  })

  it("skips the dial-in link and takes the real join link even when it comes second", () => {
    const link = findMeetingLink({
      description:
        "Dial in https://dialin.teams.microsoft.com/x?id=1 or join " +
        "https://teams.microsoft.com/l/meetup-join/19%3ameeting_q/0",
    })
    expect(link?.url).toBe("https://teams.microsoft.com/l/meetup-join/19%3ameeting_q/0")
  })

  it("does not invent a meeting from an ordinary link in the notes", () => {
    expect(
      findMeetingLink({
        description: "Agenda: https://docs.google.com/document/d/abc/edit",
        location: "Meeting room 3",
      }),
    ).toBeNull()
    expect(findMeetingLink({})).toBeNull()
    expect(findMeetingLink({ conference_url: "", location: "", description: "" })).toBeNull()
  })

  it("prefers the location over the notes", () => {
    const link = findMeetingLink({
      location: "https://whereby.com/room",
      description: "backup: https://us06web.zoom.us/j/1",
    })
    expect(link?.source).toBe("location")
  })
})

describe("locationIsJustTheLink", () => {
  const link = findMeetingLink({ location: "https://us06web.zoom.us/j/1" })

  it("is true when the location holds nothing but that URL", () => {
    expect(locationIsJustTheLink("https://us06web.zoom.us/j/1", link)).toBe(true)
    expect(locationIsJustTheLink("  https://us06web.zoom.us/j/1  ", link)).toBe(true)
  })

  it("is false when the location says something of its own", () => {
    expect(locationIsJustTheLink("Zoom — https://us06web.zoom.us/j/1", link)).toBe(false)
    expect(locationIsJustTheLink("Room 3", link)).toBe(false)
    expect(locationIsJustTheLink("https://us06web.zoom.us/j/1", null)).toBe(false)
  })
})

describe("prettyUrl", () => {
  it("drops the scheme and a trailing slash", () => {
    expect(prettyUrl("https://meet.google.com/abc-defg-hij")).toBe("meet.google.com/abc-defg-hij")
    expect(prettyUrl("http://example.com/")).toBe("example.com")
  })
})

describe("normalizeConferenceUrl", () => {
  it("adds the scheme the conference field lets you omit", () => {
    // The real bug: pasted as "meet.jit.si/…", stored verbatim, and then every
    // consumer's `new URL()` threw — no button, nothing to open, and an invalid
    // URI written to iCloud's CONFERENCE property.
    expect(normalizeConferenceUrl("meet.jit.si/SolsticeTest")).toBe(
      "https://meet.jit.si/SolsticeTest",
    )
    expect(normalizeConferenceUrl("  us06web.zoom.us/j/1  ")).toBe("https://us06web.zoom.us/j/1")
  })

  it("leaves an absolute link exactly as typed", () => {
    // Not URL.toString(), which would rewrite this to "https://x.com/".
    expect(normalizeConferenceUrl("https://x.com")).toBe("https://x.com")
    expect(normalizeConferenceUrl("http://intranet/page")).toBe("http://intranet/page")
  })

  it("rejects what isn't a web link", () => {
    for (const v of [
      "",
      "   ",
      null,
      undefined,
      "meeting",
      "javascript:alert(1)",
      "message:%3Cabc%3E",
    ]) {
      expect(normalizeConferenceUrl(v)).toBeNull()
    }
  })

  it("makes a scheme-less stored link work end to end", () => {
    const link = findMeetingLink({ conference_url: "meet.jit.si/SolsticeTest" })
    expect(link?.label).toBe("Jitsi")
    expect(link?.url).toBe("https://meet.jit.si/SolsticeTest")
    expect(joinLabel(link!)).toBe("Join with Jitsi")
  })
})
