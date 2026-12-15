#!/usr/bin/env node
// README screenshots, with made-up data only: runs the frontend in a headless
// browser against the stand-in backend in src/demo/mock-backend.ts, and writes
// the pictures to docs/media. Run with `just screenshots`.
//
// The clock is fixed to Thursday of the current week at 10:40, so the pictures
// always show "this week" with the now line mid-morning.
//
// Needs Chrome or Chromium (CHROME=/path/to/chrome to pick one) and ImageMagick.
import { spawn, execFileSync } from "node:child_process"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"

const PORT = 1430
const BASE = `http://localhost:${PORT}/`
const OUT = "docs/media"
const only = process.argv[2]

const chrome =
  process.env.CHROME ??
  ["/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(
    existsSync,
  )
if (!chrome) throw new Error("No Chrome or Chromium found: set CHROME=/path/to/chrome")

const thursday = new Date()
thursday.setHours(10, 40, 0, 0)
thursday.setDate(thursday.getDate() - ((thursday.getDay() + 6) % 7) + 3)

async function open(
  browser,
  { appearance = "light", palette = "solstice", view = "week", w = 1440, h = 900, query = "" } = {},
) {
  const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    deviceScaleFactor: 2,
    timezoneId: "Europe/Paris",
    locale: "en-GB",
  })
  const page = await ctx.newPage()
  await page.clock.setFixedTime(thursday)
  await page.addInitScript(
    ({ view, appearance }) => {
      localStorage.setItem("calendarView", JSON.stringify(view))
      localStorage.setItem("weatherAuto", "false")
      localStorage.setItem("weatherLocation", "Lisbon")
      localStorage.setItem("appearance", JSON.stringify(appearance))
    },
    { view, appearance },
  )
  await page.goto(`${BASE}?appearance=${appearance}&palette=${palette}${query}`, {
    waitUntil: "networkidle",
  })
  await page.waitForTimeout(2500)
  // Start the week view at about 08:00 rather than in the small hours.
  if (view !== "month" && w > 1000) {
    await page.mouse.move(800, 600)
    await page.mouse.wheel(0, 200)
    await page.waitForTimeout(500)
  }
  return page
}

async function selectEvent(page, title) {
  await page.getByText(title, { exact: true }).first().click()
  await page.waitForTimeout(800)
}

const scenes = {
  "week-day": async (b) => {
    const p = await open(b)
    await selectEvent(p, "Quarterly planning")
    return p
  },
  "week-night": async (b) => {
    const p = await open(b, { appearance: "dark" })
    await selectEvent(p, "Quarterly planning")
    return p
  },
  month: (b) => open(b, { view: "month" }),
  search: async (b) => {
    const p = await open(b)
    await p.keyboard.press("Control+k")
    await p.waitForTimeout(300)
    await p.keyboard.type("Lunch with Ana Fri 12:30 at Café Lisboa", { delay: 10 })
    await p.waitForTimeout(900)
    return p
  },
  settings: async (b) => {
    const p = await open(b, { w: 880, h: 640, query: "&appWindow=settings" })
    await p.getByText("Calendars", { exact: true }).first().click()
    await p.waitForTimeout(800)
    return p
  },
  // The night row under the hero: the same open event in each palette.
  "slate-night": async (b) => {
    const p = await open(b, { appearance: "dark", palette: "slate" })
    await selectEvent(p, "Quarterly planning")
    return p
  },
  "pine-night": async (b) => {
    const p = await open(b, { appearance: "dark", palette: "pine" })
    await selectEvent(p, "Quarterly planning")
    return p
  },
  "slate-day": (b) => open(b, { palette: "slate" }),
  "pine-day": (b) => open(b, { palette: "pine" }),
}

const vite = spawn("pnpm", ["exec", "vite", "--port", String(PORT), "--strictPort"], {
  env: { ...process.env, VITE_MOCK_BACKEND: "1" },
  stdio: ["ignore", "pipe", "inherit"],
})
await new Promise((resolve, reject) => {
  vite.stdout.on("data", (d) => String(d).includes("ready in") && resolve())
  vite.on("exit", (code) => reject(new Error(`vite exited (${code})`)))
})

const tmp = mkdtempSync(join(tmpdir(), "solstice-shots-"))
const browser = await chromium.launch({ executablePath: chrome, headless: true })
try {
  for (const [name, make] of Object.entries(scenes)) {
    if (only && name !== only) continue
    const page = await make(browser)
    const png = join(tmp, `${name}.png`)
    await page.screenshot({ path: png })
    await page.context().close()
    // JPEG at 2x: sharp on high-density screens, a fraction of the PNG's size.
    execFileSync("magick", [png, "-strip", "-quality", "86", join(OUT, `${name}.jpg`)])
    console.log(`${OUT}/${name}.jpg`)
  }
} finally {
  await browser.close()
  vite.kill()
}
