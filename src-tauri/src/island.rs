//! The floating island window: a small transparent, always-on-top window pinned to the
//! top centre of a monitor. The web layer owns all animation and tells us the size it needs;
//! we resize and re-centre the native window to match.
//!
//! 0.23: a watcher thread notices when the mouse rests against the top centre of any screen and
//! tells the island to open there ("island:wake"), so the island follows the screen you are using.
//! It also reports copied text ("island:clip", Windows only, off unless the user turns it on).

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

/// The window starts at the top edge; 0.25: the web layer leaves a gap above the pill inside it
/// (src/island/look.ts FLOAT_GAP / MAC_TOP), so the island floats and never touches the edge.
const TOP_MARGIN: f64 = 0.0;
/// How close to the top edge, and how far either side of the centre, counts as "reaching for it" (logical px).
const EDGE_PX: f64 = 3.0;
const HALF_WIDTH: f64 = 180.0;
/// The mouse must rest there this long (a quick pass to a browser tab doesn't open it).
/// 0.26: set in Settings (quick 2, normal 3, slow 6 ticks of 90 ms).
static DWELL_TICKS: AtomicU32 = AtomicU32::new(3);
const TICK: Duration = Duration::from_millis(90);
/// 0.26: on a screen with another screen right above it the mouse can't rest against the top (it slides
/// onto the screen above), so a band this tall (logical px) below that edge counts instead.
const SHARED_EDGE_PX: f64 = 14.0;

static WAKE: AtomicBool = AtomicBool::new(false);
static CLIP: AtomicBool = AtomicBool::new(false);
static STARTED: OnceLock<()> = OnceLock::new();
/// The monitor the island lives on: (x, y, width in px, scale). None = the primary monitor.
static SCREEN: Mutex<Option<(i32, i32, u32, f64)>> = Mutex::new(None);

fn island(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("island").ok_or_else(|| "island window missing".to_string())
}

fn primary(w: &WebviewWindow) -> Result<(i32, i32, u32, f64), String> {
    let mon = w
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .or(w.current_monitor().map_err(|e| e.to_string())?)
        .ok_or("no monitor")?;
    Ok((mon.position().x, mon.position().y, mon.size().width, mon.scale_factor()))
}

