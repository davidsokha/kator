//! Downloading, verifying and cleaning up the tools that updates bring.

use crate::updater::{NETWORK_TIMEOUT, RELEASES_URL};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

const COMPONENTS_DIR: &str = "kator-components";
const PENDING_FILE: &str = "pending.json";
const PARTIAL_PREFIX: &str = ".partial-";

const ARCHIVE_SUFFIX: &str = ".pack.zst";
const ARCHIVE_MAGIC: &[u8; 8] = b"KATORPK1";
const MAX_WINDOW_LOG: u32 = 27;
const MAX_HEADER_BYTES: u32 = 4 * 1024 * 1024;
const MAX_FILES: usize = 2_000;
const MAX_UNPACKED_BYTES: u64 = 1024 * 1024 * 1024;

/// Closed failure codes. Raw messages, URLs and paths are not shown or logged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateError {
    Network,
    Invalid,
    Disk,
    Unavailable,
    Rollback,
    /// The channel has no release yet, or GitHub did not return it.
    NotOffered,
}

impl From<io::Error> for UpdateError {
    fn from(_: io::Error) -> Self {
        Self::Disk
    }
}

impl From<reqwest::Error> for UpdateError {
    fn from(_: reqwest::Error) -> Self {
        Self::Network
    }
}

impl From<tauri_plugin_updater::Error> for UpdateError {
    fn from(error: tauri_plugin_updater::Error) -> Self {
        use tauri_plugin_updater::Error;
        match error {
            Error::Reqwest(_) | Error::Network(_) => Self::Network,
            // Every unsuccessful answer from GitHub, such as 404 for a channel with no release.
            Error::ReleaseNotFound => Self::NotOffered,
            Error::Io(_) => Self::Disk,
            _ => Self::Invalid,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Component {
    pub folder: String,
    pub url: String,
    pub size: u64,
    pub sha256: String,
}

/// Tools already unpacked for an update that is not installed yet.
#[derive(Debug, Serialize, Deserialize)]
pub struct PendingUpdate {
    pub version: String,
    pub folders: Vec<String>,
}

impl PendingUpdate {
    pub fn save(&self, work_dir: &Path) -> Result<(), UpdateError> {
        let text = serde_json::to_vec(self).map_err(|_| UpdateError::Disk)?;
        Ok(fs::write(work_dir.join(PENDING_FILE), text)?)
    }
}

#[derive(Debug, Clone)]
pub struct Installation {
    pub directory: PathBuf,
    /// File name of the app's program.
    pub executable: String,
    pub components_dir: PathBuf,
    pub folders: Vec<String>,
}

pub fn is_allowed_download(url: &str) -> bool {
    url.starts_with(RELEASES_URL)
        || (cfg!(debug_assertions) && url.starts_with("http://127.0.0.1:"))
}

fn is_component_folder(name: &str) -> bool {
    name.rsplit_once('-').is_some_and(|(component, digest)| {
        !component.is_empty()
            && component
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
            && is_sha256(digest)
    })
}

fn is_sha256(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().fold(String::new(), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    })
}

/// Only a copy made by the installer can be updated by it.
pub fn installation() -> Option<Installation> {
    let executable = std::env::current_exe().ok()?;
    installation_at(executable.parent()?, executable.file_name()?.to_str()?)
}

pub fn has_component(install_dir: &Path, folder: &str) -> bool {
    is_component_folder(folder) && install_dir.join(COMPONENTS_DIR).join(folder).is_dir()
}

/// The tool folders that a runtime manifest names.
pub fn manifest_folders(manifest: &serde_json::Value) -> Option<Vec<String>> {
    manifest
        .get("components")?
        .as_object()?
        .values()
        .map(|folder| folder.as_str().map(str::to_owned))
        .collect()
}

fn installation_at(directory: &Path, executable: &str) -> Option<Installation> {
    if !directory.join("uninstall.exe").is_file() {
        return None;
    }
    let manifest = fs::read(directory.join("runtime").join("runtime-manifest.json")).ok()?;
    let manifest: serde_json::Value = serde_json::from_slice(&manifest).ok()?;
    Some(Installation {
        directory: directory.to_path_buf(),
        executable: executable.to_owned(),
        components_dir: directory.join(COMPONENTS_DIR),
        folders: manifest_folders(&manifest)?,
    })
}

pub fn feed_components(feed: &serde_json::Value) -> Result<Vec<Component>, UpdateError> {
    let components: HashMap<String, Component> = feed
        .get("components")
        .cloned()
        .and_then(|value| serde_json::from_value(value).ok())
        .ok_or(UpdateError::Invalid)?;
    let mut components: Vec<_> = components.into_values().collect();
    components.sort_by(|left, right| left.folder.cmp(&right.folder));
    let valid = !components.is_empty()
        && components.iter().all(|component| {
            is_component_folder(&component.folder)
                && is_allowed_download(&component.url)
                && is_sha256(&component.sha256)
                && (1..=MAX_UNPACKED_BYTES).contains(&component.size)
        });
    if valid {
        Ok(components)
    } else {
        Err(UpdateError::Invalid)
    }
}

/// Downloads an archive, continuing a partial file when the server allows it.
pub async fn download_component(
    component: &Component,
    archive: &Path,
    mut progress: impl FnMut(u64),
) -> Result<(), UpdateError> {
    let mut have = fs::metadata(archive).map_or(0, |file| file.len());
    if have > component.size {
        have = 0;
    }
    if have < component.size {
        let client = reqwest::Client::builder()
            .user_agent("kator-updater")
            .https_only(!cfg!(debug_assertions))
            .connect_timeout(NETWORK_TIMEOUT)
            .read_timeout(NETWORK_TIMEOUT)
            .build()?;
        let mut request = client.get(&component.url);
        if have > 0 {
            request = request.header("Range", format!("bytes={have}-"));
        }
        let mut response = request.send().await?.error_for_status()?;
        let resumed = response.status().as_u16() == 206
            && response
                .headers()
                .get("Content-Range")
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| value.starts_with(&format!("bytes {have}-")));
        let mut file = if resumed {
            OpenOptions::new().append(true).open(archive)?
        } else {
            have = 0;
            File::create(archive)?
        };
        while let Some(chunk) = response.chunk().await? {
            have += chunk.len() as u64;
            if have > component.size {
                break;
            }
            file.write_all(&chunk)?;
            progress(have);
        }
    }
    if have < component.size {
        return Err(UpdateError::Network);
    }
    let valid = have == component.size && sha256_of(archive)? == component.sha256;
    if !valid {
        let _ = fs::remove_file(archive);
        return Err(UpdateError::Invalid);
    }
    Ok(())
}

fn sha256_of(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            return Ok(hex(hash.finalize()));
        }
        hash.update(&buffer[..read]);
    }
}

