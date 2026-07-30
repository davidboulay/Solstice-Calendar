// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"

import { isSafeUrl, looksLikeHtml, sanitizeEventHtml } from "./event-html"

/** A real Google Calendar description, as it arrives from the API. */
const GOOGLE_NOTES =
  '<b><i>CS Weekly Catch Up Meeting Notes: </i></b><br><a href="https://docs.google.com/document/d/13XGCpT1fKsPd3ddRkShFaa9Wl-MOQ1gYQfe-qCJaJCI/edit?tab=t.0#heading=h.bfxbl3bkyjg" class="pastedDriveLink-0">https://docs.google.com/document/d/13XGCpT1fKsPd3ddRkShFaa9Wl-MOQ1gYQfe-qCJaJCI/edit?tab=t.0#heading=h.bfxbl3bkyjg</a>'

describe("looksLikeHtml", () => {
  it("recognises provider markup", () => {
    expect(looksLikeHtml(GOOGLE_NOTES)).toBe(true)
    expect(looksLikeHtml("line<br>break")).toBe(true)
    expect(looksLikeHtml("<div>Sent from Outlook</div>")).toBe(true)
    expect(looksLikeHtml("</p>")).toBe(true)
  })

  it("leaves prose that merely contains angle brackets alone", () => {
    expect(looksLikeHtml("Budget must stay < 10k")).toBe(false)
    expect(looksLikeHtml("see the notes <- here")).toBe(false)
    expect(looksLikeHtml("agenda:\n- intro\n- demo")).toBe(false)
    // A browser would read this as a <b> tag with two attributes; an opening
    // tag alone is not enough evidence to start stripping someone's prose.
    expect(looksLikeHtml("a<b and c>d")).toBe(false)
    expect(looksLikeHtml("temp <20 degrees>")).toBe(false)
    expect(looksLikeHtml("")).toBe(false)
  })
})

