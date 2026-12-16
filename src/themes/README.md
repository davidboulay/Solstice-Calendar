# Solstice appearances

The app ships three palettes, each with a Day and a Night file:

| Palette  | Day                | Night                | Accent (`--today`) |
| -------- | ------------------ | -------------------- | ------------------ |
| Solstice | `solstice-day.css` | `solstice-night.css` | clay red           |
| Slate    | `slate-day.css`    | `slate-night.css`    | steel blue         |
| Pine     | `pine-day.css`     | `pine-night.css`     | pine green         |

Settings → Appearance picks the palette (`palette` in config.toml) and the
mode (Light / Dark / Auto, stored as `appearance` light/dark/system). Auto
follows the OS dark-mode setting live. The theme id is `<palette>-<day|night>`.

## How it works

- Each theme file is a `[data-theme="…"]` block setting the primitive tokens
  (colors, radii, fonts, and the Solstice surface tokens).
- `src/themes/manifest.ts` lists the palettes, builds the theme id from a
  palette and a resolved appearance, and holds the flash-prevention backgrounds.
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

Event tiles mix into `--event-surface` / `--event-ink`, which every palette sets
to the Solstice values, so tiles look the same in every theme.

Edit a palette's Day and Night files together: they share one hue family and
an accent (`--today`, used by the now line, today markers and the logo mark).
If you change a `--background`, update the matching hex in `manifest.ts`
(`THEME_BACKGROUND`) and the inline script in `index.html`. A new palette also
needs its files imported in `src/global.css`, an entry in `PALETTES`, and the
`set_palette` check in `src-tauri/src/routes/config.rs`.

## Custom accent

Settings → Appearance → _Accent color_ can replace the palette's `--today`
with one of the swatches in `ACCENTS` (`src/themes/manifest.ts`), stored as
`accent` in config.toml (`null` = the palette's own). `useTheme` sets it as an
inline `--today` on `<body>`, lifted toward white in Night by `accentValue`;
the inline script in `index.html` applies it before first paint. Scoped
previews (`data-theme` on their own box) only show it when passed `accent`.