#[derive(Deserialize)]
struct PackedFile {
    path: String,
    size: u64,
    sha256: String,
}

/// Same rule as `scripts/release-files.mjs`: plain relative paths without `.` or `..`.
fn is_safe_path(path: &str) -> bool {
    path.split('/').all(|part| {
        !matches!(part, "" | "." | "..")
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b" ._+@()-".contains(&byte))
    })
}

/// Unpacks into `components_dir/<folder>`, which appears only when every file is verified. The
/// folder name holds the digest of all names and contents, and the signed installer names the
/// folders it needs, so files from a changed archive are never used.
pub fn unpack_component(
    archive: File,
    folder: &str,
    components_dir: &Path,
) -> Result<(), UpdateError> {
    static ATTEMPT: AtomicU32 = AtomicU32::new(0);
    let destination = components_dir.join(folder);
    if destination.is_dir() {
        return Ok(());
    }
    let attempt = ATTEMPT.fetch_add(1, Ordering::Relaxed);
    let staging = components_dir.join(format!("{PARTIAL_PREFIX}{}-{attempt}", std::process::id()));
    fs::create_dir_all(&staging)?;
    let result = unpack_into(archive, folder, &staging).and_then(|()| {
        fs::rename(&staging, &destination).or_else(|error| {
            // Another attempt may have finished first.
            if destination.is_dir() {
                Ok(())
            } else {
                Err(error.into())
            }
        })
    });
    let _ = fs::remove_dir_all(&staging);
    result
}

/// Restore a missing component, or just its missing CPU executable after quarantine.
/// Never replace an existing file or merge unverified archive contents.
pub fn restore_engine_files(
    archive: File,
    folder: &str,
    components: &Path,
) -> Result<(), UpdateError> {
    let destination = components.join(folder);
    if !destination.exists() {
        return unpack_component(archive, folder, components);
    }
    let cpu = destination.join("cpu");
    if !destination.symlink_metadata()?.is_dir() || !cpu.symlink_metadata()?.is_dir() {
        return Err(UpdateError::Invalid);
    }
    let binary = if folder.starts_with("workers-whisper-") {
        "whisper-cli.exe"
    } else {
        "voxcpm_tts.exe"
    };
    let staging = components.join(format!("{PARTIAL_PREFIX}engine-{}", std::process::id()));
    fs::create_dir(&staging)?;
    let result = unpack_into(archive, folder, &staging).and_then(|()| {
        fs::hard_link(staging.join("cpu").join(binary), cpu.join(binary))?;
        Ok(())
    });
    let _ = fs::remove_dir_all(staging);
    result
}

