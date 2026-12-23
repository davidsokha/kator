//! Going back to the version that the last in-app update replaced (docs/split-update-design.md).
//!
//! The update installer moves the old app into `kator-previous`. Its tools stay in
//! `kator-components`, so going back only swaps files and works without a network connection.

use crate::update_files::manifest_folders;
use semver::Version;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

const PREVIOUS_DIR: &str = "kator-previous";
/// The version that was just left. It is deleted once the other one has started.
const DISCARDED_DIR: &str = "kator-discarded";
const RUNTIME_DIR: &str = "runtime";
const UNINSTALLER: &str = "uninstall.exe";
const RENAME_ATTEMPTS: u32 = 20;
const RENAME_DELAY: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviousVersion {
    pub version: String,
    /// Tool folders that version needs.
    pub folders: Vec<String>,
    /// False when this version may have saved data that the older one cannot read.
    pub can_read_data: bool,
}

struct AppInfo {
    version: Version,
    data_format: u64,
    folders: Vec<String>,
}

fn app_info(runtime: &Path) -> Option<AppInfo> {
    let manifest = fs::read(runtime.join("runtime-manifest.json")).ok()?;
    let manifest: serde_json::Value = serde_json::from_slice(&manifest).ok()?;
    Some(AppInfo {
        version: Version::parse(manifest.get("appVersion")?.as_str()?).ok()?,
        data_format: manifest.get("dataFormat")?.as_u64()?,
        folders: manifest_folders(&manifest)?,
    })
}

/// The kept older version, if it is complete.
pub fn find_previous(install_dir: &Path, executable: &str) -> Option<PreviousVersion> {
    let previous_dir = install_dir.join(PREVIOUS_DIR);
    let previous = app_info(&previous_dir.join(RUNTIME_DIR))?;
    let current = app_info(&install_dir.join(RUNTIME_DIR))?;
    let complete = previous_dir.join(executable).is_file()
        && previous_dir.join(UNINSTALLER).is_file()
        && previous
            .folders
            .iter()
            .all(|folder| crate::update_files::has_component(install_dir, folder));
    (complete && previous.version < current.version).then(|| PreviousVersion {
        version: previous.version.to_string(),
        folders: previous.folders,
        can_read_data: previous.data_format >= current.data_format,
    })
}

/// Antivirus scans and closing processes can hold a file for a moment.
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    let mut attempt = 1;
    loop {
        match fs::rename(from, to) {
            Err(error)
                if attempt < RENAME_ATTEMPTS && error.kind() == io::ErrorKind::PermissionDenied =>
            {
                attempt += 1;
                thread::sleep(RENAME_DELAY);
            }
            result => return result,
        }
    }
}

/// Puts the kept version in place of this one. The local server must be stopped first. Windows
/// allows moving the program that is running. If a step fails, the earlier ones are undone.
pub fn swap(install_dir: &Path, executable: &str) -> io::Result<()> {
    let previous_dir = install_dir.join(PREVIOUS_DIR);
    let discarded_dir = install_dir.join(DISCARDED_DIR);
    if discarded_dir.exists() {
        fs::remove_dir_all(&discarded_dir)?;
    }
    fs::create_dir(&discarded_dir)?;
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();
    for name in [RUNTIME_DIR, executable, UNINSTALLER] {
        for (from, to) in [
            (install_dir, discarded_dir.as_path()),
            (previous_dir.as_path(), install_dir),
        ] {
            let (from, to) = (from.join(name), to.join(name));
            if let Err(error) = rename(&from, &to) {
                for (from, to) in done.iter().rev() {
                    let _ = rename(to, from);
                }
                return Err(error);
            }
            done.push((from, to));
        }
    }
    let _ = fs::remove_dir_all(&previous_dir);
    Ok(())
}

/// Deletes the version that was left by going back. Runs after this version's server has started.
pub fn remove_discarded(install_dir: &Path) {
    let discarded = install_dir.join(DISCARDED_DIR);
    // The program that was replaced may still be closing.
    for _ in 0..RENAME_ATTEMPTS {
        if !discarded.is_dir() || fs::remove_dir_all(&discarded).is_ok() {
            return;
        }
        thread::sleep(RENAME_DELAY);
    }
}

/// Updates the version that Windows shows in its list of installed apps.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn register_version(product: &str, version: &str) {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW};
    let key = wide(&format!(
        "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{product}"
    ));
    let name = wide("DisplayVersion");
    let value = wide(version);
    let size = u32::try_from(value.len() * 2).unwrap_or_default();
    // SAFETY: every pointer is to a NUL-terminated buffer that outlives the call, and `size` is the
    // length of `value` in bytes.
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            REG_SZ,
            value.as_ptr().cast(),
            size,
        );
    }
}

#[cfg(not(windows))]
pub fn register_version(_product: &str, _version: &str) {}

