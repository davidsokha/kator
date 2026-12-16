// Tauri command injection provides owned handles; the command signatures use ownership by design.
#![allow(clippy::needless_pass_by_value)]

use tauri::window::Color;
use tauri::{AppHandle, Manager};

fn main_window(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    app.get_webview_window("main")
        .ok_or_else(|| "The Kator desktop window is not ready.".to_string())
}

#[tauri::command]
pub fn window_minimize(app: AppHandle) -> Result<(), String> {
    main_window(&app)?
        .minimize()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle) -> Result<bool, String> {
    let window = main_window(&app)?;
    if window.is_maximized().map_err(|error| error.to_string())? {
        window.unmaximize().map_err(|error| error.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|error| error.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
pub fn window_is_maximized(app: AppHandle) -> Result<bool, String> {
    main_window(&app)?
        .is_maximized()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn window_close(app: AppHandle) -> Result<(), String> {
    main_window(&app)?.close().map_err(|error| error.to_string())
}

fn background_color_for_theme(theme: &str) -> Result<Color, String> {
    match theme {
        "dark" => Ok(Color(19, 19, 19, 255)),
        "light" => Ok(Color(242, 242, 242, 255)),
        _ => Err(format!("Unsupported theme: {theme}")),
    }
}

/// Keeps the native window and WebView2 backdrop on the editor's base surface so exposed
/// pixels during resize never flash the default white WebView2 background. Colors mirror
/// `--kator-surface-base` in `apps/web/src/ui/tokens.css`.
#[tauri::command]
pub fn window_set_background_color(app: AppHandle, theme: String) -> Result<(), String> {
    let color = background_color_for_theme(&theme)?;
    main_window(&app)?
        .set_background_color(Some(color))
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::background_color_for_theme;
    use tauri::window::Color;

    #[test]
    fn maps_supported_themes_to_surface_base_colors() {
        assert_eq!(
            background_color_for_theme("dark"),
            Ok(Color(19, 19, 19, 255))
        );
        assert_eq!(
            background_color_for_theme("light"),
            Ok(Color(242, 242, 242, 255))
        );
    }

    #[test]
    fn rejects_unsupported_themes() {
        let error = background_color_for_theme("sepia").unwrap_err();
        assert!(error.contains("Unsupported theme: sepia"));
    }
}
