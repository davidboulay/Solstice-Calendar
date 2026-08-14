import { useId } from "react"

import { ReminderSelect } from "@/components/event-parts/inputs/ReminderSelect"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import { MEET_OVERLAY_LEAD_CHOICES, useSettings } from "@/contexts/SettingsContext"

export function RemindersPage() {
  return (
    <div className="flex flex-col gap-6">
      <NotificationsSection />
      <DefaultRemindersSection />
    </div>
  )
}

const NotificationsSection = () => {
  const {
    notificationsEnabled,
    setNotificationsEnabled,
    meetOverlayEnabled,
    setMeetOverlayEnabled,
    meetOverlayLeadMinutes,
    setMeetOverlayLeadMinutes,
    meetOverlayShared,
    setMeetOverlayShared,
  } = useSettings()
  const id = useId()
  const overlayId = useId()
  const sharedId = useId()

  return (
    <div className="flex flex-col gap-3 w-[360px]">
      <div className="flex items-center gap-3">
        <Checkbox
          id={id}
          checked={notificationsEnabled}
          onCheckedChange={(checked) => void setNotificationsEnabled(checked === true)}
          className="cursor-pointer"
        />
        <Label htmlFor={id} className="cursor-pointer text-sm">
          Enable notifications
        </Label>
      </div>

      {/* Its own switch: a full-screen window that takes the whole display is a
          far bigger interruption than a notification, and there was no way to
          turn it off short of turning off notifications altogether. */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-3">
          <Checkbox
            id={overlayId}
            checked={notificationsEnabled && meetOverlayEnabled}
            disabled={!notificationsEnabled}
            onCheckedChange={(checked) => void setMeetOverlayEnabled(checked === true)}
            className="cursor-pointer"
          />
          <Label htmlFor={overlayId} className="cursor-pointer text-sm">
            Full-screen alert before a video meeting
          </Label>
        </div>
        <p className="pl-7 text-xs text-muted-foreground">
          Fills the screen before a meeting with a join link, offering Join and Dismiss. It closes
          itself once the meeting is underway.
        </p>

        <div className="flex items-center gap-2 pt-1 pl-7">
          <span className="text-xs text-muted-foreground">Show it</span>
          <Select
            value={String(meetOverlayLeadMinutes)}
            onValueChange={(v) => void setMeetOverlayLeadMinutes(Number(v))}
            disabled={!notificationsEnabled || !meetOverlayEnabled}
          >
            <SelectTrigger className="w-[130px]" ghost={false}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MEET_OVERLAY_LEAD_CHOICES.map((m) => (
                <SelectItem key={m} value={String(m)}>
                  {m === 1 ? "1 minute" : `${m} minutes`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">before it starts</span>
        </div>

        <div className="flex items-start gap-3 pl-7">
          <Checkbox
            id={sharedId}
            checked={meetOverlayShared}
            disabled={!notificationsEnabled || !meetOverlayEnabled}
            onCheckedChange={(checked) => void setMeetOverlayShared(checked === true)}
            className="mt-0.5 cursor-pointer"
          />
          <Label htmlFor={sharedId} className="cursor-pointer text-xs leading-snug">
            Include my other calendars
            <span className="block text-muted-foreground">
              Off by default. Only your main calendar takes over the screen — a shared or team
              calendar is full of meetings that aren't yours to join, even one you own, and each
              would fill the display.
            </span>
          </Label>
        </div>
      </div>
    </div>
  )
}

const DefaultRemindersSection = () => {
  const { defaultReminders, setDefaultReminders } = useSettings()

  return (
    <div className="flex flex-col gap-2 w-[300px]">
      <label className="text-sm">Default reminders</label>
      <ReminderSelect
        reminders={defaultReminders}
        onSelect={(mins) => setDefaultReminders([...defaultReminders, mins])}
        onRemove={(mins) => setDefaultReminders(defaultReminders.filter((m) => m !== mins))}
        placeholder="Add reminder"
        ghost={false}
        withInputGroupAddon={false}
        addon={null}
      />
    </div>
  )
}
