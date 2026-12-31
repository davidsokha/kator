fn main() {
    let attributes =
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "pick_media_files",
            "pick_subtitle_file",
            "pick_project_folder",
            "pick_export_file",
            "open_folder",
            "window_minimize",
            "window_toggle_maximize",
            "window_is_maximized",
            "window_close",
            "window_set_background_color",
            "update_status",
            "repair_voice_engine",
            "repair_whisper_engine",
            "update_check",
            "update_download",
            "update_cancel",
            "update_install",
            "update_rollback",
            "update_set_channel",
            "diagnostics_runtime_snapshot",
            "diagnostics_runtime_history",
            "diagnostics_stop_process",
        ]));
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
