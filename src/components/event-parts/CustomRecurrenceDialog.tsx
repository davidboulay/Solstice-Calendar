import { useEffect, useState } from "react"
import { RRule, RRuleSet, Weekday } from "rrule"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import { cn } from "@/lib/utils"

type Freq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"
type MonthlyMode = "onDays" | "onThe"

// UI weekday order Mon…Sun, aligned with rrule's weekday constants.
const WEEKDAYS: Weekday[] = [RRule.MO, RRule.TU, RRule.WE, RRule.TH, RRule.FR, RRule.SA, RRule.SU]
const WEEKDAY_LABELS = ["M", "T", "W", "T", "F", "S", "S"]
const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]
const ORDINALS: { value: number; label: string }[] = [
  { value: 1, label: "first" },
  { value: 2, label: "second" },
  { value: 3, label: "third" },
  { value: 4, label: "fourth" },
  { value: -1, label: "last" },
]
// The "…day" selector: a specific weekday, or the "day / weekday / weekend day"
// aggregates that expand to BYSETPOS rules.
const ONTHE_TARGETS: { value: string; label: string }[] = [
  { value: "day", label: "day" },
  { value: "weekday", label: "weekday" },
  { value: "weekend", label: "weekend day" },
  { value: "MO", label: "Monday" },
  { value: "TU", label: "Tuesday" },
  { value: "WE", label: "Wednesday" },
  { value: "TH", label: "Thursday" },
  { value: "FR", label: "Friday" },
  { value: "SA", label: "Saturday" },
  { value: "SU", label: "Sunday" },
]

interface State {
  freq: Freq
  interval: number
  weekdays: number[] // indices into WEEKDAYS (Mon=0…Sun=6), weekly
  monthlyMode: MonthlyMode
  monthDays: number[] // 1…31, monthly "on days"
  months: number[] // 1…12, yearly
  yearlyOnThe: boolean
  ordinal: number // 1..4 | -1
  target: string // ONTHE_TARGETS value
}

const DEFAULT_STATE: State = {
  freq: "WEEKLY",
  interval: 1,
  weekdays: [0],
  monthlyMode: "onDays",
  monthDays: [1],
  months: [1],
  yearlyOnThe: false,
  ordinal: 1,
  target: "MO",
}

function firstRule(value: RRule | RRuleSet | null): RRule | null {
  if (!value) return null
  if (value instanceof RRuleSet) return value.rrules()[0] ?? null
  return value
}

/** Seed the editor's state from an existing rule (best-effort). */
function ruleToState(value: RRule | RRuleSet | null): State {
  const rule = firstRule(value)
  if (!rule) return DEFAULT_STATE
  const o = rule.options
  const freq: Freq =
    o.freq === RRule.DAILY
      ? "DAILY"
      : o.freq === RRule.MONTHLY
        ? "MONTHLY"
        : o.freq === RRule.YEARLY
          ? "YEARLY"
          : "WEEKLY"

  // rrule normalizes byweekday to numbers (0=Mon…6=Sun); nth lives on `bynweekday`.
  const nweekday = (o as { bynweekday?: number[][] }).bynweekday ?? []
  const plainWeekdays = Array.isArray(o.byweekday) ? (o.byweekday as number[]) : []
  const monthDays = (o.bymonthday ?? []).filter((d) => d > 0)
  const months = o.bymonth ?? []
  const setpos = o.bysetpos ?? []

  const s: State = { ...DEFAULT_STATE, freq, interval: o.interval || 1 }
  if (plainWeekdays.length) s.weekdays = plainWeekdays

  if (freq === "MONTHLY" || freq === "YEARLY") {
    if (months.length) s.months = months
    if (nweekday.length) {
      // e.g. [[weekdayNum, nth]] → "on the <nth> <weekday>"
      const [wd, nth] = nweekday[0]
      s.ordinal = nth
      s.target = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"][wd] ?? "MO"
      s.monthlyMode = "onThe"
      s.yearlyOnThe = true
    } else if (setpos.length && plainWeekdays.length) {
      s.ordinal = setpos[0]
      const set = new Set(plainWeekdays)
      s.target = set.has(5) || set.has(6) ? "weekend" : "weekday"
      s.monthlyMode = "onThe"
      s.yearlyOnThe = true
    } else if (monthDays.length && freq === "MONTHLY") {
      s.monthDays = monthDays
      s.monthlyMode = "onDays"
    }
  }
  return s
}

/** Build an RRule from the editor state. */
function stateToRule(s: State): RRule {
  const opts: Partial<ConstructorParameters<typeof RRule>[0]> = {
    interval: Math.max(1, s.interval),
  }
  const onTheBits = () => {
    if (s.target === "day") {
      opts.bymonthday = [s.ordinal === -1 ? -1 : s.ordinal]
    } else if (s.target === "weekday") {
      opts.byweekday = [RRule.MO, RRule.TU, RRule.WE, RRule.TH, RRule.FR]
      opts.bysetpos = [s.ordinal]
    } else if (s.target === "weekend") {
      opts.byweekday = [RRule.SA, RRule.SU]
      opts.bysetpos = [s.ordinal]
    } else {
      const idx = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"].indexOf(s.target)
      opts.byweekday = [WEEKDAYS[idx < 0 ? 0 : idx].nth(s.ordinal)]
    }
  }

  switch (s.freq) {
    case "DAILY":
      opts.freq = RRule.DAILY
      break
    case "WEEKLY":
      opts.freq = RRule.WEEKLY
      if (s.weekdays.length) opts.byweekday = s.weekdays.map((i) => WEEKDAYS[i])
      break
    case "MONTHLY":
      opts.freq = RRule.MONTHLY
      if (s.monthlyMode === "onDays") {
        opts.bymonthday = s.monthDays.length ? s.monthDays : [1]
      } else {
        onTheBits()
      }
      break
    case "YEARLY":
      opts.freq = RRule.YEARLY
      if (s.months.length) opts.bymonth = s.months
      if (s.yearlyOnThe) onTheBits()
      break
  }
  return new RRule(opts)
}

