use serde::{Deserialize, Serialize};
use std::env;
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const READY_TIMEOUT: Duration = Duration::from_secs(20);
const GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);
const STDERR_TAIL_LIMIT: usize = 8 * 1024;
const CRASH_MAX_BYTES: u64 = 64 * 1024;
const DESKTOP_READY_PREFIX: &str = "KATOR_DESKTOP_READY ";
const PREFERRED_SIDECAR_PORT: u16 = 41723;

/// Formats Unix epoch seconds as a UTC day (`YYYY-MM-DD`) without extra crate dependencies
/// (Howard Hinnant's civil-from-days algorithm).
fn format_utc_day_from_secs(secs: u64) -> String {
    let z = (secs / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}")
}

fn is_allowed_crash_code(code: &str) -> bool {
    matches!(
        code,
        "server_exit_nonzero" | "server_timeout" | "shell_panic" | "unknown"
    )
}

/// The server keeps the choice in `config.json` (`DiagnosticsStore`); no file means on.
fn diagnostics_disabled(diagnostics_dir: &Path) -> bool {
    std::fs::read(diagnostics_dir.join("config.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice::<serde_json::Value>(&raw).ok())
        .is_some_and(|config| config["enabled"] == serde_json::Value::Bool(false))
}

/// Appends one closed-allowlist crash record (`{"utcDay":"YYYY-MM-DD","code":"..."}`) to
/// `<state_dir>/diagnostics/crashes.ndjson`. Never records messages, stderr, stack traces, or
/// paths, and never panics or exceeds the bounded file cap. Records nothing while the user has
/// local diagnostics turned off.
pub(crate) fn record_crash_code(state_dir: &Path, code: &str) -> bool {
    if !is_allowed_crash_code(code) {
        return false;
    }
    let diagnostics_dir = state_dir.join("diagnostics");
    if std::fs::create_dir_all(&diagnostics_dir).is_err() {
        return false;
    }
    if diagnostics_disabled(&diagnostics_dir) {
        return false;
    }
    let file_path = diagnostics_dir.join("crashes.ndjson");
    if std::fs::metadata(&file_path)
        .map(|meta| meta.len())
        .unwrap_or(0)
        >= CRASH_MAX_BYTES
    {
        return false;
    }
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let utc_day = format_utc_day_from_secs(secs);
    let line = format!(r#"{{"utcDay":"{utc_day}","code":"{code}"}}"#);
    let Ok(mut file) = OpenOptions::new().create(true).append(true).open(file_path) else {
        return false;
    };
    writeln!(file, "{line}").is_ok()
}

/// Prefers a stable loopback port so WebView2 keeps the same origin (and therefore `localStorage`
/// preferences like track heights, timeline zoom, and theme) across launches, falling back to an
/// OS-assigned ephemeral port if the preferred port is already in use.
fn choose_sidecar_port() -> u16 {
    if std::net::TcpListener::bind(("127.0.0.1", PREFERRED_SIDECAR_PORT)).is_ok() {
        PREFERRED_SIDECAR_PORT
    } else {
        0
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub server_url: String,
    pub project_id: String,
    pub token: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopReady {
    server_url: String,
    project_id: String,
    token: String,
    native_grant_secret: String,
}

/// Owns the single Node.js sidecar and its Windows Job Object. Stopping asks the server over
/// stdin to run its orderly shutdown callback first, then force-kills on a bounded timeout.
/// Dropping the job handle also terminates any remaining process tree if the shell crashes.
pub struct SidecarSupervisor {
    child: Child,
    stdin: Option<ChildStdin>,
    job: Option<JobHandle>,
    connection: ConnectionInfo,
    native_grant_secret: String,
    stopped: bool,
}

impl SidecarSupervisor {
    pub fn start(state_dir: &Path) -> Result<Self, String> {
        let runtime_root = resolve_runtime_root()?;
        Self::start_from_runtime_root(&runtime_root, state_dir)
    }

    #[allow(clippy::too_many_lines)]
    fn start_from_runtime_root(runtime_root: &Path, state_dir: &Path) -> Result<Self, String> {
        let runtime_root = dunce::canonicalize(runtime_root)
            .map_err(|error| format!("Kator runtime root is unavailable: {error}"))?;
        let manifest = runtime_root.join("runtime-manifest.json");
        if !manifest.is_file() {
            return Err(format!(
                "Kator runtime manifest is missing: {}",
                manifest.display()
            ));
        }
        let node_name = if cfg!(windows) { "node.exe" } else { "node" };
        let node = node_directory(&runtime_root, &manifest)?.join(node_name);
        let server_entry = runtime_root
            .join("apps")
            .join("server")
            .join("dist")
            .join("kator.js");
        if !node.is_file() {
            return Err(format!("Bundled Node.js is missing: {}", node.display()));
        }
        if !server_entry.is_file() {
            return Err(format!(
                "Packaged Kator server is missing: {}",
                server_entry.display()
            ));
        }

        let mut command = Command::new(&node);
        let port_arg = choose_sidecar_port().to_string();
        command
            .arg(&server_entry)
            .arg("--port")
            .arg(&port_arg)
            .arg("--editor")
            .arg("--no-connection-bootstrap")
            .arg("--desktop-control")
            .env("KATOR_RUNTIME_ROOT", &runtime_root)
            .env("KATOR_PACKAGED_RUNTIME", "1")
            .env("KATOR_STATE_DIR", state_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(debug_assertions)]
        if let Ok(raw) = std::env::var("KATOR_DEV_FRONTEND_URL")
            && let Some(dev_url) = crate::parse_loopback_dev_url(&raw)
            && let Some(dev_port) = dev_url.port()
        {
            command.arg("--web-port").arg(dev_port.to_string());
        }
        let (mut child, job) = spawn_in_job(&mut command)?;
        let stdin = child.stdin.take();

        let stderr_tail = Arc::new(Mutex::new(String::new()));
        let stderr = child.stderr.take();
        let stderr_writer = Arc::clone(&stderr_tail);
        if let Some(stderr) = stderr {
            thread::spawn(move || {
                let mut reader = BufReader::new(stderr);
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            if let Ok(mut guard) = stderr_writer.lock()
                                && guard.len() < STDERR_TAIL_LIMIT
                            {
                                guard.push_str(&line);
                            }
                        }
                    }
                }
            });
        }

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Could not read the sidecar output stream".to_string())?;
        let (line_sender, line_receiver) = mpsc::channel::<String>();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if line_sender.send(line).is_err() {
                    break;
                }
            }
        });

        loop {
            match line_receiver.recv_timeout(READY_TIMEOUT) {
                Ok(line) => {
                    let Some(payload) = line.strip_prefix(DESKTOP_READY_PREFIX) else {
                        continue;
                    };
                    let ready: DesktopReady = match serde_json::from_str(payload) {
                        Ok(ready) => ready,
                        Err(error) => {
                            stop_child(&mut child);
                            return Err(format!("Invalid sidecar ready message: {error}"));
                        }
                    };
                    let loopback_url = ready
                        .server_url
                        .strip_prefix("http://127.0.0.1:")
                        .and_then(|port| port.parse::<u16>().ok())
                        .is_some_and(|port| port > 0);
                    if !loopback_url
                        || ready.token.trim().is_empty()
                        || ready.native_grant_secret.trim().is_empty()
                    {
                        stop_child(&mut child);
                        return Err(
                            "The sidecar ready message is not an authenticated loopback endpoint"
                                .to_string(),
                        );
                    }
                    return Ok(Self {
                        child,
                        stdin,
                        job: Some(job),
                        connection: ConnectionInfo {
                            server_url: ready.server_url,
                            project_id: ready.project_id,
                            token: ready.token,
                        },
                        native_grant_secret: ready.native_grant_secret,
                        stopped: false,
                    });
                }
                Err(error) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    let tail = stderr_tail
                        .lock()
                        .map(|value| value.trim().to_string())
                        .unwrap_or_default();
                    let reason = match error {
                        mpsc::RecvTimeoutError::Timeout => {
                            record_crash_code(state_dir, "server_timeout");
                            "Kator sidecar did not become ready within 20 seconds"
                        }
                        mpsc::RecvTimeoutError::Disconnected => {
                            record_crash_code(state_dir, "server_exit_nonzero");
                            "Kator sidecar exited before becoming ready"
                        }
                    };
                    return Err(if tail.is_empty() {
                        reason.to_string()
                    } else {
                        format!("{reason}: {tail}")
                    });
                }
            }
        }
    }

    pub fn connection(&self) -> &ConnectionInfo {
        &self.connection
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    pub fn native_grant_secret(&self) -> &str {
        &self.native_grant_secret
    }

    pub fn server_url(&self) -> &str {
        &self.connection.server_url
    }

    pub fn initialization_script(&self) -> Result<String, String> {
        initialization_script_for(&self.connection)
    }

    pub fn stop(&mut self) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        let mut exited_cleanly = false;
        if let Some(mut stdin) = self.stdin.take() {
            let _ = stdin.write_all(b"shutdown\n");
            let _ = stdin.flush();
            drop(stdin);
            let deadline = Instant::now() + GRACEFUL_SHUTDOWN_TIMEOUT;
            while Instant::now() < deadline {
                match self.child.try_wait() {
                    Ok(Some(_)) => {
                        exited_cleanly = true;
                        break;
                    }
                    Ok(None) => thread::sleep(Duration::from_millis(25)),
                    Err(_) => break,
                }
            }
        } else if matches!(self.child.try_wait(), Ok(Some(_))) {
            exited_cleanly = true;
        }
        if !exited_cleanly {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
        // Closing the job handle terminates any remaining descendant processes.
        self.job.take();
    }
}

