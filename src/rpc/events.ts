// Events triggered by SettingsWindow that update the view in AppWindow
export const TIME_FORMAT_CHANGED = "time-format-changed"
export const DEFAULT_REMINDERS_CHANGED = "default-reminders-changed"
export const DEFAULT_CALENDAR_CHANGED = "default-calendar-changed"
// Calendar/event data changed (sync completed, account added…) — reload views.
export const CALENDAR_DATA_CHANGED = "calendar-data-changed"
export const APPEARANCE_CHANGED = "appearance-changed"
export const PALETTE_CHANGED = "palette-changed"
export const ACCENT_CHANGED = "accent-changed"
export const NOTIFICATIONS_ENABLED_CHANGED = "notifications-enabled-changed"
export const AUTO_SYNC_ENABLED_CHANGED = "auto-sync-enabled-changed"
export const START_AT_LOGIN_CHANGED = "start-at-login-changed"
export const EXTRA_TIMEZONES_CHANGED = "extra-timezones-changed"
export const TIMEZONE_LABELS_CHANGED = "timezone-labels-changed"
export const WEATHER_SETTINGS_CHANGED = "weather-settings-changed"
export const MEET_OVERLAY_ENABLED_CHANGED = "meet-overlay-enabled-changed"
export const MEET_OVERLAY_LEAD_CHANGED = "meet-overlay-lead-changed"
export const MEET_OVERLAY_SHARED_CHANGED = "meet-overlay-shared-changed"
// Local-only calendar customizations (kept in localStorage) that the main
// window's sidebar/views must reflect when edited from the Settings window.
export const ACCOUNT_NAME_OVERRIDES_CHANGED = "account-name-overrides-changed"
export const CALENDAR_COLOR_OVERRIDES_CHANGED = "calendar-color-overrides-changed"
export const CALENDAR_NAME_OVERRIDES_CHANGED = "calendar-name-overrides-changed"
// User-set sidebar ordering and the "removed from sidebar" set (both in
// localStorage) — mirrored so reordering in the main window and restoring in
// the Settings window stay in sync.
export const CALENDAR_ORDER_CHANGED = "calendar-order-changed"
export const ACCOUNT_ORDER_CHANGED = "account-order-changed"
export const SIDEBAR_HIDDEN_CHANGED = "sidebar-hidden-changed"
