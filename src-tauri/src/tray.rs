//! System-tray icon: the date-aware Solstice panel mark (design option 6b) —
//! today's day-of-month above the logo bar, one colour, no background — plus
//! a red dot when a notification (a pending invitation) is waiting.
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
use tiny_skia::{FillRule, Paint, PathBuilder, Pixmap, Rect, Transform};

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
            let _ = tray.set_icon(Some(render_day_icon(day, pending, dark_panel)));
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
/// Solstice-red rounded square carrying the day's digits (skeleton paths, in
/// the paper colour). A white dot (top-right) marks a pending invitation.
/// The tile owns its background, so it reads on any panel — `dark_panel` is
/// unused but kept so a theme-aware variant stays a one-line change.
pub fn render_day_icon(day: u32, pending: bool, _dark_panel: bool) -> Image<'static> {
    let mut pm = Pixmap::new(SIZE, SIZE).expect("pixmap");

    fn fill_rect(pm: &mut Pixmap, x: f32, y: f32, w: f32, h: f32, p: &Paint) {
        if let Some(rect) = Rect::from_xywh(x * UNIT, y * UNIT, w * UNIT, h * UNIT) {
            let path = PathBuilder::from_rect(rect);
            pm.fill_path(&path, p, FillRule::Winding, Transform::identity(), None);
        }
    }

    // The tile: full-bleed rounded square in the today red (reference:
    // "CosmiCal Modernized" panel icon — digits above the logo bar, on red).
    let mut red = Paint::default();
    red.set_color_rgba8(0xB0, 0x39, 0x2A, 0xff);
    red.anti_alias = true;
    if let Some(tile) = rounded_rect(0.0, 0.0, 16.0 * UNIT, 16.0 * UNIT, 4.0 * UNIT) {
        pm.fill_path(&tile, &red, FillRule::Winding, Transform::identity(), None);
    }

    // Digits + the logo bar beneath them, in the Day paper colour. The
    // skeleton glyphs (4.6×6.7) are scaled to the reference's proportions:
    // digits span ~5.2u tall over a 9.2u bar.
    let mut paper = Paint::default();
    paper.set_color_rgba8(0xF6, 0xF4, 0xF1, 0xff);
    paper.anti_alias = true;
    const S: f32 = 5.2 / 6.7; // glyph scale
    const GW: f32 = 4.6 * S;
    const GAP: f32 = 1.0;
    let digits: Vec<u32> = if day >= 10 {
        vec![day / 10, day % 10]
    } else {
        vec![day]
    };
    let run_w = GW * digits.len() as f32 + GAP * (digits.len() as f32 - 1.0);
    let mut x0 = 8.0 - run_w / 2.0;
    let y0 = 3.2;
    for d in digits {
        for &(rx, ry, rw, rh) in digit_rects(d) {
            fill_rect(&mut pm, x0 + rx * S, y0 + ry * S, rw * S, rh * S, &paper);
        }
        x0 += GW + GAP;
    }
    // The bar — the constant of the mark.
    fill_rect(&mut pm, 3.4, 10.6, 9.2, 1.6, &paper);

    // Pending dot: top-right, paper on red with a red ring so it stands out.
    if pending {
        if let Some(dot) = PathBuilder::from_circle(12.5 * UNIT, 3.5 * UNIT, 2.2 * UNIT) {
            pm.fill_path(&dot, &red, FillRule::Winding, Transform::identity(), None);
        }
        if let Some(dot) = PathBuilder::from_circle(12.5 * UNIT, 3.5 * UNIT, 1.6 * UNIT) {
            pm.fill_path(&dot, &paper, FillRule::Winding, Transform::identity(), None);
        }
    }

    Image::new_owned(unpremultiply(pm.data()), SIZE, SIZE)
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

    /// Renders the panel icon to a PNG for visual review:
    /// `cargo test -p solstice render_icon_preview -- --ignored`
    #[test]
    #[ignore]
    fn render_icon_preview() {
        let img = render_day_icon(26, false, true);
        let mut pm = Pixmap::new(SIZE, SIZE).unwrap();
        let data = pm.data_mut();
        data.copy_from_slice(img.rgba());
        let out = std::env::temp_dir().join("solstice-tray-preview.png");
        pm.save_png(&out).unwrap();
        eprintln!("wrote {}", out.display());
    }
}
