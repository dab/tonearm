//! The small part of the libmpv client API that an audio player needs.
//! The library is loaded at run time, so building never needs mpv installed.

use std::ffi::{c_char, c_double, c_int, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use libloading::Library;

const ERROR_OPTION_NOT_FOUND: c_int = -5;
pub const ERROR_AO_INIT_FAILED: c_int = -14;

#[repr(C)]
struct RawEvent {
    id: c_int,
    error: c_int,
    userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct RawEndFile {
    reason: c_int,
    error: c_int,
}

#[repr(C)]
struct RawProperty {
    name: *const c_char,
}

#[repr(C)]
struct RawLog {
    prefix: *const c_char,
    level: *const c_char,
    text: *const c_char,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    None,
    Shutdown,
    StartFile,
    FileLoaded,
    /// The file played to its end.
    EndOfFile,
    /// The file could not be played; carries the mpv error code.
    Failed(c_int),
    Property(String),
    Log { prefix: String, level: String, text: String },
    Other,
}

struct Functions {
    set_option: unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int,
    command: unsafe extern "C" fn(*mut c_void, *mut *const c_char) -> c_int,
    set_property: unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int,
    get_property: unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_char,
    observe: unsafe extern "C" fn(*mut c_void, u64, *const c_char, c_int) -> c_int,
    wait_event: unsafe extern "C" fn(*mut c_void, c_double) -> *mut RawEvent,
    wakeup: unsafe extern "C" fn(*mut c_void),
    request_log: unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int,
    error_string: unsafe extern "C" fn(c_int) -> *const c_char,
    free: unsafe extern "C" fn(*mut c_void),
    destroy: unsafe extern "C" fn(*mut c_void),
}

pub struct Mpv {
    ctx: *mut c_void,
    f: Functions,
    waiting: AtomicBool,
    _lib: Library,
}

// libmpv is thread-safe. The one exception, mpv_wait_event, is guarded by `waiting`.
unsafe impl Send for Mpv {}
unsafe impl Sync for Mpv {}

fn c(s: &str) -> CString {
    CString::new(s.replace('\0', "")).expect("NUL bytes were removed")
}

unsafe fn text(p: *const c_char) -> String {
    if p.is_null() {
        String::new()
    } else {
        CStr::from_ptr(p).to_string_lossy().into_owned()
    }
}

/// Where this project keeps the libmpv to develop with and to ship.
pub fn vendored() -> PathBuf {
    let kind = if cfg!(windows) {
        "windows-x64"
    } else if cfg!(target_os = "macos") {
        "macos-arm64"
    } else {
        "linux-x64"
    };
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vendor/mpv").join(kind)
}

/// Where libmpv may be: next to the app first, then wherever the system keeps it.
fn candidates(dirs: &[PathBuf]) -> Vec<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["libmpv-2.dll"]
    } else if cfg!(target_os = "macos") {
        &["libmpv.2.dylib", "libmpv.dylib"]
    } else {
        &["libmpv.so.2", "libmpv.so"]
    };
    let mut found: Vec<PathBuf> = dirs
        .iter()
        .flat_map(|d| names.iter().map(move |n| d.join(n)))
        .filter(|p| p.is_file())
        .collect();
    if cfg!(target_os = "macos") {
        for d in ["/opt/homebrew/lib", "/usr/local/lib"] {
            found.extend(names.iter().map(|n| Path::new(d).join(n)).filter(|p| p.is_file()));
        }
    }
    // On Windows a bare name would search PATH, so only bundled copies are accepted there.
    if !cfg!(windows) {
        found.extend(names.iter().map(PathBuf::from));
    }
    found
}

impl Mpv {
    pub fn new(dirs: &[PathBuf], options: &[(&str, &str)]) -> Result<Self, String> {
        #[cfg(unix)]
        unsafe {
            // mpv refuses to start under a locale that uses a decimal comma, which GTK may set.
            libc::setlocale(libc::LC_NUMERIC, c"C".as_ptr());
        }
        let mut last = String::from("libmpv was not found");
        for path in candidates(dirs) {
            match unsafe { Library::new(&path) } {
                Ok(lib) => return unsafe { Self::start(lib, options) },
                Err(e) => last = format!("{}: {e}", path.display()),
            }
        }
        Err(format!("The audio engine could not be loaded ({last})"))
    }