/// Asks whether to go back after this version failed to start. There is no app window yet, and the
/// language setting lives in it, so the question is in English and Khmer.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn ask_after_failed_start(product: &str, current: &str, previous: &str) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IDYES, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, MessageBoxW,
    };
    let text = wide(&format!(
        "Kator {current} could not start.\n\nGo back to Kator {previous}? Your projects stay as they are.\n\n\
         Kator {current} មិនអាចចាប់ផ្ដើមបានទេ។ ត្រឡប់ទៅ Kator {previous} វិញឬ? គម្រោងរបស់អ្នកនៅដដែល។"
    ));
    let title = wide(product);
    // SAFETY: both strings are NUL-terminated and outlive the call; no owner window is needed.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND,
        ) == IDYES
    }
}

#[cfg(not(windows))]
pub fn ask_after_failed_start(_product: &str, _current: &str, _previous: &str) -> bool {
    false
}

/// Says that Kator could not start when there is no earlier version to go back to. Without it a
/// release build ends with no window and no message.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn tell_failed_start(product: &str, current: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MB_ICONERROR, MB_OK, MB_SETFOREGROUND, MessageBoxW,
    };
    let text = wide(&format!(
        "Kator {current} could not start.\n\nRestart your computer and try again. If it still fails, reinstall Kator. Your projects stay as they are.\n\n\
         Kator {current} មិនអាចចាប់ផ្ដើមបានទេ។ សូមបើកកុំព្យូទ័រឡើងវិញ ហើយព្យាយាមម្ដងទៀត។ បើនៅតែមិនបាន សូមដំឡើង Kator ឡើងវិញ។ គម្រោងរបស់អ្នកនៅដដែល។"
    ));
    let title = wide(product);
    // SAFETY: both strings are NUL-terminated and outlive the call; no owner window is needed.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR | MB_SETFOREGROUND,
        );
    }
}

#[cfg(not(windows))]
pub fn tell_failed_start(_product: &str, _current: &str) {}

#[cfg(windows)]
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = "kator-desktop.exe";

    struct Install(PathBuf);

    impl Install {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("kator-rollback-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            let install = Self(path);
            install.add("", "1.1.0", 1, 'b');
            install.add(PREVIOUS_DIR, "1.0.0", 1, 'a');
            install
        }

        fn add(&self, dir: &str, version: &str, data_format: u64, tool: char) {
            let dir = self.0.join(dir);
            let folder = format!("node-{}", tool.to_string().repeat(64));
            fs::create_dir_all(dir.join(RUNTIME_DIR)).expect("runtime");
            fs::create_dir_all(self.0.join("kator-components").join(&folder)).expect("tool");
            let manifest = serde_json::json!({
                "appVersion": version, "dataFormat": data_format, "components": { "node": folder }
            });
            let file = dir.join(RUNTIME_DIR).join("runtime-manifest.json");
            fs::write(file, manifest.to_string()).expect("manifest");
            for name in [EXE, UNINSTALLER] {
                fs::write(dir.join(name), version).expect("program");
            }
        }

        fn previous(&self) -> Option<PreviousVersion> {
            find_previous(&self.0, EXE)
        }

        fn versions(&self) -> [String; 3] {
            let info = app_info(&self.0.join(RUNTIME_DIR)).expect("app");
            let read = |name: &str| fs::read_to_string(self.0.join(name)).expect("program");
            [info.version.to_string(), read(EXE), read(UNINSTALLER)]
        }
    }

    impl Drop for Install {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn goes_back_to_the_kept_version_once() {
        let install = Install::new("swap");
        let previous = install.previous().expect("previous");
        assert_eq!(previous.version, "1.0.0");
        assert!(previous.can_read_data);

        swap(&install.0, EXE).expect("swap");
        assert_eq!(install.versions(), ["1.0.0"; 3]);
        assert_eq!(install.previous(), None);
        assert!(!install.0.join(PREVIOUS_DIR).exists());

        remove_discarded(&install.0);
        assert!(!install.0.join(DISCARDED_DIR).exists());
    }

    #[test]
    fn a_failed_step_puts_every_file_back() {
        let install = Install::new("undo");
        let uninstaller = install.0.join(PREVIOUS_DIR).join(UNINSTALLER);
        fs::remove_file(&uninstaller).expect("remove");
        assert!(swap(&install.0, EXE).is_err());
        assert_eq!(install.versions(), ["1.1.0"; 3]);
        fs::write(&uninstaller, "1.0.0").expect("restore");
        assert_eq!(install.previous().expect("previous").version, "1.0.0");
    }

    #[test]
    fn data_from_a_newer_format_is_not_handed_to_the_older_version() {
        let install = Install::new("format");
        install.add("", "1.1.0", 2, 'b');
        assert!(!install.previous().expect("previous").can_read_data);
    }

    #[test]
    fn offers_only_a_complete_older_version() {
        let install = Install::new("complete");
        let tool = format!("node-{}", "a".repeat(64));
        let tool = install.0.join("kator-components").join(tool);
        fs::remove_dir(&tool).expect("tool");
        assert_eq!(install.previous(), None);
        fs::create_dir(&tool).expect("tool");
        assert!(install.previous().is_some());

        install.add(PREVIOUS_DIR, "1.1.0", 1, 'a');
        assert_eq!(install.previous(), None, "same version");

        let manifest = install.0.join(PREVIOUS_DIR).join(RUNTIME_DIR);
        fs::write(manifest.join("runtime-manifest.json"), "{}").expect("manifest");
        assert_eq!(install.previous(), None, "unknown version");
    }
}
