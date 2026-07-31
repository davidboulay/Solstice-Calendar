/**
 * Event descriptions arrive as HTML from both providers Solstice talks to.
 *
 * Google Calendar stores a description as a small HTML subset (`<b> <i> <u>
 * <br> <a> <ul>/<li>`, and whatever a paste from Docs or Gmail dragged in);
 * Microsoft Graph returns a whole HTML document when `body.contentType` is
 * "html". Rendering that as text shows people their notes as markup, so we
 * render it — but only after sanitizing, because a description is attacker-
 * controlled content: anyone who can send an invitation can put a `<script>`
 * or an `onerror=` in there.
 *
 * The sanitizer parses with DOMParser and walks the tree, rather than matching
 * tags with a regex — a regex sanitizer is defeated by things like
 * `<scr<script>ipt>`, and the parser has already resolved all of that.
 */
import { extractUrls } from "./meeting-links"

/** Elements kept as-is. Everything else is unwrapped or dropped (see below). */
const ALLOWED_TAGS = new Set([
  "A",
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "S",
  "STRIKE",
  "DEL",
  "INS",
  "CODE",
  "PRE",
  "BR",
  "HR",
  "P",
  "DIV",
  "SPAN",
  "UL",
  "OL",
  "LI",
  "DL",
  "DT",
  "DD",
  "BLOCKQUOTE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "TABLE",
  "THEAD",
  "TBODY",
  "TR",
  "TH",
  "TD",
])

/**
 * Elements dropped with their contents. Everything else unknown is *unwrapped*
 * (children kept) so no wording is ever silently lost — but the text inside
 * these is code or metadata, not prose, and showing it would be worse than
 * dropping it. `IMG` is here because a remote image in an invitation is a
 * tracking pixel, and the webview CSP would block it anyway.
 */
const DROPPED_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "IFRAME",
  "FRAME",
  "FRAMESET",
  "OBJECT",
  "EMBED",
  "APPLET",
  "LINK",
  "META",
  "BASE",
  "TITLE",
  "HEAD",
  "FORM",
  "INPUT",
  "BUTTON",
  "SELECT",
  "TEXTAREA",
  "OPTION",
  "IMG",
  "SVG",
  "MATH",
  "AUDIO",
  "VIDEO",
  "SOURCE",
  "CANVAS",
])

/** Only `<a href>` survives; every other attribute (class, style, on*) goes. */
const SAFE_SCHEMES = ["http:", "https:", "mailto:", "tel:"]

/** Tags that make their own line breaks, so literal newlines are decoration. */
const BLOCK_TAGS = "br,p,div,ul,ol,li,dl,dt,dd,blockquote,h1,h2,h3,h4,h5,h6,table,tr,td,th,pre,hr"

/**
 * True when `text` should be treated as HTML rather than plain text.
 *
 * Requires either a closing tag or a void element — not just "something in
 * angle brackets". Prose can easily contain the latter: a browser parses
 * `a<b and c>d` as a bold tag with two attributes, so an opening tag on its own
 * would misread someone's arithmetic as markup and eat it.
 */
const HTML_TAGS =
  "a|b|i|u|s|em|strong|del|ins|br|p|div|span|ul|ol|li|dl|dt|dd|h[1-6]|blockquote|code|pre|hr|table|thead|tbody|tr|td|th|font|img"

export function looksLikeHtml(text: string): boolean {
  return (
    new RegExp(`</(?:${HTML_TAGS})\\s*>`, "i").test(text) || /<(?:br|hr|img)\b[^>]*>/i.test(text)
  )
}

export type EventHtml = {
  /** Sanitized markup, safe for dangerouslySetInnerHTML. */
  html: string
  /**
   * Whether to keep `white-space: pre-wrap`. Inline-only markup (an `<a>` in
   * an otherwise plain-text note) still needs literal newlines to survive;
   * once the content brings its own `<br>`/`<p>`, honouring them too would
   * double every blank line.
   */
  preserveWhitespace: boolean
}