    unsafe fn start(lib: Library, options: &[(&str, &str)]) -> Result<Self, String> {
        macro_rules! sym {
            ($name:literal) => {
                *lib.get(concat!($name, "\0").as_bytes()).map_err(|e| e.to_string())?
            };
        }
        let create: unsafe extern "C" fn() -> *mut c_void = sym!("mpv_create");
        let initialize: unsafe extern "C" fn(*mut c_void) -> c_int = sym!("mpv_initialize");
        let f = Functions {
            set_option: sym!("mpv_set_option_string"),
            command: sym!("mpv_command"),
            set_property: sym!("mpv_set_property_string"),
            get_property: sym!("mpv_get_property_string"),
            observe: sym!("mpv_observe_property"),
            wait_event: sym!("mpv_wait_event"),
            wakeup: sym!("mpv_wakeup"),
            request_log: sym!("mpv_request_log_messages"),
            error_string: sym!("mpv_error_string"),
            free: sym!("mpv_free"),
            destroy: sym!("mpv_terminate_destroy"),
        };
        let ctx = create();
        if ctx.is_null() {
            return Err("The audio engine could not start".into());
        }
        let mpv = Mpv { ctx, f, waiting: AtomicBool::new(false), _lib: lib };
        for (k, v) in options {
            let code = (mpv.f.set_option)(ctx, c(k).as_ptr(), c(v).as_ptr());
            // What a build of libmpv does not have is off already.
            if code < 0 && !(code == ERROR_OPTION_NOT_FOUND && *v == "no") {
                return Err(format!("Audio option {k}: {}", mpv.describe(code)));
            }
        }
        mpv.check(initialize(ctx))?;
        Ok(mpv)
    }

    pub fn describe(&self, code: c_int) -> String {
        unsafe { text((self.f.error_string)(code)) }
    }

    fn check(&self, code: c_int) -> Result<(), String> {
        if code < 0 { Err(self.describe(code)) } else { Ok(()) }
    }

    pub fn command(&self, args: &[&str]) -> Result<(), String> {
        let owned: Vec<CString> = args.iter().map(|a| c(a)).collect();
        let mut ptrs: Vec<*const c_char> = owned.iter().map(|a| a.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        // Only the command name goes into the message: arguments can hold addresses.
        self.check(unsafe { (self.f.command)(self.ctx, ptrs.as_mut_ptr()) })
            .map_err(|e| format!("{}: {e}", args.first().unwrap_or(&"")))
    }

    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.check(unsafe { (self.f.set_property)(self.ctx, c(name).as_ptr(), c(value).as_ptr()) })
            .map_err(|e| format!("{name}: {e}"))
    }

    pub fn get(&self, name: &str) -> Option<String> {
        unsafe {
            let p = (self.f.get_property)(self.ctx, c(name).as_ptr());
            if p.is_null() {
                return None;
            }
            let s = text(p);
            (self.f.free)(p.cast());
            Some(s)
        }
    }

    pub fn number(&self, name: &str) -> Option<f64> {
        self.get(name)?.parse().ok()
    }

    pub fn flag(&self, name: &str) -> bool {
        self.get(name).as_deref() == Some("yes")
    }

    /// Ask for an event whenever this property changes.
    pub fn observe(&self, name: &str) -> Result<(), String> {
        self.check(unsafe { (self.f.observe)(self.ctx, 0, c(name).as_ptr(), 0) })
    }

    pub fn log_level(&self, level: &str) {
        unsafe { (self.f.request_log)(self.ctx, c(level).as_ptr()) };
    }

    pub fn wake(&self) {
        unsafe { (self.f.wakeup)(self.ctx) }
    }

    /// Wait for the next event. Only one thread may wait at a time.
    pub fn wait(&self, seconds: f64) -> Event {
        assert!(!self.waiting.swap(true, Ordering::Acquire), "two threads waited for mpv events");
        let event = unsafe {
            let e = &*(self.f.wait_event)(self.ctx, seconds);
            match e.id {
                0 => Event::None,
                1 => Event::Shutdown,
                2 => {
                    let l = &*(e.data as *const RawLog);
                    Event::Log {
                        prefix: text(l.prefix),
                        level: text(l.level),
                        text: text(l.text).trim_end().to_string(),
                    }
                }
                6 => Event::StartFile,
                7 => {
                    let end = &*(e.data as *const RawEndFile);
                    match end.reason {
                        0 => Event::EndOfFile,
                        4 => Event::Failed(end.error),
                        _ => Event::Other,
                    }
                }
                8 => Event::FileLoaded,
                22 => Event::Property(text((*(e.data as *const RawProperty)).name)),
                _ => Event::Other,
            }
        };
        self.waiting.store(false, Ordering::Release);
        event
    }
}

impl Drop for Mpv {
    fn drop(&mut self) {
        unsafe { (self.f.destroy)(self.ctx) }
    }
}