function toggle(list: number[], v: number): number[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v].sort((a, b) => a - b)
}

const unitFor: Record<Freq, string> = {
  DAILY: "day",
  WEEKLY: "week",
  MONTHLY: "month",
  YEARLY: "year",
}

export function CustomRecurrenceDialog({
  open,
  initial,
  onClose,
  onConfirm,
}: {
  open: boolean
  initial: RRule | RRuleSet | null
  onClose: () => void
  onConfirm: (rule: RRule) => void
}) {
  const [s, setS] = useState<State>(DEFAULT_STATE)

  // Re-seed each time the dialog opens.
  useEffect(() => {
    if (open) setS(ruleToState(initial))
  }, [open, initial])

  const set = <K extends keyof State>(key: K, value: State[K]) =>
    setS((p) => ({ ...p, [key]: value }))

  const gridCell =
    "flex items-center justify-center text-sm rounded-md border border-transparent cursor-pointer select-none transition-colors"

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Custom recurrence</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {/* Frequency */}
          <div className="flex items-center gap-3">
            <span className="w-20 text-sm text-muted-foreground">Frequency</span>
            <Select value={s.freq} onValueChange={(v) => set("freq", v as Freq)}>
              <SelectTrigger className="flex-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="DAILY">Daily</SelectItem>
                <SelectItem value="WEEKLY">Weekly</SelectItem>
                <SelectItem value="MONTHLY">Monthly</SelectItem>
                <SelectItem value="YEARLY">Yearly</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Every N <unit> */}
          <div className="flex items-center gap-3">
            <span className="w-20 text-sm text-muted-foreground">Every</span>
            <Input
              ghost={false}
              type="number"
              min={1}
              max={999}
              value={s.interval}
              onChange={(e) => set("interval", Math.max(1, parseInt(e.target.value || "1", 10)))}
              className="w-20"
            />
            <span className="text-sm">
              {unitFor[s.freq]}
              {s.interval > 1 ? "s" : ""}
            </span>
          </div>

          {/* Weekly: weekday toggles */}
          {s.freq === "WEEKLY" && (
            <div className="grid grid-cols-7 gap-1">
              {WEEKDAY_LABELS.map((label, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => set("weekdays", toggle(s.weekdays, i))}
                  className={cn(
                    gridCell,
                    "h-9",
                    s.weekdays.includes(i)
                      ? "bg-primary text-primary-foreground"
                      : "bg-secondary hover:border-input",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {/* Monthly: on days / on the */}
          {s.freq === "MONTHLY" && (
            <div className="flex flex-col gap-3">
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="radio"
                  checked={s.monthlyMode === "onDays"}
                  onChange={() => set("monthlyMode", "onDays")}
                  className="accent-primary"
                />
                On days
              </label>
              {s.monthlyMode === "onDays" && (
                <div className="grid grid-cols-7 gap-1">
                  {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => set("monthDays", toggle(s.monthDays, d))}
                      className={cn(
                        gridCell,
                        "h-8 text-xs",
                        s.monthDays.includes(d)
                          ? "bg-primary text-primary-foreground"
                          : "bg-secondary hover:border-input",
                      )}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              )}
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="radio"
                  checked={s.monthlyMode === "onThe"}
                  onChange={() => set("monthlyMode", "onThe")}
                  className="accent-primary"
                />
                On the
              </label>
              {s.monthlyMode === "onThe" && <OnTheRow s={s} set={set} />}
            </div>
          )}

          {/* Yearly: month grid + optional "on the" */}
          {s.freq === "YEARLY" && (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-4 gap-1">
                {MONTH_LABELS.map((label, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => set("months", toggle(s.months, i + 1))}
                    className={cn(
                      gridCell,
                      "h-11",
                      s.months.includes(i + 1)
                        ? "bg-primary text-primary-foreground"
                        : "bg-secondary hover:border-input",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={s.yearlyOnThe}
                  onChange={(e) => set("yearlyOnThe", e.target.checked)}
                  className="accent-primary"
                />
                On the
              </label>
              {s.yearlyOnThe && <OnTheRow s={s} set={set} />}
            </div>
          )}
        </div>

        <DialogFooter className="flex gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onConfirm(stateToRule(s))}>OK</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// The "[ordinal] [day/weekday/…]" pair used by monthly & yearly "on the".
function OnTheRow({
  s,
  set,
}: {
  s: State
  set: <K extends keyof State>(key: K, value: State[K]) => void
}) {
  return (
    <div className="flex items-center gap-2">
      <Select value={String(s.ordinal)} onValueChange={(v) => set("ordinal", parseInt(v, 10))}>
        <SelectTrigger className="flex-1">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ORDINALS.map((o) => (
            <SelectItem key={o.value} value={String(o.value)}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={s.target} onValueChange={(v) => set("target", v)}>
        <SelectTrigger className="flex-1">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ONTHE_TARGETS.map((t) => (
            <SelectItem key={t.value} value={t.value}>
              {t.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