describe("sanitizeEventHtml", () => {
  it("keeps the formatting and the link, drops the pasted class", () => {
    const out = sanitizeEventHtml(GOOGLE_NOTES)
    expect(out).not.toBeNull()
    expect(out!.html).toContain("<b><i>CS Weekly Catch Up Meeting Notes: </i></b>")
    expect(out!.html).toContain("<br>")
    expect(out!.html).toContain(
      '<a href="https://docs.google.com/document/d/13XGCpT1fKsPd3ddRkShFaa9Wl-MOQ1gYQfe-qCJaJCI/edit?tab=t.0#heading=h.bfxbl3bkyjg">',
    )
    expect(out!.html).not.toContain("pastedDriveLink")
    expect(out!.html).not.toContain("class=")
  })

  it("returns null for plain text, so the caller keeps rendering text", () => {
    expect(sanitizeEventHtml("Just a note\nwith two lines")).toBeNull()
    expect(sanitizeEventHtml("")).toBeNull()
  })

  it("preserves literal newlines only when the markup is inline", () => {
    // An <a> in an otherwise plain note: the newlines are the only structure.
    expect(sanitizeEventHtml('a\nb <a href="https://x.com">l</a>')!.preserveWhitespace).toBe(true)
    // Once the content brings its own breaks, honouring both would double them.
    expect(sanitizeEventHtml("a<br>b")!.preserveWhitespace).toBe(false)
    expect(sanitizeEventHtml("<p>a</p><p>b</p>")!.preserveWhitespace).toBe(false)
    expect(sanitizeEventHtml("<ul><li>a</li></ul>")!.preserveWhitespace).toBe(false)
  })

  describe("is not an injection vector (descriptions come from anyone who can invite you)", () => {
    it("drops scripts and their contents", () => {
      const out = sanitizeEventHtml("<b>agenda</b><script>fetch('//evil')</script>")!
      expect(out.html).toBe("<b>agenda</b>")
      expect(out.html).not.toContain("evil")
    })

    it("drops split-tag obfuscation", () => {
      const out = sanitizeEventHtml("<b>hi</b><scr<script>ipt>alert(1)</script>")
      expect(out!.html.toLowerCase()).not.toContain("<script")
    })

    it("strips every event handler and style", () => {
      const out = sanitizeEventHtml(
        '<div onclick="evil()" style="position:fixed" class="x"><b onmouseover="evil()">t</b></div>',
      )!
      expect(out.html).toBe("<div><b>t</b></div>") // DIV is allowed, its attributes are not
      expect(out.html).not.toMatch(/on\w+=/i)
      expect(out.html).not.toContain("style")
    })

    it("turns an unsafe link into plain text, keeping its label", () => {
      for (const bad of [
        "javascript:alert(1)",
        "JaVaScRiPt:alert(1)",
        "data:text/html;base64,PHNjcmlwdD4=",
        "vbscript:msgbox",
        "  javascript:alert(1)",
      ]) {
        const out = sanitizeEventHtml(`<a href="${bad}">click me</a>`)!
        expect(out.html).toBe("click me")
        expect(out.html).not.toContain("href")
      }
    })

    it("drops images, iframes and form controls", () => {
      expect(sanitizeEventHtml('<b>x</b><img src="https://tracker/p.gif">')!.html).toBe("<b>x</b>")
      // No src on the iframe: a real DOMParser document is inert (it loads no
      // subresources and runs no scripts), but happy-dom does try to fetch one,
      // which would only add noise here.
      expect(sanitizeEventHtml("<b>x</b><iframe></iframe>")!.html).toBe("<b>x</b>")
      expect(sanitizeEventHtml('<b>x</b><input value="y">')!.html).toBe("<b>x</b>")
      expect(sanitizeEventHtml('<img src="https://tracker/p.gif">')).toBeNull()
    })

    it("drops comments", () => {
      expect(sanitizeEventHtml("<b>x</b><!-- internal note -->")!.html).toBe("<b>x</b>")
    })
  })

  it("unwraps unknown tags instead of losing the words inside them", () => {
    expect(sanitizeEventHtml('<font color="red">important</font><br>ok')!.html).toBe(
      "important<br>ok",
    )
    expect(sanitizeEventHtml("<marquee>hello</marquee><br>")!.html).toBe("hello<br>")
  })

  it("keeps the useful subset of structure", () => {
    const out = sanitizeEventHtml(
      "<h3>Agenda</h3><ul><li>Intro</li><li>Demo</li></ul><blockquote>note</blockquote><hr>",
    )!
    expect(out.html).toBe(
      "<h3>Agenda</h3><ul><li>Intro</li><li>Demo</li></ul><blockquote>note</blockquote><hr>",
    )
  })

  it("handles a full HTML document, which is what Graph returns", () => {
    const out = sanitizeEventHtml(
      '<html><head><meta charset="utf-8"><style>p{color:red}</style></head>' +
        "<body><p>Teams meeting</p></body></html>",
    )!
    expect(out.html).toBe("<p>Teams meeting</p>")
    expect(out.html).not.toContain("color:red")
  })
})

describe("isSafeUrl", () => {
  it("allows the schemes a calendar note legitimately uses", () => {
    expect(isSafeUrl("https://meet.google.com/abc")).toBe(true)
    expect(isSafeUrl("http://intranet/page")).toBe(true)
    expect(isSafeUrl("mailto:someone@example.com")).toBe(true)
    expect(isSafeUrl("tel:+33123456789")).toBe(true)
  })

  it("rejects everything else, relative hrefs included", () => {
    expect(isSafeUrl("javascript:alert(1)")).toBe(false)
    expect(isSafeUrl("data:text/html,<script>")).toBe(false)
    expect(isSafeUrl("file:///etc/passwd")).toBe(false)
    expect(isSafeUrl("/docs/page")).toBe(false)
    expect(isSafeUrl("//evil.com")).toBe(false)
    expect(isSafeUrl("")).toBe(false)
  })
})
