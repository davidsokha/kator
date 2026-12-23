//! In-app updates (docs/split-update-design.md).
//!
//! Tauri's updater plugin finds and verifies the small update installer. This module also fetches
//! the third-party tools that the new version needs and this installation does not have yet.

use crate::ShellState;
use crate::native::server_activity;
use crate::rollback::{self, PreviousVersion};
use crate::update_files::{
    Component, Installation, PendingUpdate, UpdateError, clean_up_at, download_component,
    feed_components, installation, is_allowed_download, unpack_component,
};
use serde::Serialize;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const RELEASES_URL: &str = "https://github.com/davidsokha/kator/releases/download/";
pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(30);
const PUBLIC_KEY: &str = include_str!("../update-key.pub");
/// Left in the work folder when going back failed, for the next start to report.
const ROLLBACK_FAILED_FILE: &str = "rollback-failed";
/// Present in the work folder while the user has chosen the test channel in Settings.
const TEST_CHANNEL_FILE: &str = "test-channel";
const STATUS_EVENT: &str = "kator://update";
const WHISPER_RUNTIME_PREFIX: &str = "workers-whisper-";
const VOICE_RUNTIME_PREFIX: &str = "workers-voxpocket-";
const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Idle,
    Checking,
    Current,
    Available,
    Downloading,
    Ready,
    Installing,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// False for development builds and copies that the installer did not create.
    supported: bool,
    current_version: String,
    test_channel: bool,
    phase: Phase,
    version: Option<String>,
    total_bytes: u64,
    received_bytes: u64,
    /// The voice runtime changes, so the optional NVIDIA package must be downloaded again.
    replaces_voice_runtime: bool,
    /// The version that Kator can go back to.
    previous: Option<PreviousStatus>,
    error: Option<UpdateError>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviousStatus {
    version: String,
    /// False when this version may have saved data that the older one cannot read.
    can_read_data: bool,
    replaces_voice_runtime: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    /// Kinds of running work that must finish first.
    blocked_by: Vec<String>,
    status: UpdateStatus,
}

struct Inner {
    status: UpdateStatus,
    update: Option<Update>,
    missing: Vec<Component>,
    installer: Option<Vec<u8>>,
    task: Option<tauri::async_runtime::JoinHandle<()>>,
    /// Identifies the current task, so a cancelled one cannot change the status.
    generation: u64,
}

pub struct UpdaterState {
    work_dir: PathBuf,
    installation: Option<Installation>,
    repairing: std::sync::atomic::AtomicBool,
    inner: Mutex<Inner>,
}

