# Solstice appearances

The app ships exactly two themes — **Solstice Day** (`solstice-day.css`) and
**Solstice Night** (`solstice-night.css`) — selected by the Appearance setting
(Light / Dark / System). "System" follows the OS dark-mode setting live.

## How it works

- Each theme file is a `[data-theme="…"]` block setting the primitive tokens
  (colors, radii, fonts, and the Solstice surface tokens).
- `src/themes/manifest.ts` maps a resolved appearance (light/dark) to its
  theme id and flash-prevention background.
- `src/hooks/useTheme.ts` is the single mutator: it resolves the appearance
  (listening to `prefers-color-scheme` and Tauri theme events for System),
  sets `body[data-theme]`, and persists the choice to
  `~/.config/solstice/config.toml` (localStorage is only a flash cache read by
  the inline script in `index.html`).
- Derived tokens (`--hover`, `--card`, `--secondary`, …) are computed in
  `src/global.css` from `--hover-tint`/`--hover-mix`. Tokens the theme files
  set explicitly (`--divider`, `--primary-foreground`, `--tab-list-shadow`)
  are NOT re-derived there.

## Changing the palette

Edit both theme files together — they share one warm hue family and the same
`--today` red (the accent used by the now-line, today markers, and the logo
mark). If you change `--background`, update the matching hex in
`manifest.ts` (`THEME_BACKGROUND`) and the inline script in `index.html`.
