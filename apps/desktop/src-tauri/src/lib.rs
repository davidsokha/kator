use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use supervisor::{ConnectionInfo, SidecarSupervisor};
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};

mod command_path;
mod native;
mod resource_monitor;
mod rollback;
mod supervisor;
mod update_files;
mod updater;
mod window;

static PANIC_STATE_DIR: OnceLock<PathBuf> = OnceLock::new();

pub(crate) struct ShellState {
    supervisor: Mutex<Option<SidecarSupervisor>>,
    pub(crate) connection: ConnectionInfo,
    pub(crate) native_grant_secret: String,
}

pub(crate) fn stop_supervisor(handle: &AppHandle) {
    let Some(state) = handle.try_state::<ShellState>() else {
        return;
    };
    let Ok(mut guard) = state.supervisor.lock() else {
        return;
    };
    if let Some(mut supervisor) = guard.take() {
        supervisor.stop();
    }
}

fn resolve_state_dir(app: &tauri::App) -> Result<PathBuf, io::Error> {
    if let Some(configured) = std::env::var_os("KATOR_STATE_DIR")
        && !configured.is_empty()
    {
        return Ok(PathBuf::from(configured));
    }
    app.path().app_local_data_dir().map_err(io::Error::other)
}

fn focus_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// The full installer runs `--install-tools <archives> <destination>` to unpack the tools it
/// carries (`nsis/hooks.nsh`). `--command-path add|remove` turns the `kator` command on or off.
/// Returns the exit code, or `None` for a normal start.
#[must_use]
pub fn run_installer_step() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    let step = args.next()?;
    if step == "--command-path" {
        let action = args.next().unwrap_or_default();
        return Some(i32::from(
            command_path::run(&action.to_string_lossy()).is_err(),
        ));
    }
    if step != "--install-tools" {
        return None;
    }
    let (Some(archives), Some(destination), None) = (args.next(), args.next(), args.next()) else {
        return Some(2);
    };
    let result = update_files::install_tools(archives.as_ref(), destination.as_ref());
    Some(i32::from(result.is_err()))
}

/// Runs the Tauri desktop shell and its supervised local sidecar.
///
/// # Panics
///
/// Panics if Tauri cannot construct the application context or event loop.
pub fn run() {
    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(dir) = PANIC_STATE_DIR.get() {
            supervisor::record_crash_code(dir, "shell_panic");
        }
        previous_hook(info);
    }));
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            focus_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            native::pick_media_files,
            native::pick_subtitle_file,
            native::pick_project_folder,
            native::pick_export_file,
            native::open_folder,
            window::window_minimize,
            window::window_toggle_maximize,
            window::window_is_maximized,
            window::window_close,
            window::window_set_background_color,
            updater::update_status,
            updater::repair_voice_engine,
            updater::repair_whisper_engine,
            updater::update_check,
            updater::update_download,
            updater::update_cancel,
            updater::update_install,
            updater::update_rollback,
            updater::update_set_channel,
            resource_monitor::diagnostics_runtime_snapshot,
            resource_monitor::diagnostics_runtime_history,
            resource_monitor::diagnostics_stop_process
        ])
        .setup(|app| {
            let state_dir = resolve_state_dir(app).map_err(io::Error::other)?;
            fs::create_dir_all(&state_dir).map_err(io::Error::other)?;
            let _ = PANIC_STATE_DIR.set(state_dir.clone());
            let supervisor = SidecarSupervisor::start(&state_dir).map_err(|error| {
                updater::offer_rollback_after_failed_start(app.handle(), &state_dir);
                io::Error::other(error)
            })?;
            let connection = supervisor.connection().clone();
            let native_grant_secret = supervisor.native_grant_secret().to_string();
            let server_url: Url = supervisor.server_url().parse().map_err(io::Error::other)?;
            let server_port = server_url.port_or_known_default();
            let (window_url, dev_port) = resolve_window_url(server_url);
            let initialization_script = supervisor
                .initialization_script()
                .map_err(io::Error::other)?;
            let _ = app.manage(ShellState {
                supervisor: Mutex::new(Some(supervisor)),
                connection,
                native_grant_secret,
            });
            let _ = app.manage(updater::UpdaterState::new(app.handle(), &state_dir));
            let _ = app.manage(resource_monitor::ResourceMonitorState::new(state_dir.clone()));
            let handle = app.handle().clone();
            std::thread::spawn(move || updater::clean_up(&handle));
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(window_url))
                .title("Kator")
                .decorations(false)
                .background_color(tauri::window::Color(19, 19, 19, 255))
                .inner_size(1440.0, 900.0)
                .min_inner_size(900.0, 670.0)
                .initialization_script(initialization_script)
                .on_navigation(move |target| {
                    let p = target.port_or_known_default();
                    target.scheme() == "http"
                        && target.host_str() == Some("127.0.0.1")
                        && (p == server_port || (dev_port.is_some() && p == dev_port))
                })
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Destroyed => stop_supervisor(window.app_handle()),
            // The webview gets no drag events of its own while the shell takes file drops.
            WindowEvent::DragDrop(DragDropEvent::Enter { .. }) => {
                let _ = window.emit("kator://native-drag", true);
            }
            WindowEvent::DragDrop(DragDropEvent::Leave) => {
                let _ = window.emit("kator://native-drag", false);
            }
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                let _ = window.emit("kator://native-drag", false);
                // An empty list tells the editor that the drop could not be used.
                let granted =
                    native::register_dropped_paths(window.app_handle(), paths).unwrap_or_default();
                let _ = window.emit("kator://native-drop", granted);
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building the Kator desktop shell");
    app.run(|handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            stop_supervisor(handle);
        }
    });
}

#[cfg(debug_assertions)]
pub(crate) fn parse_loopback_dev_url(raw: &str) -> Option<Url> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if parsed.scheme() == "http"
        && parsed.host_str() == Some("127.0.0.1")
        && parsed.port().is_some()
    {
        Some(parsed)
    } else {
        None
    }
}

/// In debug builds only, allows `pnpm desktop:dev` to point the webview at a loopback Vite HMR
/// server (`http://127.0.0.1:<port>`) while still connecting to the local sidecar backend.
/// Compiled out in release builds so packaged installers can never redirect the webview.
fn resolve_window_url(server_url: Url) -> (Url, Option<u16>) {
    #[cfg(debug_assertions)]
    if let Ok(raw) = std::env::var("KATOR_DEV_FRONTEND_URL")
        && let Some(dev_url) = parse_loopback_dev_url(&raw)
    {
        let dev_port = dev_url.port_or_known_default();
        return (dev_url, dev_port);
    }
    (server_url, None)
}

#[cfg(all(test, debug_assertions))]
mod dev_url_tests {
    use super::parse_loopback_dev_url;

    #[test]
    fn accepts_only_http_loopback_with_explicit_port() {
        assert!(parse_loopback_dev_url("http://127.0.0.1:5173").is_some());
        assert!(parse_loopback_dev_url("http://192.168.1.50:5173").is_none());
        assert!(parse_loopback_dev_url("https://127.0.0.1:5173").is_none());
        assert!(parse_loopback_dev_url("http://localhost:5173").is_none());
        assert!(parse_loopback_dev_url("http://127.0.0.1").is_none());
    }
}