/// Unpacks every tool archive the full installer carries into `components_dir`.
pub fn install_tools(archives: &Path, components_dir: &Path) -> Result<(), UpdateError> {
    let mut tools = Vec::new();
    for entry in fs::read_dir(archives)? {
        let path = entry?.path();
        let folder = path
            .file_name()
            .and_then(|name| name.to_str()?.strip_suffix(ARCHIVE_SUFFIX))
            .filter(|folder| is_component_folder(folder))
            .ok_or(UpdateError::Invalid)?
            .to_owned();
        tools.push((path, folder));
    }
    if tools.is_empty() {
        return Err(UpdateError::Invalid);
    }
    std::thread::scope(|scope| {
        let workers: Vec<_> = tools
            .iter()
            .map(|(path, folder)| {
                scope.spawn(move || unpack_component(File::open(path)?, folder, components_dir))
            })
            .collect();
        workers
            .into_iter()
            .try_for_each(|worker| worker.join().unwrap_or(Err(UpdateError::Disk)))
    })
}

fn unpack_into(archive: File, folder: &str, staging: &Path) -> Result<(), UpdateError> {
    let damaged = |_: io::Error| UpdateError::Invalid;
    let mut data = zstd::stream::read::Decoder::new(archive).map_err(damaged)?;
    data.window_log_max(MAX_WINDOW_LOG).map_err(damaged)?;
    let mut magic = [0_u8; ARCHIVE_MAGIC.len()];
    let mut length = [0_u8; 4];
    data.read_exact(&mut magic).map_err(damaged)?;
    data.read_exact(&mut length).map_err(damaged)?;
    let length = u32::from_le_bytes(length);
    if &magic != ARCHIVE_MAGIC || length > MAX_HEADER_BYTES {
        return Err(UpdateError::Invalid);
    }
    let mut header = vec![0_u8; length as usize];
    data.read_exact(&mut header).map_err(damaged)?;
    let files: Vec<PackedFile> =
        serde_json::from_slice(&header).map_err(|_| UpdateError::Invalid)?;
    if !matches_folder(&files, folder) {
        return Err(UpdateError::Invalid);
    }
    let mut buffer = vec![0_u8; 64 * 1024];
    for file in &files {
        let path = staging.join(&file.path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut output = File::create_new(&path)?;
        let mut hash = Sha256::new();
        let mut remaining = file.size;
        while remaining > 0 {
            let want = usize::try_from(remaining)
                .unwrap_or(usize::MAX)
                .min(buffer.len());
            let read = data.read(&mut buffer[..want]).map_err(damaged)?;
            if read == 0 {
                return Err(UpdateError::Invalid);
            }
            hash.update(&buffer[..read]);
            output.write_all(&buffer[..read])?;
            remaining -= read as u64;
        }
        if hex(hash.finalize()) != file.sha256 {
            return Err(UpdateError::Invalid);
        }
    }
    if data.read(&mut [0_u8; 1]).map_err(damaged)? != 0 {
        return Err(UpdateError::Invalid);
    }
    Ok(())
}

/// Checks the limits and that the file list has the digest in the folder name
/// (`componentDigest` in `scripts/runtime-components.mjs`).
fn matches_folder(files: &[PackedFile], folder: &str) -> bool {
    let total = files
        .iter()
        .try_fold(0_u64, |sum, file| sum.checked_add(file.size));
    let within_limits = files.len() <= MAX_FILES
        && total.is_some_and(|total| total <= MAX_UNPACKED_BYTES)
        && files.iter().all(|file| is_safe_path(&file.path));
    let mut listed: Vec<_> = files.iter().collect();
    listed.sort_by(|left, right| left.path.cmp(&right.path));
    let mut hash = Sha256::new();
    for file in listed {
        hash.update(format!("{}  {}\n", file.sha256, file.path));
    }
    let digest = hex(hash.finalize());
    within_limits && folder.rsplit_once('-').map(|(_, expected)| expected) == Some(digest.as_str())
}

/// `previous` are the tools of the version that Kator can go back to.
pub fn clean_up_at(
    installation: &Installation,
    work_dir: &Path,
    version: &str,
    previous: &[String],
) {
    let pending_path = work_dir.join(PENDING_FILE);
    let pending = fs::read(&pending_path)
        .ok()
        .and_then(|text| serde_json::from_slice::<PendingUpdate>(&text).ok())
        .filter(|pending| is_newer(&pending.version, version));
    if pending.is_none() {
        let _ = fs::remove_file(&pending_path);
    }
    let mut keep = installation.folders.clone();
    keep.extend_from_slice(previous);
    keep.extend(pending.into_iter().flat_map(|pending| pending.folders));
    let Ok(entries) = fs::read_dir(&installation.components_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // `file_type` does not follow links, so only real folders are removed.
        let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
        let ours = is_component_folder(&name) || name.starts_with(PARTIAL_PREFIX);
        if is_folder && ours && !keep.contains(&name) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn is_newer(candidate: &str, current: &str) -> bool {
    match (
        semver::Version::parse(candidate),
        semver::Version::parse(current),
    ) {
        (Ok(candidate), Ok(current)) => candidate > current,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made by `packComponent` in `scripts/release-files.mjs` from two files.
    const FIXTURE: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/component.pack.zst"
    );
    const FIXTURE_FOLDER: &str = include_str!("../tests/fixtures/component-folder.txt");

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("kator-updater-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).expect("scratch");
            Self(path)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn fixture() -> File {
        File::open(FIXTURE).expect("fixture")
    }

    fn folder(name: &str, digit: char) -> String {
        format!("{name}-{}", digit.to_string().repeat(64))
    }

    fn names(directory: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(directory)
            .expect("directory")
            .map(|entry| entry.expect("entry").file_name().to_string_lossy().into())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn unpacks_an_archive_made_by_the_release_script() {
        let scratch = Scratch::new("unpack");
        let name = FIXTURE_FOLDER.trim();
        unpack_component(fixture(), name, &scratch.0).expect("unpack");
        let read = |file: &str| fs::read_to_string(scratch.0.join(name).join(file)).expect("file");
        assert_eq!(read("bin/tool.txt"), "tool\n");
        assert_eq!(read("LICENSE"), "license\n");
        assert_eq!(names(&scratch.0), [name]);
    }

    #[test]
    fn refuses_archives_that_do_not_match_the_folder_or_are_damaged() {
        let scratch = Scratch::new("damaged");
        let result = unpack_component(fixture(), &folder("tool", '0'), &scratch.0);
        assert_eq!(result, Err(UpdateError::Invalid));

        let bytes = fs::read(FIXTURE).expect("fixture");
        let cut = scratch.0.join("cut.zst");
        fs::write(&cut, &bytes[..bytes.len() - 8]).expect("write");
        let cut = File::open(&cut).expect("cut");
        let result = unpack_component(cut, FIXTURE_FOLDER.trim(), &scratch.0);
        assert_eq!(result, Err(UpdateError::Invalid));
        assert_eq!(names(&scratch.0), ["cut.zst"]);
    }

    #[test]
    fn restores_only_a_missing_engine_binary() {
        let scratch = Scratch::new("restore");
        let files = [("cpu/other.dll", "new"), ("cpu/whisper-cli.exe", "engine")]
            .map(|(path, text)| (path, text, hex(Sha256::digest(text))));
        let mut listing = Sha256::new();
        for (path, _, digest) in &files {
            listing.update(format!("{digest}  {path}\n"));
        }
        let name = format!("workers-whisper-{}", hex(listing.finalize()));
        let header = serde_json::to_vec(&serde_json::Value::from_iter(files.iter().map(
            |(path, text, digest)| {
                serde_json::json!({"path": path, "size": text.len(), "sha256": digest})
            },
        )))
        .expect("header");
        let mut data = ARCHIVE_MAGIC.to_vec();
        data.extend((header.len() as u32).to_le_bytes());
        data.extend(header);
        data.extend(files.iter().flat_map(|(_, text, _)| text.bytes()));
        let archive = scratch.0.join("engine.zst");
        fs::write(&archive, zstd::encode_all(&data[..], 1).expect("pack")).expect("write");
        let tools = scratch.0.join("tools");
        let cpu = tools.join(&name).join("cpu");
        fs::create_dir_all(&cpu).expect("cpu");
        fs::write(cpu.join("other.dll"), "kept").expect("write");
        let restore = || restore_engine_files(File::open(&archive)?, &name, &tools);
        let read = |file: &str| fs::read_to_string(cpu.join(file)).expect("file");

        restore().expect("restore");
        assert_eq!(read("whisper-cli.exe"), "engine");
        assert_eq!(read("other.dll"), "kept");

        // An existing binary is never replaced, and no staging folder is left behind.
        fs::write(cpu.join("whisper-cli.exe"), "present").expect("write");
        assert!(restore().is_err());
        assert_eq!(read("whisper-cli.exe"), "present");
        assert_eq!(names(&tools), [name.as_str()]);

        fs::remove_dir_all(tools.join(&name)).expect("remove");
        restore().expect("full restore");
        assert_eq!(read("other.dll"), "new");
    }

    #[test]
    fn installs_every_bundled_tool_or_fails() {
        let scratch = Scratch::new("bundled");
        let archives = scratch.0.join("archives");
        let tools = scratch.0.join("tools");
        fs::create_dir_all(&archives).expect("archives");
        assert_eq!(install_tools(&archives, &tools), Err(UpdateError::Invalid));

        let name = FIXTURE_FOLDER.trim();
        fs::copy(FIXTURE, archives.join(format!("{name}.pack.zst"))).expect("copy");
        assert_eq!(install_tools(&archives, &tools), Ok(()));
        assert_eq!(names(&tools), [name]);

        let wrong = format!("{}.pack.zst", folder("tool", '0'));
        fs::copy(FIXTURE, archives.join(wrong)).expect("copy");
        assert_eq!(install_tools(&archives, &tools), Err(UpdateError::Invalid));
    }

    #[test]
    fn accepts_only_plain_relative_paths() {
        for path in ["a.txt", "bin/a b+(1).dll"] {
            assert!(is_safe_path(path), "{path}");
        }
        for path in [
            "", "/a", "a//b", "../a", "a/../b", "a\\b", "C:/a", "a:b", "a/.",
        ] {
            assert!(!is_safe_path(path), "{path}");
        }
    }

    #[test]
    fn rejects_feeds_with_unexpected_folders_or_hosts() {
        let feed = |name: &str, url: &str| {
            serde_json::json!({ "components": { "node": {
                "folder": name, "url": url, "size": 10, "sha256": "a".repeat(64), "inputs": "x"
            } } })
        };
        let node = folder("node", 'a');
        let url = format!("{RELEASES_URL}v1.0.0/node.pack.zst");
        assert_eq!(feed_components(&feed(&node, &url)).expect("valid").len(), 1);
        for bad in [
            feed("../node", &url),
            feed("node-abc", &url),
            feed(&node, "https://example.com/node.pack.zst"),
            serde_json::json!({ "components": {} }),
            serde_json::json!({}),
        ] {
            assert_eq!(feed_components(&bad), Err(UpdateError::Invalid));
        }
    }

    #[test]
    fn only_an_installed_copy_can_update() {
        let scratch = Scratch::new("installed");
        let runtime = scratch.0.join("runtime");
        fs::create_dir_all(&runtime).expect("runtime");
        let manifest = serde_json::json!({ "components": { "node": folder("node", 'a') } });
        fs::write(runtime.join("runtime-manifest.json"), manifest.to_string()).expect("manifest");
        assert!(installation_at(&scratch.0, "kator-desktop.exe").is_none());
        fs::write(scratch.0.join("uninstall.exe"), "").expect("uninstaller");
        let found = installation_at(&scratch.0, "kator-desktop.exe").expect("installation");
        assert_eq!(found.folders, [folder("node", 'a')]);
    }

    #[test]
    fn cleanup_keeps_tools_in_use_pending_tools_and_unknown_folders() {
        let scratch = Scratch::new("cleanup");
        let installation = Installation {
            directory: scratch.0.clone(),
            executable: "kator-desktop.exe".to_owned(),
            components_dir: scratch.0.join(COMPONENTS_DIR),
            folders: vec![folder("node", 'a')],
        };
        let work_dir = scratch.0.join("updates");
        fs::create_dir_all(&work_dir).expect("work");
        for name in [
            folder("node", 'a'),
            folder("node", 'b'),
            folder("git", 'c'),
            folder("git", 'd'),
            ".partial-1-0".to_owned(),
            "projects".to_owned(),
        ] {
            fs::create_dir_all(installation.components_dir.join(name)).expect("component");
        }
        let pending = PendingUpdate {
            version: "1.1.0".to_owned(),
            folders: vec![folder("node", 'b')],
        };
        pending.save(&work_dir).expect("pending");

        clean_up_at(&installation, &work_dir, "1.0.0", &[folder("git", 'd')]);
        let kept = [
            folder("git", 'd'),
            folder("node", 'a'),
            folder("node", 'b'),
            "projects".to_owned(),
        ];
        assert_eq!(names(&installation.components_dir), kept);

        clean_up_at(&installation, &work_dir, "1.1.0", &[]);
        let kept = [folder("node", 'a'), "projects".to_owned()];
        assert_eq!(names(&installation.components_dir), kept);
        assert!(!work_dir.join(PENDING_FILE).exists());
    }
}
