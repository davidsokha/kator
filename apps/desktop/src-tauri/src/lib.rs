mod supervisor;

use std::io;
use std::sync::Mutex;
use supervisor::SidecarSupervisor;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

struct ShellState {
    supervisor: Mutex<Option<SidecarSupervisor>>,
}

fn stop_supervisor(handle: &AppHandle) {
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

/// Runs the Tauri desktop shell and its supervised local sidecar.
///
/// # Panics
///
/// Panics if Tauri cannot construct the application context or event loop.
pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let supervisor = SidecarSupervisor::start().map_err(io::Error::other)?;
            let url: Url = supervisor.server_url().parse().map_err(io::Error::other)?;
            let port = url.port_or_known_default();
            let initialization_script = supervisor
                .initialization_script()
                .map_err(io::Error::other)?;
            let _ = app.manage(ShellState {
                supervisor: Mutex::new(Some(supervisor)),
            });
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Kator")
                .inner_size(1440.0, 900.0)
                .min_inner_size(900.0, 670.0)
                .initialization_script(initialization_script)
                .on_navigation(move |target| {
                    target.scheme() == "http"
                        && target.host_str() == Some("127.0.0.1")
                        && target.port_or_known_default() == port
                })
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                stop_supervisor(window.app_handle());
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building the Kator desktop shell");
    app.run(|handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            stop_supervisor(handle);
        }
    });
}
