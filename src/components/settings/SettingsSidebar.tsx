import { ComponentType } from "react"

import { SolsticeMark } from "@/components/chrome/SolsticeMark"
import { AboutPage } from "@/components/settings/about/AboutPage"
import { AccountsPage } from "@/components/settings/accounts/AccountsPage"
import { AppearancePage } from "@/components/settings/appearance/AppearancePage"
import { CalendarsPage } from "@/components/settings/calendars/CalendarsPage"
import { DateTimePage } from "@/components/settings/datetime/DateTimePage"
import { GeneralPage } from "@/components/settings/general/GeneralPage"
import { RemindersPage } from "@/components/settings/reminders/RemindersPage"
import { WeatherPage } from "@/components/settings/weather/WeatherPage"

import { IconType } from "@/lib/types"
import { cn } from "@/lib/utils"

import { BellIcon } from "@/icons/bell"
import { CalendarIcon } from "@/icons/calendar"
import { ClockIcon } from "@/icons/clock"
import { PaletteIcon } from "@/icons/palette"
import { QuestionMarkIcon } from "@/icons/question-mark"
import { SettingsIcon } from "@/icons/settings"
import { SunIcon } from "@/icons/sun"
import { UserIcon } from "@/icons/user"

interface NavItem {
  tab: string
  label: string
  /** One line under the page title. */
  description: string
  icon: IconType
  /** The icon tile's color. */
  tint: string
  page: ComponentType
}

export const NAV_ITEMS = [
  {
    tab: "general" as const,
    label: "General",
    description: "Startup, syncing and how the week view stacks all-day events.",
    icon: SettingsIcon,
    tint: "#6b7280",
    page: GeneralPage,
  },
  {
    tab: "datetime" as const,
    label: "Date & Time",
    description: "Time format, first day of the week and extra time zones.",
    icon: ClockIcon,
    tint: "#3f86c4",
    page: DateTimePage,
  },
  {
    tab: "accounts" as const,
    label: "Accounts",
    description: "Google, Microsoft, iCloud and local calendars.",
    icon: UserIcon,
    tint: "#2f9e6e",
    page: AccountsPage,
  },
  {
    tab: "calendars" as const,
    label: "Calendars",
    description: "Which calendars show, their colors, and the default for new events.",
    icon: CalendarIcon,
    tint: "#b0392a",
    page: CalendarsPage,
  },
  {
    tab: "reminders" as const,
    label: "Reminders",
    description: "Notifications and the reminders new events get.",
    icon: BellIcon,
    tint: "#e07a1f",
    page: RemindersPage,
  },
  {
    tab: "weather" as const,
    label: "Weather",
    description: "The forecast in the day headers, and where it's for.",
    icon: SunIcon,
    tint: "#e99a10",
    page: WeatherPage,
  },
  {
    tab: "appearance" as const,
    label: "Appearance",
    description: "Theme (Solstice, Slate or Pine) and Light, Dark or Auto.",
    icon: PaletteIcon,
    tint: "#8b5cc6",
    page: AppearancePage,
  },
  {
    tab: "about" as const,
    label: "About",
    description: "Version, updates and links.",
    icon: QuestionMarkIcon,
    tint: "#6b7280",
    page: AboutPage,
  },
] satisfies NavItem[]

export type SettingsTab = (typeof NAV_ITEMS)[number]["tab"]

export function SettingsSidebar({
  activeTab,
  onTabChange,
}: {
  activeTab: SettingsTab
  onTabChange: (tab: SettingsTab) => void
}) {
  return (
    <nav className="flex w-[232px] shrink-0 flex-col gap-0.5 border-r border-divider bg-surface-sidebar px-3 pt-10 pb-4">
      <div className="flex items-center gap-2.5 px-2 pb-4">
        <SolsticeMark className="size-6" />
        <span className="text-[15px] font-semibold heading">Settings</span>
      </div>
      {NAV_ITEMS.map((item) => (
        <SidebarItem
          key={item.tab}
          item={item}
          isActive={activeTab === item.tab}
          onClick={() => onTabChange(item.tab)}
        />
      ))}
    </nav>
  )
}

function SidebarItem({
  item,
  isActive,
  onClick,
}: {
  item: (typeof NAV_ITEMS)[number]
  isActive: boolean
  onClick: () => void
}) {
  const { label, icon: Icon, tint } = item
  return (
    <button
      onClick={onClick}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "flex h-9 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-today",
        isActive
          ? "bg-background font-medium text-foreground shadow-input-border"
          : "text-foreground/80 hover:bg-hover",
      )}
    >
      {/* The icon on a small colored tile, as system settings apps do. */}
      <span
        className="grid size-6 shrink-0 place-items-center rounded-md text-white"
        style={{ backgroundColor: tint }}
      >
        <Icon className="size-3.5" />
      </span>
      {label}
    </button>
  )
}
