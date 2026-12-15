use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const READY_TIMEOUT: Duration = Duration::from_secs(20);
const STDERR_TAIL_LIMIT: usize = 8 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub server_url: String,
    pub project_id: String,
    pub token: String,
}

/// Owns the single Node.js sidecar and its Windows Job Object. Dropping or stopping it closes
/// the job, which terminates any process tree the sidecar created, even if the shell crashes.
pub struct SidecarSupervisor {
    child: Child,
    job: Option<JobHandle>,
    connection: ConnectionInfo,
    connection_file: PathBuf,
    stopped: bool,
}

impl SidecarSupervisor {
    pub fn start() -> Result<Self, String> {
        let runtime_root = resolve_runtime_root()?;
        Self::start_from_runtime_root(&runtime_root)
    }

    #[allow(clippy::too_many_lines)]
    fn start_from_runtime_root(runtime_root: &Path) -> Result<Self, String> {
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
        let node = runtime_root.join("node").join(node_name);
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

        let port = reserve_loopback_port()?;
        let mut command = Command::new(&node);
        command
            .arg(&server_entry)
            .arg("--port")
            .arg(port.to_string())
            .arg("--editor")
            .arg("--no-connection-bootstrap")
            .env("KATOR_RUNTIME_ROOT", &runtime_root)
            .env("KATOR_PACKAGED_RUNTIME", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command
            .spawn()
            .map_err(|error| format!("Could not start the bundled Node.js sidecar: {error}"))?;
        let job = match JobHandle::create().and_then(|job| job.assign(&child).map(|()| job)) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };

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

        let mut announced_url: Option<String> = None;
        let mut connection_file: Option<PathBuf> = None;
        loop {
            match line_receiver.recv_timeout(READY_TIMEOUT) {
                Ok(line) => {
                    if let Some(value) = line.strip_prefix("Kator server listening on ") {
                        announced_url = Some(value.trim().to_string());
                    } else if let Some(value) = line.strip_prefix("Connection file: ") {
                        connection_file = Some(PathBuf::from(value.trim()));
                    }
                    if announced_url.is_some() && connection_file.is_some() {
                        break;
                    }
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
                            "Kator sidecar did not become ready within 20 seconds"
                        }
                        mpsc::RecvTimeoutError::Disconnected => {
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

        let connection_file =
            connection_file.ok_or_else(|| "Missing connection file".to_string())?;
        let raw = match fs::read_to_string(&connection_file) {
            Ok(raw) => raw,
            Err(error) => {
                stop_child(&mut child, &connection_file);
                return Err(format!(
                    "Could not read the sidecar connection file: {error}"
                ));
            }
        };
        let connection: ConnectionInfo = match serde_json::from_str(&raw) {
            Ok(connection) => connection,
            Err(error) => {
                stop_child(&mut child, &connection_file);
                return Err(format!("Invalid sidecar connection file: {error}"));
            }
        };
        let local_loopback = connection.server_url.starts_with("http://127.0.0.1:");
        let url_matches = announced_url
            .as_deref()
            .is_none_or(|announced| announced == connection.server_url);
        if !local_loopback || connection.token.trim().is_empty() || !url_matches {
            stop_child(&mut child, &connection_file);
            return Err(
                "The sidecar connection is not an authenticated loopback endpoint".to_string(),
            );
        }

        Ok(Self {
            child,
            job: Some(job),
            connection,
            connection_file,
            stopped: false,
        })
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
        let _ = self.child.kill();
        let _ = self.child.wait();
        // Closing the job handle terminates any remaining descendant processes.
        self.job.take();
        let _ = fs::remove_file(&self.connection_file);
    }
}

impl Drop for SidecarSupervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn stop_child(child: &mut Child, connection_file: &Path) {
    let _ = child.kill();
    let _ = child.wait();
    let _ = fs::remove_file(connection_file);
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

fn reserve_loopback_port() -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("Could not reserve a loopback port: {error}"))?;
    listener
        .local_addr()
        .map(|address| address.port())
        .map_err(|error| format!("Could not read the reserved loopback port: {error}"))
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
    #[cfg(debug_assertions)]
    candidates.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("..")
            .join("build")
            .join("runtime"),
    );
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
        fs::write(directory.join("runtime-manifest.json"), "{}\n").expect("write manifest");
        let error = SidecarSupervisor::start_from_runtime_root(&directory)
            .err()
            .expect("missing node must fail");
        assert!(error.contains("Bundled Node.js is missing"));
        fs::remove_dir_all(directory).expect("cleanup scratch directory");
    }
}
