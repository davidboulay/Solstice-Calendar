//! System-tray icon, in the style picked in Settings → Appearance
//! (`tray_style` in config.toml), always in the Solstice red, plus a
//! dot when a notification (a pending invitation) is waiting:
//!
//! - `date`: today's day above the logo bar, on an accent tile (the original).
//! - `calendar`: a small calendar page, accent header with two rings and the
//!   day in large ink numerals on paper.
//! - `logo`: the Solstice mark (the Apex sun), no date.
//! - `mono`: the day and bar alone, in the panel's text colour, no tile, to sit
//!   with monochrome tray icons.
//!
//! The design spec ships this as 31 symbolic SVGs behind a daily-relinked
//! theme icon, but Tauri trays take a rendered image, not an icon name, so we
//! render the same mark live instead: the 60s refresh loop re-reads the date
//! (covering midnight, resume and timezone changes) and the system scheme
//! (pixmaps can't be compositor-recoloured the way symbolic icons are).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use chrono::{Datelike, Local};
use tauri::image::Image;
use tauri::{AppHandle, Manager};
use solstice_config::SolsticeConfig;
use tiny_skia::{FillRule, LineCap, Paint, PathBuilder, Pixmap, Rect, Stroke, Transform};

pub const TRAY_ID: &str = "solstice-tray";
const SIZE: u32 = 64;
/// The mark is drawn on a 16-unit grid (whole-unit skeleton), scaled up.
const UNIT: f32 = SIZE as f32 / 16.0;

static APP: OnceLock<AppHandle> = OnceLock::new();
static PENDING: AtomicBool = AtomicBool::new(false);

/// Remember the app handle so background updates can reach the tray.
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// Set whether a notification is pending (toggles the dot) and refresh.
pub fn set_pending(pending: bool) {
    if PENDING.swap(pending, Ordering::Relaxed) != pending {
        refresh();
    }
}

/// Re-render the tray icon for today's date + current pending state. Tray
/// updates must run on the main (GTK) thread.
pub fn refresh() {
    let Some(app) = APP.get() else { return };
    let app = app.clone();
    let day = Local::now().day();
    let pending = PENDING.load(Ordering::Relaxed);
    let config = SolsticeConfig::load();
    let style = TrayStyle::parse(&config.tray_style);
    let for_closure = app.clone();
    let _ = app.run_on_main_thread(move || {
        // Panels follow the OS scheme: light foreground on a dark panel and
        // vice versa. Fall back to a light mark (dark panels dominate).
        let dark_panel = for_closure
            .get_webview_window("main")
            .and_then(|w| w.theme().ok())
            .map(|t| t == tauri::Theme::Dark)
            .unwrap_or(true);
        if let Some(tray) = for_closure.tray_by_id(TRAY_ID) {
            let _ = tray.set_icon(Some(render(style, day, pending, dark_panel)));
        }
    });
}

/// Squared seven-segment skeleton digits on the spec's grid: glyph box
/// 4.6u × 6.7u, stems 1.5u wide, bars 1.4u tall. A real typeface
/// disintegrates below ~9px; the skeleton keeps every stem on the grid.
/// Each digit is a set of rects (x, y, w, h) in glyph-box units.
fn digit_rects(d: u32) -> &'static [(f32, f32, f32, f32)] {
    const W: f32 = 4.6; // glyph width
    const H: f32 = 6.7; // glyph height
    const S: f32 = 1.5; // stem width
    const B: f32 = 1.4; // bar height
    const HH: f32 = H / 2.0; // half height (stem span)
    const MY: f32 = HH - B / 2.0; // middle bar y
    const RX: f32 = W - S; // right stem x

    // Segments: top/mid/bottom bars, four half-height stems.
    const TOP: (f32, f32, f32, f32) = (0.0, 0.0, W, B);
    const MID: (f32, f32, f32, f32) = (0.0, MY, W, B);
    const BOT: (f32, f32, f32, f32) = (0.0, H - B, W, B);
    const TL: (f32, f32, f32, f32) = (0.0, 0.0, S, HH);
    const TR: (f32, f32, f32, f32) = (RX, 0.0, S, HH);
    const BL: (f32, f32, f32, f32) = (0.0, HH, S, HH);
    const BR: (f32, f32, f32, f32) = (RX, HH, S, HH);
    // "1" is a single centred full-height stem.
    const CENTER: (f32, f32, f32, f32) = ((W - S) / 2.0, 0.0, S, H);

    match d {
        0 => &[TOP, BOT, TL, TR, BL, BR],
        1 => &[CENTER],
        2 => &[TOP, TR, MID, BL, BOT],
        3 => &[TOP, TR, MID, BR, BOT],
        4 => &[TL, TR, MID, BR],
        5 => &[TOP, TL, MID, BR, BOT],
        6 => &[TOP, TL, MID, BL, BR, BOT],
        7 => &[TOP, TR, BR],
        8 => &[TOP, MID, BOT, TL, TR, BL, BR],
        _ => &[TOP, TL, TR, MID, BR, BOT], // 9
    }
}

