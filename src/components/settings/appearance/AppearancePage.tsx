import { type ReactNode, useEffect, useState } from "react"

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

import { rpc } from "@/rpc"
import type { TrayIconStyle } from "@/rpc/bindings"

import { useTheme } from "@/hooks/useTheme"
import { cn } from "@/lib/utils"

import { CheckIcon } from "@/icons/check"
import {
  ACCENTS,
  type Appearance,
  accentValue,
  PALETTE_LABEL,
  PALETTES,
  type Palette,
  type ThemeId,
  themeId,
} from "@/themes/manifest"

const MODES: { value: Appearance; label: string; description: string }[] = [
  { value: "light", label: "Light", description: "Day, always" },
  { value: "dark", label: "Dark", description: "Night, always" },
  { value: "system", label: "Auto", description: "Follow the system's dark mode" },
]

const PALETTE_DESCRIPTION: Record<Palette, string> = {
  solstice: "Warm paper, clay red",
  slate: "Gray-blue, steel blue",
  pine: "Green-gray, pine green",
}

export function AppearancePage() {
  const { appearance, resolved, setAppearance, palette, setPalette, accent, setAccent } = useTheme()
  // Previews carry the custom accent too, so they show what the app will.
  const accentFor = (mode: "light" | "dark") => (accent ? accentValue(accent, mode) : undefined)

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">Theme</h2>
        <div className="grid grid-cols-3 gap-3">
          {PALETTES.map((p) => (
            <Choice
              key={p}
              active={palette === p}
              onClick={() => setPalette(p)}
              label={PALETTE_LABEL[p]}
              description={PALETTE_DESCRIPTION[p]}
            >
              <Preview themeId={themeId(p, resolved)} accent={accentFor(resolved)} />
            </Choice>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">Mode</h2>
        <div className="grid grid-cols-3 gap-3">
          {MODES.map((mode) => (
            <Choice
              key={mode.value}
              active={appearance === mode.value}
              onClick={() => setAppearance(mode.value)}
              label={mode.label}
              description={mode.description}
            >
              {mode.value === "system" ? (
                <SplitPreview palette={palette} accentFor={accentFor} />
              ) : (
                <Preview themeId={themeId(palette, mode.value)} accent={accentFor(mode.value)} />
              )}
            </Choice>
          ))}
        </div>
        {appearance === "system" && (
          <p className="text-xs text-muted-foreground">
            Currently following the system: {PALETTE_LABEL[palette]}{" "}
            {resolved === "dark" ? "Night" : "Day"}.
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">Accent color</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Swatch
            active={accent === null}
            label={`${PALETTE_LABEL[palette]} default`}
            onClick={() => setAccent(null)}
          >
            <span
              data-theme={themeId(palette, resolved)}
              className="size-full rounded-full bg-today"
            />
          </Swatch>
          <span className="mx-1 h-6 w-px bg-divider" />
          {ACCENTS.map((a) => (
            <Swatch
              key={a.hex}
              active={accent === a.hex}
              label={a.label}
              onClick={() => setAccent(a.hex)}
            >
              <span
                className="size-full rounded-full"
                style={{ backgroundColor: accentValue(a.hex, resolved) }}
              />
            </Swatch>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Used for today, the now line, selections and buttons, in every theme.{" "}
          {accent
            ? `${ACCENTS.find((a) => a.hex === accent)?.label ?? "Custom"}.`
            : `The ${PALETTE_LABEL[palette]} palette's own.`}
        </p>
      </section>

      <TraySection />
    </div>
  )
}

const TRAY_STYLES: { value: TrayIconStyle; label: string; description: string }[] = [
  { value: "date", label: "Date", description: "Today's date on a tile" },
  { value: "calendar", label: "Calendar page", description: "A page with a large date" },
  { value: "logo", label: "Logo", description: "The Solstice sun, no date" },
  { value: "mono", label: "Monochrome", description: "Matches plain panel icons" },
]

// The tray icon, rendered by the app itself so each preview is exactly what
// the panel will show. Previews sit on a dark and a light strip, like panels.
function TraySection() {
  const [style, setStyle] = useState<TrayIconStyle | null>(null)
  const [previews, setPreviews] = useState<Partial<Record<TrayIconStyle, [string, string]>>>({})

  useEffect(() => {
    void rpc.config.get_tray_style().then(setStyle)
  }, [])

  useEffect(() => {
    let cancelled = false
    void Promise.all(
      TRAY_STYLES.map(async ({ value }) => {
        const [dark, light] = await Promise.all([
          rpc.config.tray_preview(value, true),
          rpc.config.tray_preview(value, false),
        ])
        return [value, [dark, light]] as const
      }),
    ).then((entries) => {
      if (!cancelled) setPreviews(Object.fromEntries(entries))
    })
    return () => {
      cancelled = true
    }
  }, [])

  const choose = (value: TrayIconStyle) => {
    setStyle(value)
    void rpc.config.set_tray_style(value)
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-medium">Tray icon</h2>
      <div className="grid grid-cols-4 gap-3">
        {TRAY_STYLES.map((option) => {
          const pair = previews[option.value]
          return (
            <Choice
              key={option.value}
              active={style === option.value}
              onClick={() => choose(option.value)}
              label={option.label}
              description={option.description}
            >
              <div className="grid h-16 w-full grid-cols-2 overflow-hidden rounded-lg border border-divider">
                <div className="grid place-items-center bg-[#1f1f22]">
                  {pair && <img src={pair[0]} alt="" className="size-7" />}
                </div>
                <div className="grid place-items-center bg-[#ececef]">
                  {pair && <img src={pair[1]} alt="" className="size-7" />}
                </div>
              </div>
            </Choice>
          )
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Always in the Solstice red, whatever the theme. A dot shows when an invitation is waiting.
      </p>
    </section>
  )
}

function Choice({
  active,
  onClick,
  label,
  description,
  children,
}: {
  active: boolean
  onClick: () => void
  label: string
  description: string
  children: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "relative flex cursor-pointer flex-col gap-2 rounded-xl p-2 pb-3 text-left transition-colors",
        active ? "ring-2 ring-today" : "ring-1 ring-divider hover:bg-hover",
      )}
    >
      {children}
      <span className="flex flex-col px-1">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </span>
      {active && (
        <span className="absolute top-3 right-3 grid size-5 place-items-center rounded-full bg-today text-white">
          <CheckIcon className="w-3.5" />
        </span>
      )}
    </button>
  )
}

function Swatch({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          onClick={onClick}
          aria-pressed={active}
          aria-label={label}
          className={cn(
            "relative grid size-8 cursor-pointer place-items-center rounded-full p-1 transition-shadow",
            active ? "ring-2 ring-today" : "ring-1 ring-divider hover:ring-foreground/30",
          )}
        >
          {children}
          {active && (
            <CheckIcon className="absolute w-3.5 text-white drop-shadow-[0_0_1px_rgba(0,0,0,0.5)]" />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

// A miniature of the window (sidebar, grid with today's column, an event),
// scoped to the given theme so the tile previews it whatever the live one is.
const Preview = ({
  themeId,
  accent,
  className,
}: {
  themeId: ThemeId
  /** A custom accent to show instead of the palette's. */
  accent?: string
  className?: string
}) => (
  <div
    data-theme={themeId}
    style={accent ? ({ "--today": accent } as React.CSSProperties) : undefined}
    className={cn(
      "flex h-24 w-full overflow-hidden rounded-lg border border-divider bg-background",
      className,
    )}
  >
    <div className="flex w-1/4 flex-col gap-1.5 bg-(--surface-sidebar) p-2">
      <div className="size-3 rounded-[3px] bg-today" />
      <div className="h-1 w-full rounded bg-foreground/20" />
      <div className="h-1 w-2/3 rounded bg-foreground/20" />
    </div>
    <div className="flex grow flex-col">
      <div className="flex h-5 items-center gap-1 border-b border-divider px-2">
        <div className="h-1 w-6 rounded bg-foreground/60" />
      </div>
      <div className="flex grow gap-px bg-divider">
        <div className="grow bg-(--surface-grid)" />
        <div className="relative grow bg-(--surface-grid)">
          <div className="absolute inset-x-0.5 top-2 h-5 rounded-[3px] bg-today/25" />
        </div>
        <div className="relative grow bg-(--surface-grid)">
          <div className="absolute inset-x-0 top-6 h-px bg-today" />
        </div>
        <div className="grow bg-(--surface-weekend)" />
      </div>
    </div>
  </div>
)

// Auto = half Day, half Night of the chosen palette.
const SplitPreview = ({
  palette,
  accentFor,
}: {
  palette: Palette
  accentFor: (mode: "light" | "dark") => string | undefined
}) => (
  <div className="relative h-24 w-full overflow-hidden rounded-lg">
    <Preview
      themeId={themeId(palette, "light")}
      accent={accentFor("light")}
      className="absolute inset-0"
    />
    <div className="absolute inset-y-0 right-0 w-1/2 overflow-hidden">
      <div className="absolute inset-y-0 right-0 w-[200%]">
        <Preview
          themeId={themeId(palette, "dark")}
          accent={accentFor("dark")}
          className="absolute inset-0"
        />
      </div>
    </div>
  </div>
)
