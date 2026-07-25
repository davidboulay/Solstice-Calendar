import { useTheme } from "@/hooks/useTheme"
import { cn } from "@/lib/utils"

import { CheckIcon } from "@/icons/check"
import type { Appearance, ThemeId } from "@/themes/manifest"

const OPTIONS: { value: Appearance; label: string; description: string }[] = [
  { value: "light", label: "Light", description: "Solstice Day, always" },
  { value: "dark", label: "Dark", description: "Solstice Night, always" },
  { value: "system", label: "System", description: "Follow the system's dark-mode setting" },
]

export function AppearancePage() {
  const { appearance, resolved, setAppearance } = useTheme()

  return (
    <div className="flex flex-col gap-3 max-w-[500px]">
      <div className="grid grid-cols-3 gap-3">
        {OPTIONS.map((option) => {
          const isActive = appearance === option.value
          return (
            <button
              key={option.value}
              onClick={() => setAppearance(option.value)}
              className={cn(
                "relative flex flex-col gap-2 p-3 rounded-md border-2 text-left transition-colors cursor-pointer",
                isActive ? "border-primary" : "border-transparent hover:bg-secondary",
              )}
            >
              {option.value === "system" ? (
                <SplitPreview />
              ) : (
                <Preview themeId={option.value === "light" ? "solstice-day" : "solstice-night"} />
              )}
              <span className="text-sm">{option.label}</span>
              <span className="text-xs text-muted-foreground -mt-2">{option.description}</span>

              {isActive && (
                <div className="absolute top-1 right-1 size-5 rounded-full text-primary-foreground flex justify-center items-center bg-primary">
                  <CheckIcon className="w-4" />
                </div>
              )}
            </button>
          )
        })}
      </div>
      {appearance === "system" && (
        <p className="text-xs text-muted-foreground">
          Currently following the system: {resolved === "dark" ? "Solstice Night" : "Solstice Day"}.
        </p>
      )}
    </div>
  )
}

// A miniature of the Solstice mark over its calendar surfaces, scoped to the
// given theme so the tile previews the palette regardless of the live one.
const Preview = ({ themeId, className }: { themeId: ThemeId; className?: string }) => (
  <div
    data-theme={themeId}
    className={cn(
      "h-20 rounded-sm border border-divider bg-background p-3 flex flex-col gap-2 w-full",
      className,
    )}
  >
    <div className="flex items-center gap-2">
      <div className="size-3 rounded-circle bg-today" />
      <div className="grow h-[3px] rounded bg-foreground" />
    </div>
    <div className="grow flex gap-1.5">
      <div className="grow rounded-xs bg-(--surface-sidebar)" />
      <div className="grow rounded-xs bg-(--surface-grid) border border-divider" />
      <div className="grow rounded-xs bg-(--surface-today)" />
    </div>
  </div>
)

// System = half Day, half Night.
const SplitPreview = () => (
  <div className="h-20 w-full relative overflow-hidden rounded-sm">
    <Preview themeId="solstice-day" className="absolute inset-0" />
    <div className="absolute inset-y-0 right-0 w-1/2 overflow-hidden">
      <div className="absolute inset-y-0 right-0 w-[200%]">
        <Preview themeId="solstice-night" className="absolute inset-0" />
      </div>
    </div>
  </div>
)