/// Render the panel mark like the mini calendar's today tile: a solid
/// The tray icon styles; the config stores the lower-case name.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TrayStyle {
    Date,
    Calendar,
    Logo,
    Mono,
}

impl TrayStyle {
    pub fn parse(s: &str) -> Self {
        match s {
            "calendar" => Self::Calendar,
            "logo" => Self::Logo,
            "mono" => Self::Mono,
            _ => Self::Date,
        }
    }
}

type Rgb = (u8, u8, u8);
const PAPER: Rgb = (0xF6, 0xF4, 0xF1);
const INK: Rgb = (0x2B, 0x23, 0x18);

/// The Solstice red: the tray keeps it whatever the app's theme.
const ACCENT: Rgb = (0xB0, 0x39, 0x2A);

fn paint((r, g, b): Rgb, alpha: u8) -> Paint<'static> {
    let mut p = Paint::default();
    p.set_color_rgba8(r, g, b, alpha);
    p.anti_alias = true;
    p
}

/// Fill a rect given in grid units.
fn fill_rect(pm: &mut Pixmap, x: f32, y: f32, w: f32, h: f32, p: &Paint) {
    if let Some(rect) = Rect::from_xywh(x * UNIT, y * UNIT, w * UNIT, h * UNIT) {
        let path = PathBuilder::from_rect(rect);
        pm.fill_path(&path, p, FillRule::Winding, Transform::identity(), None);
    }
}

fn fill_path(pm: &mut Pixmap, path: Option<tiny_skia::Path>, p: &Paint) {
    if let Some(path) = path {
        pm.fill_path(&path, p, FillRule::Winding, Transform::identity(), None);
    }
}

/// The full-bleed rounded tile, in grid units.
fn tile(pm: &mut Pixmap, p: &Paint) {
    fill_path(pm, rounded_rect(0.0, 0.0, 16.0 * UNIT, 16.0 * UNIT, 3.5 * UNIT), p);
}

/// The day's digits, `height` units tall, centred on `cx`, top at `y0`.
fn draw_day(pm: &mut Pixmap, day: u32, cx: f32, y0: f32, height: f32, gap: f32, p: &Paint) {
    let s = height / 6.7; // glyph scale
    let gw = 4.6 * s;
    let digits: Vec<u32> = if day >= 10 {
        vec![day / 10, day % 10]
    } else {
        vec![day]
    };
    let run_w = gw * digits.len() as f32 + gap * (digits.len() as f32 - 1.0);
    let mut x0 = cx - run_w / 2.0;
    for d in digits {
        for &(rx, ry, rw, rh) in digit_rects(d) {
            fill_rect(pm, x0 + rx * s, y0 + ry * s, rw * s, rh * s, p);
        }
        x0 += gw + gap;
    }
}

/// The pending dot, top-right: `fill` with a ring of `ring`.
fn pending_dot(pm: &mut Pixmap, fill: &Paint, ring: &Paint) {
    fill_path(pm, PathBuilder::from_circle(12.5 * UNIT, 3.5 * UNIT, 2.4 * UNIT), ring);
    fill_path(pm, PathBuilder::from_circle(12.5 * UNIT, 3.5 * UNIT, 1.7 * UNIT), fill);
}

