use crate::ShellState;
use crate::supervisor::ConnectionInfo;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_dialog::DialogExt;

const MEDIA_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "mkv", "webm", "m4v", "avi", "mpg", "mpeg", "mp3", "wav", "m4a", "aac", "flac",
    "ogg", "opus", "png", "jpg", "jpeg", "webp", "bmp", "gif", "svg",
];
const SUBTITLE_EXTENSIONS: &[&str] = &["srt", "vtt", "ass", "ssa"];

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn register_native_grants(
    connection: &ConnectionInfo,
    secret: &str,
    paths: &[String],
) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    let url: Url = connection
        .server_url
        .parse()
        .map_err(|error| format!("Invalid local server URL: {error}"))?;
    if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") {
        return Err("Native grants require the authenticated loopback server".to_string());
    }
    let port = url
        .port_or_known_default()
        .ok_or_else(|| "Local server has no port".to_string())?;
    let body = serde_json::to_string(&serde_json::json!({ "paths": paths }))
        .map_err(|error| format!("Could not encode native grants: {error}"))?;
    let request = format!(
        "POST /api/library/native-grants HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {}\r\nx-kator-native-grant: {secret}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        connection.token,
        body.len()
    );
    let mut stream = TcpStream::connect(("127.0.0.1", port))
        .map_err(|error| format!("Could not reach the local server for native grants: {error}"))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(|error| format!("Could not configure native grant request timeout: {error}"))?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|error| format!("Could not configure native grant request timeout: {error}"))?;
    stream
        .write_all(request.as_bytes())
        .map_err(|error| format!("Could not register native grants: {error}"))?;
    let mut response = String::new();
    stream
        .read_to_string(&mut response)
        .map_err(|error| format!("Could not read native grant response: {error}"))?;
    let status_line = response.lines().next().unwrap_or_default();
    if !(status_line.starts_with("HTTP/1.1 200") || status_line.starts_with("HTTP/1.0 200")) {
        return Err("The local server refused the native path grant".to_string());
    }
    Ok(())
}

#[derive(serde::Deserialize)]
struct ServerActivity {
    active: Vec<String>,
}