impl UpdaterState {
    pub fn new(app: &AppHandle, state_dir: &Path) -> Self {
        let installation = installation();
        let work_dir = state_dir.join("updates");
        let previous = installation.as_ref().and_then(|installation| {
            let previous = previous_version(installation)?;
            Some(PreviousStatus {
                replaces_voice_runtime: voice_runtime(&previous.folders)
                    != voice_runtime(&installation.folders),
                version: previous.version,
                can_read_data: previous.can_read_data,
            })
        });
        let rollback_failed = fs::remove_file(work_dir.join(ROLLBACK_FAILED_FILE)).is_ok();
        let test_channel = uses_test_channel(&work_dir);
        Self {
            repairing: Default::default(),
            work_dir,
            inner: Mutex::new(Inner {
                status: UpdateStatus {
                    supported: installation.is_some(),
                    current_version: app.package_info().version.to_string(),
                    test_channel,
                    phase: Phase::Idle,
                    version: None,
                    total_bytes: 0,
                    received_bytes: 0,
                    replaces_voice_runtime: false,
                    previous,
                    error: rollback_failed.then_some(UpdateError::Rollback),
                },
                update: None,
                missing: Vec::new(),
                installer: None,
                task: None,
                generation: 0,
            }),
            installation,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn status(&self) -> UpdateStatus {
        self.lock().status.clone()
    }

    fn change(&self, app: &AppHandle, edit: impl FnOnce(&mut Inner)) -> UpdateStatus {
        let status = {
            let mut inner = self.lock();
            edit(&mut inner);
            inner.status.clone()
        };
        let _ = app.emit(STATUS_EVENT, &status);
        status
    }

    /// Like `change`, unless the task was cancelled in the meantime.
    fn change_from_task(&self, app: &AppHandle, task: u64, edit: impl FnOnce(&mut Inner)) {
        let status = {
            let mut inner = self.lock();
            if inner.generation != task {
                return;
            }
            edit(&mut inner);
            inner.status.clone()
        };
        let _ = app.emit(STATUS_EVENT, &status);
    }
}

fn previous_version(installation: &Installation) -> Option<PreviousVersion> {
    rollback::find_previous(&installation.directory, &installation.executable)
}

fn voice_runtime(folders: &[String]) -> Option<&String> {
    folders
        .iter()
        .find(|folder| folder.starts_with(VOICE_RUNTIME_PREFIX))
}

/// Testers receive a release before everyone else. They choose it in Settings, or set
/// `KATOR_UPDATE_CHANNEL=test`.
fn uses_test_channel(work_dir: &Path) -> bool {
    work_dir.join(TEST_CHANNEL_FILE).is_file()
        || std::env::var("KATOR_UPDATE_CHANNEL").is_ok_and(|value| value == "test")
}

/// Saves the channel choice for later starts.
fn save_test_channel(work_dir: &Path, enabled: bool) -> Result<(), UpdateError> {
    let path = work_dir.join(TEST_CHANNEL_FILE);
    if enabled {
        fs::create_dir_all(work_dir)?;
        fs::write(path, b"")?;
    } else if path.exists() {
        fs::remove_file(path)?;
    }
    Ok(())
}

/// Debug builds can point at a local feed with its own key. Release builds have no override.
fn debug_override(name: &str) -> Option<String> {
    if cfg!(debug_assertions) {
        std::env::var(name).ok().filter(|value| !value.is_empty())
    } else {
        None
    }
}

// Only restore the exact component pinned by this installation. Never accept
// a URL, folder or version from the renderer.
fn repair_component(feed: &serde_json::Value, expected: &str) -> Result<Component, UpdateError> {
    feed_components(feed)?
        .into_iter()
        .find(|c| {
            c.folder == expected
                && (c.folder.starts_with(VOICE_RUNTIME_PREFIX)
                    || c.folder.starts_with(WHISPER_RUNTIME_PREFIX))
        })
        .ok_or(UpdateError::NotOffered)
}

#[tauri::command]
pub async fn repair_voice_engine(app: AppHandle) -> Result<(), UpdateError> {
    repair_engine(app, VOICE_RUNTIME_PREFIX).await
}

#[tauri::command]
pub async fn repair_whisper_engine(app: AppHandle) -> Result<(), UpdateError> {
    repair_engine(app, WHISPER_RUNTIME_PREFIX).await
}

async fn repair_engine(app: AppHandle, prefix: &str) -> Result<(), UpdateError> {
    use std::sync::atomic::Ordering;
    let state = app.state::<UpdaterState>();
    let install = state
        .installation
        .as_ref()
        .ok_or(UpdateError::Unavailable)?;
    let folder = install
        .folders
        .iter()
        .find(|name| name.starts_with(prefix))
        .ok_or(UpdateError::Unavailable)?;
    if state.repairing.swap(true, Ordering::AcqRel) {
        return Err(UpdateError::Unavailable);
    }
    let channel = state.lock().status.test_channel;
    let result = restore_engine(install, folder, &state.work_dir, channel).await;
    state.repairing.store(false, Ordering::Release);
    result
}

async fn restore_engine(
    install: &Installation,
    folder: &str,
    work: &Path,
    channel: bool,
) -> Result<(), UpdateError> {
    let mut response = reqwest::Client::builder()
        .user_agent("kator-updater")
        .https_only(true)
        .timeout(NETWORK_TIMEOUT)
        .build()?
        .get(feed_url(channel))
        .send()
        .await?
        .error_for_status()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if bytes.len() + chunk.len() > 1024 * 1024 {
            return Err(UpdateError::Invalid);
        }
        bytes.extend_from_slice(&chunk);
    }
    let feed = serde_json::from_slice(&bytes).map_err(|_| UpdateError::Invalid)?;
    let component = repair_component(&feed, folder)?;
    fs::create_dir_all(work)?;
    let archive = work.join(format!("repair-{folder}.part"));
    download_component(&component, &archive, |_| {}).await?;
    let directory = install.components_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = crate::update_files::restore_engine_files(
            File::open(&archive)?,
            &component.folder,
            &directory,
        );
        let _ = fs::remove_file(archive);
        result
    })
    .await
    .map_err(|_| UpdateError::Disk)?
}

fn feed_url(test_channel: bool) -> String {
    debug_override("KATOR_UPDATE_FEED_URL").unwrap_or_else(|| {
        let channel = if test_channel {
            "updater-test"
        } else {
            "updater"
        };
        format!("{RELEASES_URL}{channel}/latest.json")
    })
}

