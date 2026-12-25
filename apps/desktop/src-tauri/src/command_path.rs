//! Adds the folder with `kator.cmd` to the user's `PATH`, or removes it. The installer runs this
//! instead of editing the value itself, because NSIS cuts off long values.
use std::path::Path;

/// The new `PATH`, or `None` when nothing changes. Every other entry stays exactly as it was.
fn edited(current: &str, directory: &str, add: bool) -> Option<String> {
    let same = |entry: &str| {
        entry
            .trim_matches('"')
            .trim_end_matches('\\')
            .eq_ignore_ascii_case(directory.trim_end_matches('\\'))
    };
    if add {
        if current.split(';').any(same) {
            return None;
        }
        let separator = if current.is_empty() || current.ends_with(';') {
            ""
        } else {
            ";"
        };
        return Some(format!("{current}{separator}{directory}"));
    }
    if !current.split(';').any(same) {
        return None;
    }
    let kept: Vec<&str> = current.split(';').filter(|entry| !same(entry)).collect();
    Some(kept.join(";"))
}

/// Runs `--command-path add` or `--command-path remove` for the installation of this program.
pub fn run(action: &str) -> Result<(), String> {
    let add = match action {
        "add" => true,
        "remove" => false,
        _ => return Err("Expected add or remove".to_string()),
    };
    let program = std::env::current_exe().map_err(|error| error.to_string())?;
    let install_dir = program.parent().ok_or("No installation folder")?;
    let directory = command_directory(install_dir)?;
    let (current, kind) = registry::read()?;
    match edited(&current, &directory, add) {
        Some(value) => registry::write(&value, kind),
        None => Ok(()),
    }
}

fn command_directory(install_dir: &Path) -> Result<String, String> {
    let directory = install_dir.join("runtime").join("bin");
    let text = directory.to_str().ok_or("Unsupported folder name")?;
    // `PATH` has no way to write an entry that contains its own separator.
    if text.contains(';') {
        return Err("The installation folder contains a semicolon".to_string());
    }
    Ok(text.to_string())
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod registry {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        HKEY_CURRENT_USER, REG_EXPAND_SZ, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
        RegGetValueW, RegSetKeyValueW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// The user's `PATH` as stored, with `%VARIABLES%` left alone, and its registry type.
    pub fn read() -> Result<(String, u32), String> {
        let (key, name) = (wide("Environment"), wide("Path"));
        let mut buffer = vec![0_u16; 4096];
        loop {
            let mut kind = 0_u32;
            let mut size = u32::try_from(buffer.len() * 2).map_err(|error| error.to_string())?;
            // SAFETY: the names are NUL-terminated, `size` is the length of `buffer` in bytes, and
            // every pointer outlives the call.
            let status = unsafe {
                RegGetValueW(
                    HKEY_CURRENT_USER,
                    key.as_ptr(),
                    name.as_ptr(),
                    RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND,
                    &raw mut kind,
                    buffer.as_mut_ptr().cast(),
                    &raw mut size,
                )
            };
            match status {
                ERROR_SUCCESS => {
                    let length = buffer
                        .iter()
                        .position(|unit| *unit == 0)
                        .unwrap_or(buffer.len());
                    // Never write back a value that could not be read exactly.
                    let text = String::from_utf16(&buffer[..length])
                        .map_err(|_| "The user PATH is not valid text".to_string())?;
                    return Ok((text, kind));
                }
                ERROR_FILE_NOT_FOUND => return Ok((String::new(), REG_EXPAND_SZ)),
                ERROR_MORE_DATA => buffer.resize(buffer.len() * 2, 0),
                error => return Err(format!("Could not read the user PATH ({error})")),
            }
        }
    }

    pub fn write(value: &str, kind: u32) -> Result<(), String> {
        let (key, name, data) = (wide("Environment"), wide("Path"), wide(value));
        let size = u32::try_from(data.len() * 2).map_err(|error| error.to_string())?;
        // SAFETY: the names and `data` are NUL-terminated, `size` is the length of `data` in bytes,
        // and every pointer outlives the call.
        let status = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                kind,
                data.as_ptr().cast(),
                size,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!("Could not change the user PATH ({status})"));
        }
        // New terminals then see the change without signing out.
        // SAFETY: `key` is NUL-terminated and outlives the call, which waits at most a second for
        // each window.
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                key.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                1000,
                std::ptr::null_mut(),
            );
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod registry {
    pub fn read() -> Result<(String, u32), String> {
        Err("Only Windows installs the kator command".to_string())
    }

    pub fn write(_value: &str, _kind: u32) -> Result<(), String> {
        Err("Only Windows installs the kator command".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{command_directory, edited};
    use std::path::Path;

    const BIN: &str = r"C:\Users\me\AppData\Local\Kator\runtime\bin";

    #[test]
    fn adds_the_folder_once_and_keeps_every_other_entry() {
        let current = r"%USERPROFILE%\go\bin;;C:\Tools\";
        let added = edited(current, BIN, true).expect("a change");
        assert_eq!(added, format!("{current};{BIN}"));
        assert_eq!(edited(&added, BIN, true), None);
        assert_eq!(edited(&added, BIN, false).as_deref(), Some(current));
        assert_eq!(edited("", BIN, true).as_deref(), Some(BIN));
        assert_eq!(edited(r"C:\A;", BIN, true), Some(format!(r"C:\A;{BIN}")));
    }

    #[test]
    fn recognizes_other_spellings_and_leaves_similar_folders() {
        let spelled = format!(r#"C:\A;"{}\";{BIN}2"#, BIN.to_uppercase());
        assert_eq!(edited(&spelled, BIN, true), None);
        assert_eq!(edited(&spelled, BIN, false), Some(format!(r"C:\A;{BIN}2")));
        assert_eq!(edited(r"C:\A", BIN, false), None);
        assert_eq!(edited(BIN, BIN, false).as_deref(), Some(""));
    }

    #[test]
    fn refuses_a_folder_that_path_cannot_hold() {
        assert!(command_directory(Path::new("/opt/a;b")).is_err());
        assert!(command_directory(Path::new("/opt/kator")).is_ok());
    }
}
