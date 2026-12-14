import { z } from "zod"

import { useLocalStorage } from "@/hooks/useLocalStorage"

/** Whether the user hid the sidebar (persisted; shared by every caller). */
export function useSidebarCollapsed(): [boolean, (collapsed: boolean) => void] {
  return useLocalStorage("sidebarCollapsed", z.boolean(), false)
}