async fn find_update(app: &AppHandle, test_channel: bool) -> Result<Option<Update>, UpdateError> {
    let endpoint: Url = feed_url(test_channel)
        .parse()
        .map_err(|_| UpdateError::Invalid)?;
    let key = debug_override("KATOR_UPDATE_PUBLIC_KEY").unwrap_or_else(|| PUBLIC_KEY.to_owned());
    let handle = app.clone();
    let update = app
        .updater_builder()
        .endpoints(vec![endpoint])?
        .pubkey(key.trim())
        .configure_client(|client| {
            client
                .read_timeout(NETWORK_TIMEOUT)
                .connect_timeout(NETWORK_TIMEOUT)
        })
        .on_before_exit(move || {
            crate::stop_supervisor(&handle);
            handle.cleanup_before_exit();
        })
        .build()?
        .check()
        .await?;
    if let Some(update) = &update
        && !is_allowed_download(update.download_url.as_str())
    {
        return Err(UpdateError::Invalid);
    }
    Ok(update)
}

fn begin_task(inner: &mut Inner, phase: Phase) -> u64 {
    if let Some(task) = inner.task.take() {
        task.abort();
    }
    inner.generation += 1;
    inner.status.phase = phase;
    inner.status.error = None;
    inner.generation
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn update_status(app: AppHandle) -> UpdateStatus {
    app.state::<UpdaterState>().status()
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<UpdateStatus, ()> {
    let state = app.state::<UpdaterState>();
    let Some(installation) = &state.installation else {
        return Ok(state.status());
    };
    let mut task = None;
    let status = state.change(&app, |inner| {
        if matches!(
            inner.status.phase,
            Phase::Idle | Phase::Current | Phase::Available
        ) {
            task = Some(begin_task(inner, Phase::Checking));
        }
    });
    let Some(task) = task else {
        return Ok(status);
    };
    let found = match find_update(&app, status.test_channel).await {
        Ok(Some(update)) => feed_components(&update.raw_json).map(|all| Some((update, all))),
        Ok(None) => Ok(None),
        Err(error) => Err(error),
    };
    state.change_from_task(&app, task, |inner| {
        inner.update = None;
        inner.installer = None;
        inner.missing.clear();
        let status = &mut inner.status;
        status.version = None;
        status.total_bytes = 0;
        status.received_bytes = 0;
        status.replaces_voice_runtime = false;
        match found {
            Ok(Some((update, components))) => {
                inner.missing = components
                    .into_iter()
                    .filter(|entry| !installation.components_dir.join(&entry.folder).is_dir())
                    .collect();
                let installer = update.raw_json.get("installerSize");
                status.total_bytes = installer
                    .and_then(serde_json::Value::as_u64)
                    .unwrap_or_default()
                    + inner.missing.iter().map(|entry| entry.size).sum::<u64>();
                status.replaces_voice_runtime = inner
                    .missing
                    .iter()
                    .any(|entry| entry.folder.starts_with(VOICE_RUNTIME_PREFIX));
                status.version = Some(update.version.clone());
                status.phase = Phase::Available;
                inner.update = Some(update);
            }
            Ok(None) => status.phase = Phase::Current,
            Err(error) => {
                status.phase = Phase::Idle;
                status.error = Some(error);
            }
        }
    });
    Ok(state.status())
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn update_download(app: AppHandle) -> UpdateStatus {
    let state = app.state::<UpdaterState>();
    state.change(&app, |inner| {
        let (Phase::Available, Some(update), Some(installation)) = (
            inner.status.phase,
            inner.update.clone(),
            state.installation.clone(),
        ) else {
            return;
        };
        let task = begin_task(inner, Phase::Downloading);
        inner.status.received_bytes = 0;
        let missing = inner.missing.clone();
        let handle = app.clone();
        inner.task = Some(tauri::async_runtime::spawn(async move {
            let result = download_all(&handle, task, &update, &missing, &installation).await;
            let state = handle.state::<UpdaterState>();
            state.change_from_task(&handle, task, |inner| match result {
                Ok(installer) => {
                    inner.status.received_bytes = inner.status.total_bytes;
                    inner.status.phase = Phase::Ready;
                    inner.installer = Some(installer);
                }
                Err(error) => {
                    inner.status.phase = Phase::Available;
                    inner.status.error = Some(error);
                }
            });
        }));
    })
}

/// Switches between the test channel and the channel for everyone. Allowed only while nothing is
/// downloading or waiting to install; a found update is forgotten, because it came from the other
/// channel.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn update_set_channel(app: AppHandle, test: bool) -> UpdateStatus {
    let state = app.state::<UpdaterState>();
    state.change(&app, |inner| {
        if inner.status.test_channel == test
            || !matches!(
                inner.status.phase,
                Phase::Idle | Phase::Current | Phase::Available | Phase::Checking
            )
        {
            return;
        }
        begin_task(inner, Phase::Idle);
        inner.update = None;
        inner.installer = None;
        inner.missing.clear();
        inner.status.version = None;
        inner.status.total_bytes = 0;
        inner.status.received_bytes = 0;
        inner.status.replaces_voice_runtime = false;
        match save_test_channel(&state.work_dir, test) {
            Ok(()) => inner.status.test_channel = test,
            Err(error) => inner.status.error = Some(error),
        }
    })
}

/// Stops a download. Finished tools and partial files stay, so a retry continues from there.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn update_cancel(app: AppHandle) -> UpdateStatus {
    app.state::<UpdaterState>().change(&app, |inner| {
        if inner.status.phase == Phase::Downloading {
            begin_task(inner, Phase::Available);
            inner.status.received_bytes = 0;
        }
    })
}

/// The reason not to restart now: work in the local server that a restart would interrupt.
async fn running_work(app: &AppHandle) -> Option<InstallResult> {
    let connection = app.state::<ShellState>().connection.clone();
    let activity = tauri::async_runtime::spawn_blocking(move || server_activity(&connection)).await;
    // Without an answer Kator cannot tell whether work would be lost, so it does not restart.
    let (blocked_by, error) = match activity {
        Ok(Ok(active)) if active.is_empty() => return None,
        Ok(Ok(active)) => (active, None),
        _ => (Vec::new(), Some(UpdateError::Unavailable)),
    };
    let status = app
        .state::<UpdaterState>()
        .change(app, |inner| inner.status.error = error);
    Some(InstallResult { blocked_by, status })
}

/// Goes back to the version that the last update replaced, and restarts. On success the process
/// exits and this never returns.
#[tauri::command]
pub async fn update_rollback(app: AppHandle) -> Result<InstallResult, ()> {
    let state = app.state::<UpdaterState>();
    let unchanged = |status| {
        Ok(InstallResult {
            blocked_by: Vec::new(),
            status,
        })
    };
    let Some(installation) = state.installation.clone() else {
        return unchanged(state.status());
    };
    if let Some(blocked) = running_work(&app).await {
        return Ok(blocked);
    }
    let previous = previous_version(&installation).filter(|previous| previous.can_read_data);
    let mut started = false;
    let status = state.change(&app, |inner| {
        if previous.is_none() {
            inner.status.error = Some(UpdateError::Rollback);
        } else if !matches!(
            inner.status.phase,
            Phase::Checking | Phase::Downloading | Phase::Installing
        ) {
            begin_task(inner, Phase::Installing);
            started = true;
        }
    });
    let (Some(previous), true) = (previous, started) else {
        return unchanged(status);
    };
    let handle = app.clone();
    let work_dir = state.work_dir.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        crate::stop_supervisor(&handle);
        go_back(&handle, &installation, &previous, &work_dir);
    })
    .await;
    // The server has stopped, so Kator restarts even when the files could not be swapped.
    app.restart()
}