/**
 * Sanitize an event description for display. Returns null when the input isn't
 * HTML (or has no rendered content), so the caller falls back to plain text.
 */
export function sanitizeEventHtml(
  raw: string,
  opts?: {
    /** Wrap bare URLs in links. Off while editing: rewriting the text under the
     * caret moves it, and "https://" would become a link mid-word. */
    linkify?: boolean
  },
): EventHtml | null {
  if (!looksLikeHtml(raw)) return null
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(raw, "text/html")
  } catch {
    return null
  }
  const body = doc.body
  if (!body) return null

  clean(body)
  if (opts?.linkify !== false) linkifyTextNodes(body)

  // Nothing left worth showing (e.g. the whole thing was a tracking pixel).
  if (!body.textContent?.trim() && !body.querySelector("hr,br,table")) return null

  return {
    html: body.innerHTML,
    preserveWhitespace: !body.querySelector(BLOCK_TAGS),
  }
}

/** Depth-first: drop, unwrap, or strip attributes from every descendant. */
function clean(root: Element) {
  // Snapshot the children: the loop reparents and removes nodes as it goes.
  for (const node of [...root.childNodes]) {
    if (node.nodeType === 3 /* text */) continue
    if (node.nodeType !== 1 /* element */) {
      node.parentNode?.removeChild(node) // comments, CDATA, processing instructions
      continue
    }
    const el = node as Element
    const tag = el.tagName.toUpperCase()

    if (DROPPED_TAGS.has(tag)) {
      el.remove()
      continue
    }

    clean(el)

    if (!ALLOWED_TAGS.has(tag)) {
      unwrap(el)
      continue
    }

    for (const attr of [...el.attributes]) {
      const keep = tag === "A" && attr.name.toLowerCase() === "href" && isSafeUrl(attr.value)
      if (!keep) el.removeAttribute(attr.name)
    }
    // An <a> whose href we just rejected is no longer a link; keep the text.
    if (tag === "A" && !el.getAttribute("href")) unwrap(el)
  }
}

/**
 * Turn bare URLs into links. Senders paste a Zoom or Teams URL as text far more
 * often than they wrap it in an `<a>`, and an unclickable line of URL in your
 * notes is useless. Runs after `clean`, so it only ever sees sanitized markup,
 * and skips text already inside an `<a>` (no nested links).
 */
function linkifyTextNodes(root: Element) {
  const doc = root.ownerDocument
  const walk = (node: Node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 1) {
        if ((child as Element).tagName.toUpperCase() !== "A") walk(child)
        continue
      }
      if (child.nodeType !== 3) continue
      const text = child.nodeValue ?? ""
      const urls = extractUrls(text)
      if (urls.length === 0) continue

      const frag = doc.createDocumentFragment()
      let rest = text
      for (const url of urls) {
        const at = rest.indexOf(url)
        if (at < 0) continue
        if (at > 0) frag.appendChild(doc.createTextNode(rest.slice(0, at)))
        const a = doc.createElement("a")
        a.setAttribute("href", url)
        a.textContent = url
        frag.appendChild(a)
        rest = rest.slice(at + url.length)
      }
      if (rest) frag.appendChild(doc.createTextNode(rest))
      child.parentNode?.replaceChild(frag, child)
    }
  }
  walk(root)
}

/** Replace an element with its children, keeping the text intact. */
function unwrap(el: Element) {
  const parent = el.parentNode
  if (!parent) return
  while (el.firstChild) parent.insertBefore(el.firstChild, el)
  parent.removeChild(el)
}

/**
 * `javascript:`, `data:` and friends are rejected. Parsed with `URL` rather
 * than a prefix check so `java\nscript:` and `JaVaScRiPt:` can't slip past.
 * No base URL: a relative href has nothing to resolve against here, so it is
 * rejected too rather than turned into some arbitrary absolute link.
 */
export function isSafeUrl(href: string): boolean {
  try {
    return SAFE_SCHEMES.includes(new URL(href).protocol)
  } catch {
    return false
  }
}
