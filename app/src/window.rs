//! The one window. On Windows the web view draws it from processes of its own, and those can
//! crash while the music plays on. Then the window is made anew; the page finds its place itself.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
#[cfg(windows)]
use tauri::AppHandle;
use tauri::window::{Color, Monitor};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, Position, Theme, WebviewWindow, WindowEvent};

use crate::{lock, App};

/// True between the end of a broken window and the start of the next, so that the app stays.
static REMAKING: AtomicBool = AtomicBool::new(false);

pub fn remaking() -> bool {
    REMAKING.load(Ordering::SeqCst)
}

/// Where the window was, for the next start. macOS counts places in points on all its screens, the
/// others in pixels. The size is as the page counts it, so it looks the same on any screen.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    /// Maximised. The rest then tells where it goes when it is made small again.
    large: bool,
}

/// A screen, in the measure of `Place::x`; `scale` turns a size into it.
struct Screen {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
}

/// How many of the pixels that Tauri tells make one step in the measure of `Place::x`.
fn step(scale: f64) -> f64 {
    if cfg!(target_os = "macos") { scale } else { 1.0 }
}

impl From<&Monitor> for Screen {
    fn from(m: &Monitor) -> Self {
        let (at, size, step) = (m.position(), m.size(), step(m.scale_factor()));
        Screen { x: at.x as f64 / step, y: at.y as f64 / step, width: size.width as f64 / step, height: size.height as f64 / step, scale: m.scale_factor() / step }
    }
}

impl Place {
    /// Enough of its upper edge is on this screen to see it and to move it.
    fn on(&self, s: &Screen) -> bool {
        let seen = (self.x + self.width * s.scale).min(s.x + s.width) - self.x.max(s.x);
        seen >= 120.0 && self.y >= s.y - 20.0 && self.y <= s.y + s.height - 60.0
    }

    fn in_the_middle(self, s: &Screen) -> Self {
        let middle = |from: f64, room: f64, size: f64| from + ((room - size * s.scale) / 2.0).max(0.0);
        Place { x: middle(s.x, s.width, self.width), y: middle(s.y, s.height, self.height), ..self }
    }

    fn restore(&self, window: &WebviewWindow) {
        let there = window.available_monitors().unwrap_or_default().iter().any(|m| self.on(&m.into()));
        // The place first: another screen may count the size differently.
        if there {
            let _ = window.set_position(if cfg!(target_os = "macos") {
                Position::Logical(LogicalPosition::new(self.x, self.y))
            } else {
                Position::Physical(PhysicalPosition::new(self.x as i32, self.y as i32))
            });
        }
        let _ = window.set_size(LogicalSize::new(self.width, self.height));
        if !there {
            let _ = window.center();
        }
        if self.large {
            let _ = window.maximize();
        }
    }
}

/// Keeps the place of the window. In full screen or minimised it has none of its own.
fn keep(window: &WebviewWindow) -> Option<()> {
    let app = window.try_state::<App>()?;
    if window.is_fullscreen().ok()? || window.is_minimized().ok()? {
        return None;
    }
    // The window is asked before the settings are locked: it answers from the main thread, which may wait for them.
    let (large, scale) = (window.is_maximized().ok()?, window.scale_factor().ok()?);
    let (at, size) = (window.outer_position().ok()?, window.inner_size().ok()?.to_logical::<f64>(scale));
    let screen = window.current_monitor().ok()?;
    let usual = window.config().app.windows.first().map(|c| (c.width, c.height))?;
    let mut s = lock(&app.settings);
    let place = if large {
        let small = s.window.unwrap_or(Place { x: f64::MIN, y: f64::MIN, width: usual.0, height: usual.1, large });
        // Next time it is made large on the screen where it is now.
        match screen.as_ref().map(Screen::from) {
            Some(screen) if !small.on(&screen) => Place { large, ..small.in_the_middle(&screen) },
            _ => Place { large, ..small },
        }
    } else {
        Place { x: at.x as f64 / step(scale), y: at.y as f64 / step(scale), width: size.width, height: size.height, large }
    };
    if s.window != Some(place) {
        s.window = Some(place);
        s.save();
    }
    Some(())
}

/// Keeps the place once the window has come to rest: while it is dragged, or grows step by step
/// on macOS, it is nowhere worth remembering.
fn keep_soon(window: &WebviewWindow) {
    static MOVED: Mutex<Option<Instant>> = Mutex::new(None);
    if lock(&MOVED).replace(Instant::now()).is_some() {
        return; // somebody is waiting already
    }
    let window = window.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(250));
        let mut moved = lock(&MOVED);
        if moved.is_none_or(|t| t.elapsed() > Duration::from_millis(400)) {
            *moved = None;
            drop(moved);
            keep(&window);
            return;
        }
    });
}