fn go_back(
    app: &AppHandle,
    installation: &Installation,
    previous: &PreviousVersion,
    work_dir: &Path,
) {
    if rollback::swap(&installation.directory, &installation.executable).is_ok() {
        rollback::register_version(&app.package_info().name, &previous.version);
    } else {
        let _ = fs::create_dir_all(work_dir);
        let _ = fs::write(work_dir.join(ROLLBACK_FAILED_FILE), "");
    }
}

/// Offers the previous version when this one cannot start its server. Returns if there is none or
/// the user declines.
pub fn offer_rollback_after_failed_start(app: &AppHandle, state_dir: &Path) {
    let Some(installation) = installation() else {
        return;
    };
    let info = app.package_info();
    let current = info.version.to_string();
    let Some(previous) = previous_version(&installation).filter(|found| found.can_read_data) else {
        rollback::tell_failed_start(&info.name, &current);
        return;
    };
    if rollback::ask_after_failed_start(&info.name, &current, &previous.version) {
        go_back(app, &installation, &previous, &state_dir.join("updates"));
        app.restart();
    }
}

/// Replaces this version and restarts. On success the process exits and this never returns.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<InstallResult, ()> {
    let state = app.state::<UpdaterState>();
    let result = |blocked_by, status| Ok(InstallResult { blocked_by, status });
    if state.status().phase != Phase::Ready {
        return result(Vec::new(), state.status());
    }
    if let Some(blocked) = running_work(&app).await {
        return Ok(blocked);
    }
    let mut package = None;
    state.change(&app, |inner| {
        if inner.status.phase == Phase::Ready {
            inner.status.phase = Phase::Installing;
            inner.status.error = None;
            package = inner.update.clone().zip(inner.installer.clone());
        }
    });
    let failure = package.and_then(|(update, installer)| update.install(installer).err());
    let status = state.change(&app, |inner| {
        if let Some(error) = failure {
            inner.status.phase = Phase::Ready;
            inner.status.error = Some(error.into());
        }
    });
    result(Vec::new(), status)
}

