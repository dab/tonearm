//! The one window. On Windows the web view draws it from processes of its own, and those can
//! crash while the music plays on. Then the window is made anew; the page finds its place itself.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::window::Color;
use tauri::{Emitter, Theme, WebviewWindow, WindowEvent};
#[cfg(windows)]
use tauri::{AppHandle, Manager};

/// True between the end of a broken window and the start of the next, so that the app stays.
static REMAKING: AtomicBool = AtomicBool::new(false);

pub fn remaking() -> bool {
    REMAKING.load(Ordering::SeqCst)
}

pub fn prepare(window: &WebviewWindow) {
    if crate::settings::test_dir().is_some() {
        // A new window lies above the others, so it is shown out of sight, sent to the bottom, and only then moved here.
        let _ = window.set_position(tauri::PhysicalPosition::new(-9000, -9000));
        let _ = window.show();
        let _ = window.set_always_on_bottom(true);
        let _ = window.center();
    }
    // Until the page is drawn the window has the colour the page will have.
    let light = matches!(window.theme(), Ok(Theme::Light));
    let _ = window.set_background_color(Some(if light { Color(254, 252, 252, 255) } else { Color(28, 20, 20, 255) }));
    // The system can end full screen or make the window large as well, so the page is told what really happened.
    let (w, last, last_large) = (window.clone(), AtomicBool::new(false), AtomicBool::new(false));
    window.on_window_event(move |event| {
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
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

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
    let (large, full, small) = (old.is_maximized().unwrap_or(false), old.is_fullscreen().unwrap_or(false), old.is_minimized().unwrap_or(false));
    let place = if large || full || small { None } else { old.outer_position().ok().zip(old.inner_size().ok()) };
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
    prepare(&new);
    if let Some((at, size)) = place {
        let _ = new.set_size(size);
        let _ = new.set_position(at);
    }
    if large {
        let _ = new.maximize();
    }
    if full {
        let _ = new.set_fullscreen(true);
    }
    if small {
        let _ = new.minimize();
    }
}