impl Drop for SidecarSupervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn stop_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn initialization_script_for(connection: &ConnectionInfo) -> Result<String, String> {
    let json = serde_json::to_string(connection)
        .map_err(|error| format!("Could not serialize the connection: {error}"))?;
    let safe_json = json
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026");
    Ok(format!(
        "Object.defineProperty(window, '__KATOR_BOOTSTRAP__', {{ value: {safe_json}, writable: false, configurable: false }});"
    ))
}

fn spawn_in_job(command: &mut Command) -> Result<(Child, JobHandle), String> {
    let job = JobHandle::create()?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_SUSPENDED: u32 = 0x0000_0004;
        command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return Err(format!(
                "Could not start the bundled Node.js sidecar: {error}"
            ));
        }
    };
    if let Err(error) = job.assign(&child).and_then(|()| resume_process(child.id())) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    Ok((child, job))
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn resume_process(pid: u32) -> Result<(), String> {
    use std::mem::size_of;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
    };
    use windows_sys::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};
    // SAFETY: snapshot/thread handles are checked and closed on every path; THREADENTRY32 is
    // initialized with its required size before enumeration.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
            return Err(format!(
                "Could not enumerate the suspended sidecar threads: {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut entry: THREADENTRY32 = std::mem::zeroed();
        entry.dwSize = u32::try_from(size_of::<THREADENTRY32>())
            .map_err(|_| "Thread entry is too large".to_string())?;
        let mut found = Thread32First(snapshot, &raw mut entry) != 0;
        let mut resumed = 0_u32;
        while found {
            if entry.th32OwnerProcessID == pid {
                let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                if thread.is_null() {
                    let error = std::io::Error::last_os_error();
                    CloseHandle(snapshot);
                    return Err(format!(
                        "Could not open the suspended sidecar thread: {error}"
                    ));
                }
                let previous = ResumeThread(thread);
                CloseHandle(thread);
                if previous == u32::MAX {
                    let error = std::io::Error::last_os_error();
                    CloseHandle(snapshot);
                    return Err(format!("Could not resume the sidecar process: {error}"));
                }
                resumed += 1;
            }
            entry.dwSize = u32::try_from(size_of::<THREADENTRY32>())
                .map_err(|_| "Thread entry is too large".to_string())?;
            found = Thread32Next(snapshot, &raw mut entry) != 0;
        }
        CloseHandle(snapshot);
        if resumed == 0 {
            return Err("No suspended sidecar thread was found to resume".to_string());
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn resume_process(_pid: u32) -> Result<(), String> {
    Ok(())
}

fn resolve_runtime_root() -> Result<PathBuf, String> {
    if let Some(configured) = env::var_os("KATOR_RUNTIME_ROOT")
        && !configured.is_empty()
    {
        return validate_runtime_root(PathBuf::from(configured));
    }
    let executable = env::current_exe()
        .map_err(|error| format!("Could not locate the desktop executable: {error}"))?;
    let exe_dir = executable
        .parent()
        .ok_or_else(|| "The desktop executable has no parent directory".to_string())?;
    let mut candidates = vec![
        exe_dir.join("resources").join("runtime"),
        exe_dir.join("runtime"),
    ];
    if cfg!(debug_assertions) {
        candidates.push(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("..")
                .join("..")
                .join("build")
                .join("runtime"),
        );
    }
    let mut attempted = Vec::new();
    for candidate in candidates {
        attempted.push(candidate.display().to_string());
        if candidate.join("runtime-manifest.json").is_file() {
            return validate_runtime_root(candidate);
        }
    }
    Err(format!(
        "No Kator runtime was found. Set KATOR_RUNTIME_ROOT or package build/runtime. Checked: {}",
        attempted.join(", ")
    ))
}

/// The folder holding Node.js. The installer keeps it beside the runtime in
/// `kator-components/<name>-<digest>/` and names the folder in the manifest; a runtime without
/// that map has its own `node` folder. The server resolves the other tools the same way.
fn node_directory(runtime_root: &Path, manifest: &Path) -> Result<PathBuf, String> {
    let text = std::fs::read_to_string(manifest)
        .map_err(|error| format!("Kator runtime manifest is unreadable: {error}"))?;
    let manifest: serde_json::Value = serde_json::from_str(&text)
        .map_err(|error| format!("Kator runtime manifest is invalid: {error}"))?;
    let Some(folder) = manifest.pointer("/components/node") else {
        return Ok(runtime_root.join("node"));
    };
    let digest = folder.as_str().and_then(|name| name.strip_prefix("node-"));
    let valid = digest.is_some_and(|digest| {
        digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
    });
    match (folder.as_str(), runtime_root.parent()) {
        (Some(name), Some(parent)) if valid => Ok(parent.join("kator-components").join(name)),
        _ => Err("Kator runtime manifest has an invalid Node.js folder".to_string()),
    }
}

fn validate_runtime_root(root: PathBuf) -> Result<PathBuf, String> {
    let canonical = dunce::canonicalize(root)
        .map_err(|error| format!("Kator runtime root is unavailable: {error}"))?;
    if !canonical.join("runtime-manifest.json").is_file() {
        return Err(format!(
            "Kator runtime-manifest.json is missing in {}",
            canonical.display()
        ));
    }
    Ok(canonical)
}

struct JobHandle {
    #[cfg(windows)]
    raw: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
#[allow(unsafe_code)]
unsafe impl Send for JobHandle {}

impl JobHandle {
    #[allow(unsafe_code)]
    fn create() -> Result<Self, String> {
        #[cfg(windows)]
        {
            use std::mem::size_of;
            use windows_sys::Win32::Foundation::CloseHandle;
            use windows_sys::Win32::System::JobObjects::{
                CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                SetInformationJobObject,
            };
            // SAFETY: null security attributes/name request a private unnamed job object. The
            // extended limits structure is zero-initialized before setting the kill-on-close flag.
            unsafe {
                let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if raw.is_null() {
                    return Err(format!(
                        "Could not create the Windows Job Object: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                let mut information: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                information.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let information_size =
                    u32::try_from(size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
                        .map_err(|_| "Job Object limit structure is too large".to_string())?;
                let configured = SetInformationJobObject(
                    raw,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&information).cast(),
                    information_size,
                );
                if configured == 0 {
                    let error = std::io::Error::last_os_error();
                    CloseHandle(raw);
                    return Err(format!(
                        "Could not configure the Windows Job Object: {error}"
                    ));
                }
                Ok(Self { raw })
            }
        }
        #[cfg(not(windows))]
        {
            Ok(Self {})
        }
    }

    #[allow(unsafe_code)]
    fn assign(&self, child: &Child) -> Result<(), String> {
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Foundation::HANDLE;
            use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
            let process = child.as_raw_handle() as HANDLE;
            // SAFETY: both handles are live for the duration of the call; the process handle is
            // borrowed from the child created above and the job is owned by this wrapper.
            let assigned = unsafe { AssignProcessToJobObject(self.raw, process) };
            if assigned == 0 {
                return Err(format!(
                    "Could not assign the sidecar to its Windows Job Object: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = child;
            Ok(())
        }
    }
}

impl Drop for JobHandle {
    #[allow(unsafe_code)]
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::CloseHandle;
            // SAFETY: this wrapper owns the job handle and drops it exactly once.
            unsafe {
                CloseHandle(self.raw);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn scratch_dir(label: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or_default();
        let directory = env::temp_dir().join(format!(
            "kator-desktop-{label}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("create scratch directory");
        directory
    }

    #[allow(unsafe_code)]
    fn process_is_alive(pid: u32) -> bool {
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::CloseHandle;
            use windows_sys::Win32::System::Threading::{
                GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            };
            // SAFETY: opens the process for a bounded exit-code query and closes the handle.
            unsafe {
                let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if handle.is_null() {
                    return false;
                }
                let mut code = 0_u32;
                let ok = GetExitCodeProcess(handle, &raw mut code);
                CloseHandle(handle);
                ok != 0 && code == 259
            }
        }
        #[cfg(not(windows))]
        {
            let _ = pid;
            false
        }
    }

    #[test]
    fn initialization_script_embeds_the_connection_without_html_terminators() {
        let connection = ConnectionInfo {
            server_url: "http://127.0.0.1:4173".to_string(),
            project_id: "proj-1".to_string(),
            token: "token<&>".to_string(),
        };
        let script = initialization_script_for(&connection).expect("serialize script");
        assert!(script.contains("__KATOR_BOOTSTRAP__"));
        assert!(script.contains("http://127.0.0.1:4173"));
        assert!(!script.contains('<'));
        assert!(!script.contains('>'));
        assert!(!script.contains("token<&>"));
    }

    #[test]
    fn runtime_root_validation_requires_a_runtime_manifest() {
        let directory = scratch_dir("missing-manifest");
        let error = validate_runtime_root(directory.clone()).expect_err("missing manifest");
        assert!(error.contains("runtime-manifest.json"));
        fs::write(directory.join("runtime-manifest.json"), "{}\n").expect("write manifest");
        let root = validate_runtime_root(directory.clone()).expect("valid manifest");
        assert_eq!(
            root,
            dunce::canonicalize(&directory).expect("canonical directory")
        );
        fs::remove_dir_all(directory).expect("cleanup scratch directory");
    }

    #[test]
    fn sidecar_start_fails_closed_without_a_bundled_node_or_server() {
        let directory = scratch_dir("missing-server");
        let state_dir = directory.join("state");
        fs::create_dir_all(&state_dir).expect("state directory");
        fs::write(directory.join("runtime-manifest.json"), "{}\n").expect("write manifest");
        let error = SidecarSupervisor::start_from_runtime_root(&directory, &state_dir)
            .err()
            .expect("missing node must fail");
        assert!(error.contains("Bundled Node.js is missing"));
        fs::remove_dir_all(directory).expect("cleanup scratch directory");
    }

    #[test]
    fn node_comes_from_the_component_folder_named_in_the_manifest() {
        let directory = scratch_dir("components");
        let runtime = directory.join("runtime");
        fs::create_dir_all(&runtime).expect("runtime directory");
        let manifest = runtime.join("runtime-manifest.json");

        fs::write(&manifest, "{}\n").expect("write manifest");
        assert_eq!(
            node_directory(&runtime, &manifest),
            Ok(runtime.join("node"))
        );

        let name = format!("node-{}", "a1".repeat(32));
        fs::write(
            &manifest,
            format!(r#"{{"components":{{"node":"{name}"}}}}"#),
        )
        .expect("write manifest");
        assert_eq!(
            node_directory(&runtime, &manifest),
            Ok(directory.join("kator-components").join(name))
        );

        for unsafe_name in [r#""../../evil""#, r#""node-..""#, "7"] {
            fs::write(
                &manifest,
                format!(r#"{{"components":{{"node":{unsafe_name}}}}}"#),
            )
            .expect("write manifest");
            assert!(node_directory(&runtime, &manifest).is_err());
        }
        fs::remove_dir_all(directory).expect("cleanup scratch directory");
    }

    #[test]
    fn record_crash_code_writes_closed_allowlist_and_respects_size_cap() {
        assert_eq!(format_utc_day_from_secs(0), "1970-01-01");
        assert_eq!(format_utc_day_from_secs(1_798_502_400), "2026-12-29");

        let directory = scratch_dir("crash-codes");
        assert!(!record_crash_code(&directory, "arbitrary_error"));
        assert!(
            !directory
                .join("diagnostics")
                .join("crashes.ndjson")
                .exists()
        );

        for code in [
            "server_exit_nonzero",
            "server_timeout",
            "shell_panic",
            "unknown",
        ] {
            assert!(record_crash_code(&directory, code));
        }

        let file_path = directory.join("diagnostics").join("crashes.ndjson");
        let content = fs::read_to_string(&file_path).expect("read crash file");
        let lines: Vec<&str> = content.lines().collect();
        assert_eq!(lines.len(), 4);
        for (line, expected_code) in lines.iter().zip([
            "server_exit_nonzero",
            "server_timeout",
            "shell_panic",
            "unknown",
        ]) {
            let parsed: serde_json::Value = serde_json::from_str(line).expect("valid json");
            let obj = parsed.as_object().expect("json object");
            assert_eq!(obj.len(), 2);
            assert_eq!(obj["code"].as_str(), Some(expected_code));
            let day = obj["utcDay"].as_str().expect("utcDay string");
            assert_eq!(day.len(), 10);
        }

        let config = directory.join("diagnostics").join("config.json");
        fs::write(&config, r#"{"enabled": false}"#).expect("turn diagnostics off");
        assert!(!record_crash_code(&directory, "server_timeout"));
        fs::write(&config, r#"{"enabled": true}"#).expect("turn diagnostics on");
        assert!(record_crash_code(&directory, "server_timeout"));

        fs::write(
            &file_path,
            vec![b'x'; usize::try_from(CRASH_MAX_BYTES).unwrap()],
        )
        .expect("fill crash file");
        assert!(!record_crash_code(&directory, "server_timeout"));

        fs::remove_dir_all(directory).expect("cleanup scratch directory");
    }

    #[cfg(windows)]
    #[test]
    fn job_object_kills_descendant_processes_on_close() {
        let mut command = Command::new("powershell.exe");
        command
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Process powershell -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 30' -PassThru | Select-Object -ExpandProperty Id",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let (mut child, job) = spawn_in_job(&mut command).expect("spawn managed parent");
        let stdout = child.stdout.take().expect("parent stdout");
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        reader.read_line(&mut line).expect("read descendant pid");
        let descendant_pid: u32 = line.trim().parse().expect("valid descendant pid");
        let _ = child.wait();
        assert!(
            process_is_alive(descendant_pid),
            "descendant should be running before the job closes"
        );
        drop(job);
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && process_is_alive(descendant_pid) {
            thread::sleep(Duration::from_millis(25));
        }
        assert!(
            !process_is_alive(descendant_pid),
            "closing the job object must reap descendant processes"
        );
    }
}