/// The window is made hidden, and shown when it is in its place.
pub fn prepare(window: &WebviewWindow, place: Option<Place>) {
    let test = crate::settings::test_dir().is_some();
    if test {
        // A new window lies above the others, so it is shown out of sight, sent to the bottom, and only then moved here.
        let _ = window.set_position(tauri::PhysicalPosition::new(-9000, -9000));
        let _ = window.show();
        let _ = window.set_always_on_bottom(true);
        let _ = window.center();
    }
    if let Some(place) = place {
        place.restore(window);
    }
    // Until the page is drawn the window has the colour the page will have.
    let light = matches!(window.theme(), Ok(Theme::Light));
    let _ = window.set_background_color(Some(if light { Color(254, 252, 252, 255) } else { Color(28, 20, 20, 255) }));
    // The system can end full screen or make the window large as well, so the page is told what really happened.
    let (w, last, last_large) = (window.clone(), AtomicBool::new(false), AtomicBool::new(window.is_maximized().unwrap_or(false)));
    window.on_window_event(move |event| {
        match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => keep_soon(&w),
            WindowEvent::CloseRequested { .. } => drop(keep(&w)),
            _ => {}
        }
        if let WindowEvent::Resized(_) = event {
            let full = w.is_fullscreen().unwrap_or(false);
            if last.swap(full, Ordering::Relaxed) != full {
                let _ = w.emit("full", full);
            }
            let large = w.is_maximized().unwrap_or(false);
            if last_large.swap(large, Ordering::Relaxed) != large {
                let _ = w.emit("large", large);
            }
        }
    });
    if !test {
        let _ = window.show();
        let _ = window.set_focus();
    }
    #[cfg(windows)]
    watch(window);
}

#[cfg(windows)]
fn watch(window: &WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED as ALL, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED as PAGE,
    };
    use webview2_com::ProcessFailedEventHandler;

    let app = window.app_handle().clone();
    let _ = window.with_webview(move |view| {
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = Default::default();
            if let Some(args) = args {
                unsafe { args.ProcessFailedKind(&mut kind)? };
            }
            // Not from inside the web view's own call: it is still busy with its end.
            let app = app.clone();
            if kind == ALL {
                std::thread::spawn(move || remake(&app));
            } else if kind == PAGE {
                std::thread::spawn(move || app.get_webview_window("main").map(|w| w.reload()));
            }
            Ok(())
        }));
        let mut token = 0;
        let _ = unsafe { view.controller().CoreWebView2().and_then(|v| v.add_ProcessFailed(&handler, &mut token)) };
    });
}

#[cfg(windows)]
fn remake(app: &AppHandle) {
    // A web view that keeps breaking is not started for ever.
    static LAST: Mutex<Vec<Instant>> = Mutex::new(Vec::new());
    {
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        last.retain(|t| t.elapsed() < Duration::from_secs(60));
        if last.len() >= 3 {
            return;
        }
        last.push(Instant::now());
    }
    let (Some(old), Some(config)) = (app.get_webview_window("main"), app.config().app.windows.first()) else { return };
    let (full, small) = (old.is_fullscreen().unwrap_or(false), old.is_minimized().unwrap_or(false));
    keep(&old);
    let place = app.try_state::<App>().and_then(|a| lock(&a.settings).window);
    REMAKING.store(true, Ordering::SeqCst);
    let _ = old.destroy();
    for _ in 0..100 {
        if app.get_webview_window("main").is_none() {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let made = tauri::WebviewWindowBuilder::from_config(app, config).and_then(|b| b.build());
    REMAKING.store(false, Ordering::SeqCst);
    let Ok(new) = made else { return app.exit(1) };
    prepare(&new, place);
    if full {
        let _ = new.set_fullscreen(true);
    }
    if small {
        let _ = new.minimize();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: Place = Place { x: 100.0, y: 50.0, width: 1000.0, height: 700.0, large: false };

    fn screen(x: f64, scale: f64) -> Screen {
        Screen { x, y: 0.0, width: 1920.0, height: 1080.0, scale }
    }

    #[test]
    fn a_window_is_where_it_can_be_moved_from() {
        let on = |x: f64, y: f64| Place { x, y, ..WINDOW }.on(&screen(0.0, 1.0));
        assert!(on(100.0, 50.0) && on(-8.0, -8.0) && on(-800.0, 0.0) && on(1700.0, 900.0));
        assert!(!on(-950.0, 0.0) && !on(1900.0, 0.0) && !on(100.0, -300.0) && !on(100.0, 1070.0));
        // On a screen with larger dots it reaches further.
        assert!(!Place { x: -900.0, ..WINDOW }.on(&screen(0.0, 1.0)) && Place { x: -900.0, ..WINDOW }.on(&screen(0.0, 1.5)));
    }

    #[test]
    fn the_middle_of_a_screen_is_on_it() {
        for s in [screen(0.0, 1.0), screen(-1920.0, 1.5), screen(1920.0, 3.0)] {
            assert!(WINDOW.in_the_middle(&s).on(&s));
        }
        assert_eq!(WINDOW.in_the_middle(&screen(1920.0, 1.0)), Place { x: 2380.0, y: 190.0, ..WINDOW });
    }
}