/// Kinds of work the local server is doing that a restart would interrupt.
pub(crate) fn server_activity(connection: &ConnectionInfo) -> Result<Vec<String>, String> {
    let port = connection
        .server_url
        .parse::<Url>()
        .ok()
        .filter(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"))
        .and_then(|url| url.port_or_known_default())
        .ok_or("Server activity requires the loopback server")?;
    let request = || -> std::io::Result<String> {
        let mut stream = TcpStream::connect(("127.0.0.1", port))?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        stream.set_write_timeout(Some(Duration::from_secs(5)))?;
        // HTTP/1.0 keeps the reply free of chunk markers.
        let request = format!(
            "GET /api/activity HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {}\r\n\r\n",
            connection.token
        );
        stream.write_all(request.as_bytes())?;
        let mut response = String::new();
        stream.read_to_string(&mut response)?;
        Ok(response)
    };
    let response = request().map_err(|error| format!("Could not read server activity: {error}"))?;
    let (head, body) = response
        .split_once("\r\n\r\n")
        .ok_or("Invalid server activity response")?;
    if head.split(' ').nth(1) != Some("200") {
        return Err("The local server refused the activity request".to_string());
    }
    serde_json::from_str::<ServerActivity>(body)
        .map(|activity| activity.active)
        .map_err(|error| format!("Invalid server activity: {error}"))
}

fn register_selected(app: &AppHandle, paths: &[String]) -> Result<(), String> {
    let state = app
        .try_state::<ShellState>()
        .ok_or_else(|| "Desktop shell is not ready".to_string())?;
    register_native_grants(&state.connection, &state.native_grant_secret, paths)
}

#[tauri::command]
pub async fn pick_media_files(
    app: AppHandle,
    title: Option<String>,
    filter_name: Option<String>,
) -> Result<Vec<String>, String> {
    let dialog_title = title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Import media");
    let dialog_filter = filter_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Media");
    let picked = app
        .dialog()
        .file()
        .set_title(dialog_title)
        .add_filter(dialog_filter, MEDIA_EXTENSIONS)
        .blocking_pick_files();
    let Some(files) = picked else {
        return Ok(Vec::new());
    };
    let mut paths = Vec::with_capacity(files.len());
    for file in files {
        let path = file
            .into_path()
            .map_err(|error| format!("Could not resolve the selected file: {error}"))?;
        paths.push(path_string(&path));
    }
    register_selected(&app, &paths)?;
    Ok(paths)
}

#[tauri::command]
pub async fn pick_subtitle_file(
    app: AppHandle,
    title: Option<String>,
    filter_name: Option<String>,
) -> Result<Vec<String>, String> {
    let dialog_title = title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Choose a subtitle file");
    let dialog_filter = filter_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Subtitles");
    let picked = app
        .dialog()
        .file()
        .set_title(dialog_title)
        .add_filter(dialog_filter, SUBTITLE_EXTENSIONS)
        .blocking_pick_files();
    let Some(files) = picked else {
        return Ok(Vec::new());
    };
    let mut paths = Vec::with_capacity(files.len());
    for file in files {
        let path = file
            .into_path()
            .map_err(|error| format!("Could not resolve the selected subtitle: {error}"))?;
        paths.push(path_string(&path));
    }
    register_selected(&app, &paths)?;
    Ok(paths)
}

#[tauri::command]
pub async fn pick_export_file(
    app: AppHandle,
    title: String,
    filename: String,
) -> Result<Option<(String, String)>, String> {
    let picked = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("MP4", &["mp4"])
        .set_file_name(filename)
        .blocking_save_file();
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    let folder = path.parent().ok_or("Missing export folder")?;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Invalid export filename")?;
    let directory = path_string(folder);
    register_selected(&app, std::slice::from_ref(&directory))?;
    Ok(Some((directory, name.to_owned())))
}

#[tauri::command]
pub async fn pick_project_folder(
    app: AppHandle,
    title: Option<String>,
) -> Result<Option<String>, String> {
    let dialog_title = title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Open Kator project folder");
    let picked = app
        .dialog()
        .file()
        .set_title(dialog_title)
        .blocking_pick_folder();
    let Some(folder) = picked else {
        return Ok(None);
    };
    let path = folder
        .into_path()
        .map_err(|error| format!("Could not resolve the selected folder: {error}"))?;
    let path = path_string(&path);
    register_selected(&app, std::slice::from_ref(&path))?;
    Ok(Some(path))
}

/// Opens a folder in the platform file manager. Only a single existing directory is accepted;
/// no shell is involved and the path is passed as one argument.
#[tauri::command]
pub fn open_folder(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Choose a folder to open.".to_string());
    }
    let folder = PathBuf::from(trimmed);
    if !folder.is_absolute() {
        return Err("The folder path must be absolute.".to_string());
    }
    if !folder.is_dir() {
        return Err("The folder no longer exists.".to_string());
    }
    let mut command = if cfg!(target_os = "windows") {
        Command::new("explorer.exe")
    } else if cfg!(target_os = "macos") {
        Command::new("open")
    } else {
        Command::new("xdg-open")
    };
    command
        .arg(&folder)
        .spawn()
        .map_err(|error| format!("Could not open the folder: {error}"))?;
    Ok(())
}

/// Registers explicitly dropped native paths before the `WebView` is told about them.
pub fn register_dropped_paths(app: &AppHandle, paths: &[PathBuf]) -> Result<Vec<String>, String> {
    let existing = paths
        .iter()
        .filter(|path| path.exists())
        .map(|path| path_string(path))
        .collect::<Vec<_>>();
    register_selected(app, &existing)?;
    Ok(existing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_opening_relative_or_missing_folders() {
        assert!(open_folder("relative/folder".to_string()).is_err());
        assert!(open_folder(String::new()).is_err());
        assert!(open_folder("Z:\\definitely-missing-kator-folder".to_string()).is_err());
    }

    #[test]
    fn rejects_native_grants_for_a_non_loopback_url() {
        let connection = ConnectionInfo {
            server_url: "http://192.168.1.2:4173".to_string(),
            project_id: String::new(),
            token: "token".to_string(),
        };
        let error = register_native_grants(&connection, "secret", &["C:/media/a.mp4".to_string()])
            .expect_err("non-loopback URL must be refused");
        assert!(error.contains("loopback"));
    }
}