fn place(w: &WebviewWindow, logical_width: f64) -> Result<(), String> {
    let saved = *SCREEN.lock().map_err(|e| e.to_string())?;
    let (ox, oy, width_px, scale) = match saved {
        Some(s) => s,
        None => primary(w)?,
    };
    let x = ox as f64 + (width_px as f64 - logical_width * scale) / 2.0;
    let y = oy as f64 + TOP_MARGIN * scale;
    w.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn island_resize(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    let w = island(&app)?;
    let (cw, ch) = (width.clamp(96.0, 960.0), height.clamp(28.0, 960.0));
    w.set_size(LogicalSize::new(cw, ch)).map_err(|e| e.to_string())?;
    place(&w, cw)?;
    #[cfg(windows)]
    shape::recut(&w);
    Ok(())
}

#[tauri::command]
pub fn island_show(app: AppHandle) -> Result<(), String> {
    let w = island(&app)?;
    w.show().map_err(|e| e.to_string())?;
    w.set_always_on_top(true).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn island_hide(app: AppHandle) -> Result<(), String> {
    island(&app)?.hide().map_err(|e| e.to_string())
}

/// Give the island keyboard focus (needed when the chat opens so you can type immediately).
#[tauri::command]
pub fn island_focus(app: AppHandle) -> Result<(), String> {
    island(&app)?.set_focus().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn island_visible(app: AppHandle) -> bool {
    island(&app).and_then(|w| w.is_visible().map_err(|e| e.to_string())).unwrap_or(false)
}

/// 0.23: what to watch for. `wake`: the mouse at the top centre of a screen. `clipboard`: copied text.
/// 0.26: `dwell`: how many 90 ms ticks the mouse must rest there (2 to 8; default 3).
#[tauri::command]
pub fn island_watch(app: AppHandle, wake: bool, clipboard: bool, dwell: Option<u32>) {
    DWELL_TICKS.store(dwell.unwrap_or(3).clamp(2, 8), Ordering::SeqCst);
    WAKE.store(wake, Ordering::SeqCst);
    CLIP.store(clipboard, Ordering::SeqCst);
    if (wake || clipboard) && STARTED.set(()).is_ok() {
        std::thread::Builder::new()
            .name("island-watch".into())
            .spawn(move || watch(app))
            .ok();
    }
}

/// Is `(x, y)` (physical px) against the top edge of this monitor, near its centre?
pub fn at_top_centre(x: f64, y: f64, mon: (i32, i32, u32, f64)) -> bool {
    let (ox, oy, w, scale) = mon;
    let centre = ox as f64 + w as f64 / 2.0;
    x >= ox as f64 && x < ox as f64 + w as f64 && y >= oy as f64 && y <= oy as f64 + EDGE_PX * scale && (x - centre).abs() <= HALF_WIDTH * scale
}

/// A screen: (x, y, width, height in physical px, scale).
pub type Screen = (i32, i32, u32, u32, f64);

/// 0.26: is another screen directly above this one's top centre (their edges touch)?
pub fn screen_above(mon: Screen, all: &[Screen]) -> bool {
    let (ox, oy, w, _, _) = mon;
    let centre = ox + w as i32 / 2;
    all.iter().any(|&(x, y, ww, hh, _)| (x, y) != (ox, oy) && (y + hh as i32 - oy).abs() <= 2 && centre >= x && centre < x + ww as i32)
}

/// 0.26: which screen's wake spot the mouse is on, if any. A screen with nothing above it: against the
/// very top (as in 0.23). A screen with a screen above it: in a band just below the shared edge.
pub fn wake_spot(x: f64, y: f64, all: &[Screen]) -> Option<Screen> {
    all.iter().copied().find(|&m| {
        let (ox, oy, w, _, scale) = m;
        if at_top_centre(x, y, (ox, oy, w, scale)) {
            return true;
        }
        screen_above(m, all) && {
            let centre = ox as f64 + w as f64 / 2.0;
            y >= oy as f64 && y <= oy as f64 + SHARED_EDGE_PX * scale && (x - centre).abs() <= HALF_WIDTH * scale
        }
    })
}

/// 0.26: a game, a film or a presentation fills the screen: the island doesn't open by itself then.
#[cfg(windows)]
fn fullscreen_app() -> bool {
    use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN};
    unsafe { SHQueryUserNotificationState().map(|s| s == QUNS_BUSY || s == QUNS_RUNNING_D3D_FULL_SCREEN || s == QUNS_PRESENTATION_MODE).unwrap_or(false) }
}
#[cfg(not(windows))]
fn fullscreen_app() -> bool {
    false
}

fn watch(app: AppHandle) {
    let mut dwell = 0u32;
    let mut fired = false;
    let mut clip_seq = crate::media::clip_sequence();
    let mut clip_tick = 0u32;
    loop {
        std::thread::sleep(TICK);
        if WAKE.load(Ordering::SeqCst) {
            let hit = app.cursor_position().ok().and_then(|p| {
                let all: Vec<Screen> = app.available_monitors().ok()?.into_iter().map(|m| (m.position().x, m.position().y, m.size().width, m.size().height, m.scale_factor())).collect();
                wake_spot(p.x, p.y, &all).map(|(x, y, w, _, s)| (x, y, w, s))
            });
            match hit {
                Some(mon) => {
                    dwell += 1;
                    if dwell >= DWELL_TICKS.load(Ordering::SeqCst) && !fired {
                        fired = true;
                        if fullscreen_app() {
                            continue;
                        }
                        if let Ok(mut s) = SCREEN.lock() {
                            *s = Some(mon);
                        }
                        if let Ok(w) = island(&app) {
                            let width = w.outer_size().map(|s| s.width as f64 / mon.3).unwrap_or(440.0);
                            let _ = place(&w, width);
                        }
                        let _ = app.emit_to("island", "island:wake", ());
                    }
                }
                None => {
                    dwell = 0;
                    fired = false;
                }
            }
        }
        // Copied text: checked about every half second.
        clip_tick += 1;
        if clip_tick >= 5 {
            clip_tick = 0;
            let seq = crate::media::clip_sequence();
            if seq != clip_seq {
                clip_seq = seq;
                if CLIP.load(Ordering::SeqCst) {
                    if let Some(text) = crate::media::clip_text_checked() {
                        let _ = app.emit_to("island", "island:clip", serde_json::json!({ "text": text }));
                    }
                }
            }
        }
    }
}

/// 0.25: real frosted glass. On Windows the island window is blurred by Windows itself and cut to the
/// pill's shape with a window region, so the blur never shows as a rectangle. `x, y, width, height,
/// radius` are the pill inside the window, in logical px; the region is 1 px smaller all round so its
/// hard pixel edge sits under the pill's soft drawn edge. `glass: false` takes the blur and the cut away
/// again (the white and black islands draw a shadow around the pill, which needs the whole window).
/// Answers whether the real blur is on, so the web layer can pick a lighter tint; false on other systems.
///
/// 0.24.1: 0.24.0 used Windows 11's Acrylic backdrop (`set_effects`), which Windows draws over the whole
/// window rectangle whatever its region, so a grey box showed around the pill. Now the blur is the
/// "blur behind" accent (the one Windows 10 and 11 use for their own see-through panels), which the
/// region does cut, and the region is put back after every resize.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn island_shape(app: AppHandle, glass: bool, dark: bool, x: f64, y: f64, width: f64, height: f64, radius: f64) -> Result<bool, String> {
    let w = island(&app)?;
    #[cfg(windows)]
    {
        shape::apply(&w, glass, dark, (x, y, width, height, radius))
    }
    #[cfg(not(windows))]
    {
        let _ = (w, glass, dark, x, y, width, height, radius);
        Ok(false)
    }
}

/// The region for a pill, in physical px: (left, top, right, bottom, corner diameter).
pub fn pill_region(rect: (f64, f64, f64, f64, f64), scale: f64) -> (i32, i32, i32, i32, i32) {
    let (x, y, w, h, r) = rect;
    let px = |v: f64| (v * scale).round() as i32;
    let (l, t) = (px(x) + 1, px(y) + 1);
    let (rt, b) = (px(x + w) - 1, px(y + h) - 1);
    let d = (px(r.min(h / 2.0)) * 2 - 2).max(2);
    // CreateRoundRectRgn leaves out the right and bottom edges, hence the + 1.
    (l, t, rt.max(l + 1) + 1, b.max(t + 1) + 1, d)
}

#[cfg(windows)]
mod shape {
    use super::pill_region;
    use std::sync::Mutex;
    use tauri::WebviewWindow;
    use windows::core::{s, w};
    use windows::core::BOOL;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, SetWindowRgn};
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};

    /// The last pill (logical px) while the glass is on, so a resize can cut the window again.
    static LAST: Mutex<Option<(f64, f64, f64, f64, f64)>> = Mutex::new(None);

    #[repr(C)]
    struct AccentPolicy {
        state: u32,
        flags: u32,
        color: u32,
        animation: u32,
    }
    #[repr(C)]
    struct CompositionData {
        attribute: u32,
        data: *mut std::ffi::c_void,
        size: usize,
    }
    type SetCompositionAttribute = unsafe extern "system" fn(HWND, *mut CompositionData) -> BOOL;
    const WCA_ACCENT_POLICY: u32 = 19;
    const ACCENT_DISABLED: u32 = 0;
    const ACCENT_ENABLE_BLURBEHIND: u32 = 3;

    /// Turns Windows' blur behind the window on or off (user32's SetWindowCompositionAttribute,
    /// present on Windows 10 and 11; it has no import library, so it is looked up by name).
    fn blur(hwnd: HWND, on: bool) -> bool {
        unsafe {
            let Ok(user32) = GetModuleHandleW(w!("user32.dll")) else { return false };
            let Some(f) = GetProcAddress(user32, s!("SetWindowCompositionAttribute")) else { return false };
            let set: SetCompositionAttribute = std::mem::transmute(f);
            let mut accent = AccentPolicy { state: if on { ACCENT_ENABLE_BLURBEHIND } else { ACCENT_DISABLED }, flags: 0, color: 0, animation: 0 };
            let mut data = CompositionData { attribute: WCA_ACCENT_POLICY, data: &mut accent as *mut _ as *mut std::ffi::c_void, size: std::mem::size_of::<AccentPolicy>() };
            set(hwnd, &mut data).as_bool()
        }
    }

    fn cut(w: &WebviewWindow, hwnd: HWND, rect: (f64, f64, f64, f64, f64)) -> bool {
        let scale = w.scale_factor().unwrap_or(1.0);
        let (l, t, r, b, d) = pill_region(rect, scale);
        unsafe {
            let rgn = CreateRoundRectRgn(l, t, r, b, d, d);
            if rgn.is_invalid() {
                return false;
            }
            // Windows owns the region from here on (it frees the old one).
            SetWindowRgn(hwnd, Some(rgn), true) != 0
        }
    }

    pub fn apply(w: &WebviewWindow, glass: bool, _dark: bool, rect: (f64, f64, f64, f64, f64)) -> Result<bool, String> {
        let hwnd = w.hwnd().map_err(|e| e.to_string())?;
        let was = LAST.lock().map(|mut l| std::mem::replace(&mut *l, if glass { Some(rect) } else { None })).unwrap_or(None);
        if !glass {
            if was.is_some() {
                blur(hwnd, false);
                unsafe {
                    let _ = SetWindowRgn(hwnd, None, true);
                }
            }
            return Ok(false);
        }
        // Cut first, so the blur never shows uncut, even for a frame.
        if !cut(w, hwnd, rect) {
            return Ok(false);
        }
        if was.is_none() && !blur(hwnd, true) {
            unsafe {
                let _ = SetWindowRgn(hwnd, None, true);
            }
            if let Ok(mut l) = LAST.lock() {
                *l = None;
            }
            return Ok(false);
        }
        Ok(true)
    }

    /// After a resize: cut the window to the last pill again (Windows can drop the cut on a resize).
    pub fn recut(w: &WebviewWindow) {
        let last = LAST.lock().ok().and_then(|l| *l);
        if let (Some(rect), Ok(hwnd)) = (last, w.hwnd()) {
            cut(w, hwnd, rect);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{at_top_centre, pill_region, screen_above, wake_spot, Screen};

    #[test]
    fn wakes_below_a_shared_edge_and_on_side_by_side_screens() {
        // A laptop (1920 x 1080 at 125 %) with a monitor (2560 x 1440) right above it.
        let top: Screen = (-320, -1440, 2560, 1440, 1.0);
        let laptop: Screen = (0, 0, 1920, 1080, 1.25);
        let all = [top, laptop];
        assert!(screen_above(laptop, &all));
        assert!(!screen_above(top, &all));
        // The laptop's top can't be pushed against; a band below it works.
        assert_eq!(wake_spot(960.0, 10.0, &all), Some(laptop));
        assert_eq!(wake_spot(960.0, 30.0, &all), None);
        // The top monitor's own edge works as before.
        assert_eq!(wake_spot(-320.0 + 1280.0, -1440.0, &all), Some(top));
        // Side by side: no band, only the edge.
        let right: Screen = (1920, 0, 1920, 1080, 1.0);
        let pair = [laptop, right];
        assert!(!screen_above(laptop, &pair));
        assert_eq!(wake_spot(960.0, 10.0, &pair), None);
        assert_eq!(wake_spot(2880.0, 0.0, &pair), Some(right));
    }

    #[test]
    fn pill_region_sits_inside_the_drawn_pill() {
        // 200 x 34 pill at (26, 10), radius 17, at 150 % scaling.
        let (l, t, r, b, d) = pill_region((26.0, 10.0, 200.0, 34.0, 17.0), 1.5);
        assert_eq!((l, t), (40, 16));
        assert_eq!((r, b), (339, 66));
        assert_eq!(d, 50);
        // A radius bigger than half the height is a pill, not more.
        let (_, _, _, _, d2) = pill_region((0.0, 0.0, 100.0, 20.0, 80.0), 1.0);
        assert_eq!(d2, 18);
    }

    #[test]
    fn top_centre_of_each_screen() {
        let main = (0, 0, 2560, 1.25);
        let side = (2560, -200, 1920, 1.0);
        assert!(at_top_centre(1280.0, 0.0, main));
        assert!(at_top_centre(1280.0 + 200.0, 2.0, main));
        assert!(!at_top_centre(1280.0 + 300.0, 0.0, main));
        assert!(!at_top_centre(1280.0, 40.0, main));
        assert!(at_top_centre(2560.0 + 960.0, -200.0, side));
        assert!(!at_top_centre(2560.0 + 960.0, 0.0, side));
    }
}
