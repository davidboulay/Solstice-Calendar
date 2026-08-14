import { openUrl } from "@tauri-apps/plugin-opener"

import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

import type { BusyBlock, PersonAvailability } from "@/rpc/bindings"

import { ArrowRightIcon } from "@/icons/arrow-right"
import { RoomIcon } from "@/icons/room"
import { UserIcon } from "@/icons/user"

/**
 * Somebody else's commitments, over your day column.
 *
 * Two things it deliberately doesn't do. It doesn't shade quiet hours: nothing in
 * the data says when anyone works — Google's free/busy returns blocks of time and
 * nothing else, and its Settings collection has no working hours in it — so a
 * hatch there was decoration pretending to be information.
 *
 * And it never offers to edit. These events aren't yours; the only honest action
 * is opening the event where its organizer can change it.
 *
 * Titles and details appear where the person shares them. Where they share
 * free/busy only, the block is there without a name on it — and stays transparent
 * to clicks, so the slot still belongs to you for dragging out a new event.
 */
export function PeopleBusyLayer({
  people,
  colorOf,
  dayStartMs,
  hourHeight,
  timeFormat,
}: {
  people: PersonAvailability[]
  /** The flashy colour assigned to this person in the sidebar list. */
  colorOf: (email: string) => string
  /** Local midnight of the column's day. */
  dayStartMs: number
  hourHeight: number
  timeFormat: string
}) {
  const visible = people.filter((p) => p.visible)
  if (visible.length === 0) return null

  const dayEndMs = dayStartMs + 24 * 3_600_000
  const top = (ms: number) => ((ms - dayStartMs) / 3_600_000) * hourHeight

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {visible.flatMap((person) => {
        const tint = colorOf(person.email)
        return (
          person.busy
            // Clip to this column: a block can span midnight, and every day in the
            // range gets the same list back.
            .filter((b) => b.end_ms > dayStartMs && b.start_ms < dayEndMs)
            .map((b) => {
              const start = Math.max(b.start_ms, dayStartMs)
              const end = Math.min(b.end_ms, dayEndMs)
              const height = Math.max(3, top(end) - top(start))
              return (
                <BusyTile
                  key={`${person.email}-${b.start_ms}`}
                  block={b}
                  who={person.email}
                  tint={tint}
                  top={top(start)}
                  height={height}
                  timeFormat={timeFormat}
                />
              )
            })
        )
      })}
    </div>
  )
}

function BusyTile({
  block,
  who,
  tint,
  top,
  height,
  timeFormat,
}: {
  block: BusyBlock
  who: string
  tint: string
  top: number
  height: number
  timeFormat: string
}) {
  const style = {
    top,
    height,
    borderColor: tint,
    // Hatched as well as tinted: on a busy week the pattern is what separates
    // their blocks from yours at a glance, even where colours sit side by side.
    backgroundImage: `repeating-linear-gradient(45deg, color-mix(in srgb, ${tint} 34%, transparent) 0 5px, color-mix(in srgb, ${tint} 12%, transparent) 5px 11px)`,
    ["--overlay-tint" as string]: tint,
  }
  const label = (
    <>
      {block.title && height >= 22 && (
        <span
          className="pointer-events-none block truncate px-1 pt-0.5 text-[10px] leading-tight font-medium"
          style={{ color: tint }}
        >
          {block.title}
        </span>
      )}
    </>
  )
  const className =
    "overlay-sheen absolute inset-x-0.5 overflow-hidden rounded-[3px] border-l-[3px]"

  // Nothing shared, nothing to open: it stays scenery, and the slot underneath
  // still belongs to you.
  if (!block.title) {
    return <span aria-hidden className={className} style={style} />
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`${className} pointer-events-auto cursor-pointer text-left`}
          style={style}
          title={`${block.title} — ${who}`}
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[280px] p-3">
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-[13px] font-semibold wrap-anywhere">{block.title}</span>
            <span className="numerical text-xs text-muted-foreground">
              {clock(block.start_ms, timeFormat)} – {clock(block.end_ms, timeFormat)}
            </span>
          </div>

          <div className="flex items-start gap-2 text-xs text-muted-foreground">
            <UserIcon className="mt-px size-3.5 shrink-0" />
            <span className="min-w-0 wrap-anywhere">
              {block.organizer ? `${block.organizer} · ${who}` : who}
            </span>
          </div>

          {block.location && (
            <div className="flex items-start gap-2 text-xs text-muted-foreground">
              <RoomIcon className="mt-px size-3.5 shrink-0" />
              <span className="min-w-0 wrap-anywhere">{block.location}</span>
            </div>
          )}

          {block.description && (
            <p className="max-h-24 overflow-y-auto text-xs whitespace-pre-wrap text-muted-foreground">
              {stripTags(block.description)}
            </p>
          )}

          {/* The only action there is. Someone else's event can't be edited from
              here — Google decides that, not us — so the honest offer is to open
              it where it can be. */}
          {block.html_link && (
            <Button
              variant="secondary"
              size="sm"
              className="gap-1.5 self-start text-xs"
              onClick={() => void openUrl(block.html_link!)}
            >
              Open in Google Calendar
              <ArrowRightIcon className="size-3.5" />
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Descriptions arrive as HTML from Google; this panel shows text. */
function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim()
}

function clock(ms: number, timeFormat: string): string {
  const d = new Date(ms)
  const h = d.getHours()
  const m = d.getMinutes().toString().padStart(2, "0")
  if (timeFormat === "12h") {
    const ampm = h >= 12 ? "PM" : "AM"
    return `${h % 12 || 12}:${m} ${ampm}`
  }
  return `${h.toString().padStart(2, "0")}:${m}`
}
