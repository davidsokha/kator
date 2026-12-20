#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = kator_desktop_lib::run_installer_step() {
        std::process::exit(code);
    }
    kator_desktop_lib::run();
}