/// Render the tray icon. `dark_panel` only matters for `mono`, whose mark
/// takes the panel's text colour; the other styles own their background.
pub fn render(style: TrayStyle, day: u32, pending: bool, dark_panel: bool) -> Image<'static> {
    let mut pm = Pixmap::new(SIZE, SIZE).expect("pixmap");
    let accent_p = paint(ACCENT, 0xff);
    let paper_p = paint(PAPER, 0xff);
    let ink_p = paint(INK, 0xff);

    match style {
        TrayStyle::Date => {
            tile(&mut pm, &accent_p);
            draw_day(&mut pm, day, 8.0, 3.2, 5.2, 1.0, &paper_p);
            fill_rect(&mut pm, 3.4, 10.6, 9.2, 1.6, &paper_p); // the logo bar
            if pending {
                pending_dot(&mut pm, &paper_p, &accent_p);
            }
        }
        TrayStyle::Calendar => {
            // Paper page, accent header across its rounded top.
            tile(&mut pm, &paper_p);
            let (r, h) = (3.5 * UNIT, 4.8 * UNIT);
            let w = 16.0 * UNIT;
            let mut pb = PathBuilder::new();
            pb.move_to(0.0, h);
            pb.line_to(0.0, r);
            pb.quad_to(0.0, 0.0, r, 0.0);
            pb.line_to(w - r, 0.0);
            pb.quad_to(w, 0.0, w, r);
            pb.line_to(w, h);
            pb.close();
            fill_path(&mut pm, pb.finish(), &accent_p);
            // Two binder rings punched through the header.
            for x in [4.6, 11.4] {
                fill_path(&mut pm, PathBuilder::from_circle(x * UNIT, 2.4 * UNIT, 0.9 * UNIT), &paper_p);
            }
            // The day, large, in ink on the page.
            draw_day(&mut pm, day, 8.0, 6.4, 7.6, 0.9, &ink_p);
            if pending {
                pending_dot(&mut pm, &accent_p, &paper_p);
            }
        }
        TrayStyle::Logo => {
            // The Apex mark (src-tauri/icons/master.svg on a 100 grid, × 0.16),
            // with a heavier arc and sun so it reads at panel size.
            tile(&mut pm, &accent_p);
            let k = 0.16 * UNIT;
            let mut pb = PathBuilder::new();
            pb.move_to(20.0 * k, 74.0 * k);
            pb.quad_to(50.0 * k, 6.0 * k, 80.0 * k, 74.0 * k);
            if let Some(arc) = pb.finish() {
                let stroke = Stroke {
                    width: 9.0 * k,
                    line_cap: LineCap::Round,
                    ..Stroke::default()
                };
                pm.stroke_path(&arc, &paint(PAPER, 0x99), &stroke, Transform::identity(), None);
            }
            fill_path(&mut pm, PathBuilder::from_circle(50.0 * k, 40.0 * k, 14.0 * k), &paper_p);
            if pending {
                pending_dot(&mut pm, &paper_p, &accent_p);
            }
        }
        TrayStyle::Mono => {
            let fg = paint(if dark_panel { PAPER } else { INK }, 0xff);
            draw_day(&mut pm, day, 8.0, 1.6, 9.0, 1.1, &fg);
            fill_rect(&mut pm, 2.6, 12.6, 10.8, 1.8, &fg);
            if pending {
                // The accent dot cuts into the digits, ringed in transparency.
                let mut clear = Paint::default();
                clear.set_color_rgba8(0, 0, 0, 0);
                clear.blend_mode = tiny_skia::BlendMode::Clear;
                fill_path(&mut pm, PathBuilder::from_circle(13.4 * UNIT, 2.6 * UNIT, 2.6 * UNIT), &clear);
                fill_path(&mut pm, PathBuilder::from_circle(13.4 * UNIT, 2.6 * UNIT, 1.9 * UNIT), &accent_p);
            }
        }
    }

    Image::new_owned(unpremultiply(pm.data()), SIZE, SIZE)
}

/// A preview of a style as a PNG data URL, for the Settings picker.
pub fn preview_data_url(style: TrayStyle, pending: bool, dark_panel: bool) -> String {
    use base64::Engine;
    let img = render(style, Local::now().day(), pending, dark_panel);
    let mut pm = Pixmap::new(SIZE, SIZE).expect("pixmap");
    // `render` hands back straight alpha; tiny-skia stores premultiplied.
    for (dst, src) in pm.pixels_mut().iter_mut().zip(img.rgba().as_chunks::<4>().0) {
        *dst = tiny_skia::ColorU8::from_rgba(src[0], src[1], src[2], src[3]).premultiply();
    }
    let png = pm.encode_png().unwrap_or_default();
    format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png))
}

fn rounded_rect(x: f32, y: f32, w: f32, h: f32, r: f32) -> Option<tiny_skia::Path> {
    let mut pb = PathBuilder::new();
    pb.move_to(x + r, y);
    pb.line_to(x + w - r, y);
    pb.quad_to(x + w, y, x + w, y + r);
    pb.line_to(x + w, y + h - r);
    pb.quad_to(x + w, y + h, x + w - r, y + h);
    pb.line_to(x + r, y + h);
    pb.quad_to(x, y + h, x, y + h - r);
    pb.line_to(x, y + r);
    pb.quad_to(x, y, x + r, y);
    pb.close();
    pb.finish()
}

/// Convert tiny-skia's premultiplied RGBA to the straight RGBA Tauri expects.
fn unpremultiply(premul: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; premul.len()];
    for (i, px) in premul.as_chunks::<4>().0.iter().enumerate() {
        let a = px[3];
        let o = i * 4;
        if a == 0 {
            continue;
        }
        for c in 0..3 {
            out[o + c] = ((px[c] as u32 * 255 + a as u32 / 2) / a as u32).min(255) as u8;
        }
        out[o + 3] = a;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Renders every style to PNGs for visual review:
    /// `cargo test -p solstice render_icon_preview -- --ignored`
    #[test]
    #[ignore]
    fn render_icon_preview() {
        for style in [TrayStyle::Date, TrayStyle::Calendar, TrayStyle::Logo, TrayStyle::Mono] {
            for (pending, dark) in [(false, true), (true, true), (false, false)] {
                let img = render(style, 26, pending, dark);
                let mut pm = Pixmap::new(SIZE, SIZE).unwrap();
                for (dst, src) in pm.pixels_mut().iter_mut().zip(img.rgba().as_chunks::<4>().0) {
                    *dst = tiny_skia::ColorU8::from_rgba(src[0], src[1], src[2], src[3]).premultiply();
                }
                let name = format!("solstice-tray-{style:?}-{pending}-{dark}.png").to_lowercase();
                let out = std::env::temp_dir().join(name);
                pm.save_png(&out).unwrap();
                eprintln!("wrote {}", out.display());
            }
        }
    }
}