async fn download_all(
    app: &AppHandle,
    task: u64,
    update: &Update,
    missing: &[Component],
    installation: &Installation,
) -> Result<Vec<u8>, UpdateError> {
    let state = app.state::<UpdaterState>();
    fs::create_dir_all(&state.work_dir)?;
    let mut reported = Instant::now();
    let mut report = |bytes: u64| {
        if reported.elapsed() >= PROGRESS_INTERVAL {
            reported = Instant::now();
            state.change_from_task(app, task, |inner| {
                inner.status.received_bytes = bytes.min(inner.status.total_bytes);
            });
        }
    };
    let mut received = 0_u64;
    for component in missing {
        let folder = component.folder.clone();
        let archive = state.work_dir.join(format!("{folder}.pack.zst"));
        download_component(component, &archive, |bytes| report(received + bytes)).await?;
        let components_dir = installation.components_dir.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let result = File::open(&archive)
                .map_err(UpdateError::from)
                .and_then(|file| unpack_component(file, &folder, &components_dir));
            // A damaged archive must not be reused, and an unpacked one is no longer needed.
            let _ = fs::remove_file(&archive);
            result
        })
        .await
        .map_err(|_| UpdateError::Disk)??;
        received += component.size;
    }
    // Keeps the new tools if Kator closes before the update is installed.
    let pending = PendingUpdate {
        version: update.version.clone(),
        folders: missing.iter().map(|entry| entry.folder.clone()).collect(),
    };
    pending.save(&state.work_dir)?;
    let mut installer_bytes = 0_u64;
    let installer = update
        .download(
            |chunk, _| {
                installer_bytes += chunk as u64;
                report(received + installer_bytes);
            },
            || {},
        )
        .await?;
    Ok(installer)
}

/// Removes tools that neither this version, the previous one nor a downloaded update uses. Runs after this version's
/// server has started.
pub fn clean_up(app: &AppHandle) {
    let state = app.state::<UpdaterState>();
    if let Some(installation) = &state.installation {
        let version = app.package_info().version.to_string();
        rollback::remove_discarded(&installation.directory);
        let previous = previous_version(installation)
            .map(|previous| previous.folders)
            .unwrap_or_default();
        clean_up_at(installation, &state.work_dir, &version, &previous);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repair_requires_the_installed_voice_digest() {
        let folder = format!("{VOICE_RUNTIME_PREFIX}{}", "a".repeat(64));
        let feed = serde_json::json!({"components":{"workers/voxpocket":{
            "folder":folder,"url":format!("{RELEASES_URL}v1/tool.pack.zst"),
            "size":123,"sha256":"b".repeat(64)
        }}});
        assert_eq!(repair_component(&feed, &folder).unwrap().folder, folder);
        assert!(repair_component(&feed, &folder.replace('a', "c")).is_err());
        assert!(repair_component(&serde_json::json!({}), &folder).is_err());
        let whisper = folder.replace(VOICE_RUNTIME_PREFIX, WHISPER_RUNTIME_PREFIX);
        assert!(repair_component(&feed, &whisper).is_err());
        let mut speech = feed.clone();
        speech["components"]["workers/voxpocket"]["folder"] = serde_json::json!(whisper);
        assert_eq!(repair_component(&speech, &whisper).unwrap().folder, whisper);
    }

    #[test]
    fn remembers_the_test_channel_choice() {
        if std::env::var_os("KATOR_UPDATE_CHANNEL").is_some() {
            return;
        }
        let work_dir =
            std::env::temp_dir().join(format!("kator-update-channel-{}", std::process::id()));
        let _ = fs::remove_dir_all(&work_dir);
        assert!(!uses_test_channel(&work_dir));
        // Turning it off when it was never on is not an error.
        save_test_channel(&work_dir, false).unwrap();
        save_test_channel(&work_dir, true).unwrap();
        assert!(uses_test_channel(&work_dir));
        assert!(feed_url(true).ends_with("/updater-test/latest.json"));
        save_test_channel(&work_dir, false).unwrap();
        assert!(!uses_test_channel(&work_dir));
        assert!(feed_url(false).ends_with("/updater/latest.json"));
        fs::remove_dir_all(&work_dir).unwrap();
    }
}
