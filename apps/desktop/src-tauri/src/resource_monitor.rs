use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{Disks, Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::State;

use crate::ShellState;

const ELEVATED_FREE_BYTES: u64 = 10 * 1024 * 1024 * 1024; // 10 GiB
const SEVERE_FREE_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
const MAX_HISTORY_POINTS: usize = 3600; // 60 minutes at 1s
const HISTORY_BAR_COUNT: usize = 24;
const GPU_POLL_MIN_INTERVAL_SECS: f64 = 2.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProcessCategory {
    Desktop,
    Backend,
    Media,
    LocalAi,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryMetrics {
    pub process_count: usize,
    pub cpu_percent: f64,
    pub memory_bytes: u64,
    pub read_bytes_per_sec: f64,
    pub write_bytes_per_sec: f64,
}

impl Default for CategoryMetrics {
    fn default() -> Self {
        Self {
            process_count: 0,
            cpu_percent: 0.0,
            memory_bytes: 0,
            read_bytes_per_sec: 0.0,
            write_bytes_per_sec: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessEntry {
    pub pid: u32,
    pub parent_pid: Option<u32>,
    pub name: String,
    pub category: ProcessCategory,
    pub cpu_percent: f64,
    pub memory_bytes: u64,
    pub read_bytes_per_sec: f64,
    pub write_bytes_per_sec: f64,
    pub uptime_secs: u64,
    pub can_stop: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskPressure {
    pub available_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
    pub level: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuMetrics {
    pub name: String,
    pub utilization_percent: f64,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
}

#[derive(Debug, Clone)]
struct HistoryPoint {
    sampled_at_ms: u64,
    cpu_percent: f64,
    memory_bytes: u64,
    io_bytes_per_sec: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryBucket {
    pub start_ms: u64,
    pub end_ms: u64,
    pub cpu_percent: f64,
    pub memory_bytes: u64,
    pub io_bytes_per_sec: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeHistoryResponse {
    pub window_secs: u64,
    pub buckets: Vec<HistoryBucket>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeDiagnosticsSnapshot {
    pub cpu_percent: f64,
    pub observed_cpu_secs: f64,
    pub memory_bytes: u64,
    pub peak_memory_bytes: u64,
    pub process_count: usize,
    pub starts: u64,
    pub exits: u64,
    pub read_bytes_per_sec: f64,
    pub write_bytes_per_sec: f64,
    pub observed_read_bytes: u64,
    pub observed_write_bytes: u64,
    pub categories: CategoryBreakdown,
    pub processes: Vec<ProcessEntry>,
    pub disk: DiskPressure,
    pub gpu: Option<GpuMetrics>,
    pub collection_ms: f64,
    pub sampled_at_ms: u64,
    pub healthy: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryBreakdown {
    pub desktop: CategoryMetrics,
    pub backend: CategoryMetrics,
    pub media: CategoryMetrics,
    pub local_ai: CategoryMetrics,
}

pub struct ResourceMonitorState {
    inner: Mutex<ResourceMonitor>,
}

impl ResourceMonitorState {
    pub fn new(state_dir: PathBuf) -> Self {
        Self {
            inner: Mutex::new(ResourceMonitor::new(state_dir)),
        }
    }
}

struct ResourceMonitor {
    system: System,
    disks: Disks,
    state_dir: PathBuf,
    known_pids: HashSet<u32>,
    starts: u64,
    exits: u64,
    peak_memory_bytes: u64,
    observed_read_bytes: u64,
    observed_write_bytes: u64,
    observed_cpu_secs: f64,
    last_sample_at: Option<Instant>,
    last_gpu_poll_at: Option<Instant>,
    last_gpu: Option<GpuMetrics>,
    history: VecDeque<HistoryPoint>,
}

impl ResourceMonitor {
    fn new(state_dir: PathBuf) -> Self {
        Self {
            system: System::new(),
            disks: Disks::new_with_refreshed_list(),
            state_dir,
            known_pids: HashSet::new(),
            starts: 0,
            exits: 0,
            peak_memory_bytes: 0,
            observed_read_bytes: 0,
            observed_write_bytes: 0,
            observed_cpu_secs: 0.0,
            last_sample_at: None,
            last_gpu_poll_at: None,
            last_gpu: None,
            history: VecDeque::with_capacity(MAX_HISTORY_POINTS),
        }
    }

    fn refresh_processes(&mut self) {
        self.system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .with_cpu()
                .with_memory()
                .with_disk_usage(),
        );
    }

    fn collect_tree_pids(&self, desktop_pid: u32, server_pid: Option<u32>) -> HashSet<u32> {
        let mut children_by_parent: HashMap<u32, Vec<u32>> = HashMap::new();
        for (pid, process) in self.system.processes() {
            if let Some(parent) = process.parent() {
                children_by_parent
                    .entry(parent.as_u32())
                    .or_default()
                    .push(pid.as_u32());
            }
        }

        let mut tree = HashSet::new();
        let mut stack = vec![desktop_pid];
        if let Some(spid) = server_pid {
            stack.push(spid);
        }
        while let Some(pid) = stack.pop() {
            if !tree.insert(pid) {
                continue;
            }
            if let Some(children) = children_by_parent.get(&pid) {
                for &child in children {
                    stack.push(child);
                }
            }
        }
        tree
    }

    fn sample(&mut self, server_pid: Option<u32>) -> RuntimeDiagnosticsSnapshot {
        let started = Instant::now();
        self.refresh_processes();
        self.disks.refresh(true);

        let now = Instant::now();
        let elapsed_secs = self
            .last_sample_at
            .map(|prev| now.duration_since(prev).as_secs_f64())
            .filter(|secs| *secs > 0.05)
            .unwrap_or(1.0);
        self.last_sample_at = Some(now);

        let desktop_pid = std::process::id();
        let tree_pids = self.collect_tree_pids(desktop_pid, server_pid);

        // Track starts/exits across samples.
        for &pid in &tree_pids {
            if !self.known_pids.contains(&pid) {
                self.starts = self.starts.saturating_add(1);
            }
        }
        for &pid in &self.known_pids {
            if !tree_pids.contains(&pid) {
                self.exits = self.exits.saturating_add(1);
            }
        }
        self.known_pids.clone_from(&tree_pids);

        let cpu_count = self.system.cpus().len().max(1) as f64;
        let mut total_cpu = 0.0_f64;
        let mut total_memory = 0_u64;
        let mut total_read_rate = 0.0_f64;
        let mut total_write_rate = 0.0_f64;
        let mut categories = CategoryBreakdown::default();
        let mut processes = Vec::with_capacity(tree_pids.len());

        for &pid_u32 in &tree_pids {
            let Some(proc_info) = self.system.process(Pid::from_u32(pid_u32)) else {
                continue;
            };
            let name = proc_info.name().to_string_lossy().into_owned();
            let parent_pid = proc_info.parent().map(Pid::as_u32);
            let category = classify_process(pid_u32, desktop_pid, server_pid, &name);

            let cpu_percent = f64::from(proc_info.cpu_usage()) / cpu_count;
            let memory_bytes = proc_info.memory();
            let disk_usage = proc_info.disk_usage();
            let read_rate = disk_usage.read_bytes as f64 / elapsed_secs;
            let write_rate = disk_usage.written_bytes as f64 / elapsed_secs;

            total_cpu += cpu_percent;
            total_memory = total_memory.saturating_add(memory_bytes);
            total_read_rate += read_rate;
            total_write_rate += write_rate;
            self.observed_read_bytes = self
                .observed_read_bytes
                .saturating_add(disk_usage.read_bytes);
            self.observed_write_bytes = self
                .observed_write_bytes
                .saturating_add(disk_usage.written_bytes);

            let bucket = match category {
                ProcessCategory::Desktop => &mut categories.desktop,
                ProcessCategory::Backend => &mut categories.backend,
                ProcessCategory::Media => &mut categories.media,
                ProcessCategory::LocalAi => &mut categories.local_ai,
            };
            bucket.process_count += 1;
            bucket.cpu_percent += cpu_percent;
            bucket.memory_bytes = bucket.memory_bytes.saturating_add(memory_bytes);
            bucket.read_bytes_per_sec += read_rate;
            bucket.write_bytes_per_sec += write_rate;

            let can_stop = pid_u32 != desktop_pid && Some(pid_u32) != server_pid;
            processes.push(ProcessEntry {
                pid: pid_u32,
                parent_pid,
                name,
                category,
                cpu_percent: round1(cpu_percent),
                memory_bytes,
                read_bytes_per_sec: round1(read_rate),
                write_bytes_per_sec: round1(write_rate),
                uptime_secs: proc_info.run_time(),
                can_stop,
            });
        }

        self.peak_memory_bytes = self.peak_memory_bytes.max(total_memory);
        self.observed_cpu_secs += (total_cpu / 100.0) * elapsed_secs;

        processes.sort_by(|a, b| {
            b.memory_bytes
                .cmp(&a.memory_bytes)
                .then_with(|| a.pid.cmp(&b.pid))
        });

        let disk = compute_disk_pressure(&self.disks, &self.state_dir);
        let should_poll_gpu = self
            .last_gpu_poll_at
            .is_none_or(|prev| prev.elapsed().as_secs_f64() >= GPU_POLL_MIN_INTERVAL_SECS);
        if should_poll_gpu {
            self.last_gpu = query_nvidia_gpu();
            self.last_gpu_poll_at = Some(Instant::now());
        }
        let collection_ms = round2(started.elapsed().as_secs_f64() * 1000.0);
        let sampled_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
            .unwrap_or(0);

        if self.history.len() >= MAX_HISTORY_POINTS {
            self.history.pop_front();
        }
        self.history.push_back(HistoryPoint {
            sampled_at_ms,
            cpu_percent: round1(total_cpu),
            memory_bytes: total_memory,
            io_bytes_per_sec: round1(total_read_rate + total_write_rate),
        });

        RuntimeDiagnosticsSnapshot {
            cpu_percent: round1(total_cpu),
            observed_cpu_secs: round1(self.observed_cpu_secs),
            memory_bytes: total_memory,
            peak_memory_bytes: self.peak_memory_bytes,
            process_count: processes.len(),
            starts: self.starts,
            exits: self.exits,
            read_bytes_per_sec: round1(total_read_rate),
            write_bytes_per_sec: round1(total_write_rate),
            observed_read_bytes: self.observed_read_bytes,
            observed_write_bytes: self.observed_write_bytes,
            categories: CategoryBreakdown {
                desktop: round_category(categories.desktop),
                backend: round_category(categories.backend),
                media: round_category(categories.media),
                local_ai: round_category(categories.local_ai),
            },
            processes,
            disk,
            gpu: self.last_gpu.clone(),
            collection_ms,
            sampled_at_ms,
            healthy: true,
        }
    }

    fn history(&self, window_secs: u64) -> RuntimeHistoryResponse {
        let clamped_secs = window_secs.clamp(60, 3600);
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
            .unwrap_or(0);
        let buckets = bucket_history(&self.history, now_ms, clamped_secs, HISTORY_BAR_COUNT);
        RuntimeHistoryResponse {
            window_secs: clamped_secs,
            buckets,
        }
    }

    fn stop_process(&mut self, pid: u32, server_pid: Option<u32>) -> Result<(), String> {
        let desktop_pid = std::process::id();
        if pid == desktop_pid || Some(pid) == server_pid {
            return Err("Cannot stop the main Kator desktop or server process.".to_string());
        }
        self.refresh_processes();
        let tree = self.collect_tree_pids(desktop_pid, server_pid);
        if !tree.contains(&pid) {
            return Err("Process is not part of Kator's active process tree.".to_string());
        }
        let Some(process) = self.system.process(Pid::from_u32(pid)) else {
            return Err("Process is no longer running.".to_string());
        };
        if process.kill() {
            Ok(())
        } else {
            Err("Failed to stop process.".to_string())
        }
    }
}

fn classify_process(
    pid: u32,
    desktop_pid: u32,
    server_pid: Option<u32>,
    name: &str,
) -> ProcessCategory {
    if pid == desktop_pid {
        return ProcessCategory::Desktop;
    }
    if Some(pid) == server_pid {
        return ProcessCategory::Backend;
    }
    let lower = name.to_ascii_lowercase();
    if lower.contains("webview") || lower.contains("msedgewebview") {
        return ProcessCategory::Desktop;
    }
    if lower.contains("ffmpeg") || lower.contains("ffprobe") {
        return ProcessCategory::Media;
    }
    if lower.contains("whisper")
        || lower.contains("krama")
        || lower.contains("speech")
        || lower.contains("voice")
        || lower.contains("piper")
        || lower.contains("kokoro")
        || lower.contains("onnx")
        || lower.contains("python")
    {
        return ProcessCategory::LocalAi;
    }
    ProcessCategory::Backend
}

fn compute_disk_pressure(disks: &Disks, target: &Path) -> DiskPressure {
    let mut best_match: Option<(usize, u64, u64)> = None;
    for disk in disks {
        let mount = disk.mount_point();
        if target.starts_with(mount) {
            let depth = mount.as_os_str().len();
            if best_match.is_none_or(|(best_depth, _, _)| depth > best_depth) {
                best_match = Some((depth, disk.available_space(), disk.total_space()));
            }
        }
    }

    let Some((_, available, total)) = best_match else {
        return DiskPressure {
            available_bytes: None,
            total_bytes: None,
            level: "none",
        };
    };

    let ratio = if total > 0 {
        available as f64 / total as f64
    } else {
        1.0
    };
    let level = if available < SEVERE_FREE_BYTES || ratio < 0.03 {
        "severe"
    } else if available < ELEVATED_FREE_BYTES || ratio < 0.10 {
        "elevated"
    } else {
        "none"
    };

    DiskPressure {
        available_bytes: Some(available),
        total_bytes: Some(total),
        level,
    }
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn round_category(mut metrics: CategoryMetrics) -> CategoryMetrics {
    metrics.cpu_percent = round1(metrics.cpu_percent);
    metrics.read_bytes_per_sec = round1(metrics.read_bytes_per_sec);
    metrics.write_bytes_per_sec = round1(metrics.write_bytes_per_sec);
    metrics
}

fn current_server_pid(shell: &ShellState) -> Option<u32> {
    shell
        .supervisor
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(crate::supervisor::SidecarSupervisor::pid))
}

#[tauri::command]
pub fn diagnostics_runtime_snapshot(
    shell: State<'_, ShellState>,
    monitor: State<'_, ResourceMonitorState>,
) -> Result<RuntimeDiagnosticsSnapshot, String> {
    let server_pid = current_server_pid(&shell);
    let mut guard = monitor
        .inner
        .lock()
        .map_err(|_| "Resource monitor lock poisoned.".to_string())?;
    Ok(guard.sample(server_pid))
}

#[tauri::command]
pub fn diagnostics_runtime_history(
    window_secs: u64,
    monitor: State<'_, ResourceMonitorState>,
) -> Result<RuntimeHistoryResponse, String> {
    let guard = monitor
        .inner
        .lock()
        .map_err(|_| "Resource monitor lock poisoned.".to_string())?;
    Ok(guard.history(window_secs))
}

#[tauri::command]
pub fn diagnostics_stop_process(
    pid: u32,
    shell: State<'_, ShellState>,
    monitor: State<'_, ResourceMonitorState>,
) -> Result<(), String> {
    let server_pid = current_server_pid(&shell);
    let mut guard = monitor
        .inner
        .lock()
        .map_err(|_| "Resource monitor lock poisoned.".to_string())?;
    guard.stop_process(pid, server_pid)
}

fn query_nvidia_gpu() -> Option<GpuMetrics> {
    let mut cmd = Command::new("nvidia-smi");
    cmd.args([
        "--query-gpu=name,utilization.gpu,memory.used,memory.total",
        "--format=csv,noheader,nounits",
    ]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_nvidia_smi_csv(&stdout)
}

fn parse_nvidia_smi_csv(raw: &str) -> Option<GpuMetrics> {
    let line = raw.lines().find(|l| !l.trim().is_empty())?;
    let parts: Vec<&str> = line.split(',').map(str::trim).collect();
    if parts.len() < 4 {
        return None;
    }
    let name = parts[0].to_string();
    let utilization_percent = round1(parts[1].parse::<f64>().ok()?);
    let used_mib = parts[2].parse::<u64>().ok()?;
    let total_mib = parts[3].parse::<u64>().ok()?;
    Some(GpuMetrics {
        name,
        utilization_percent,
        memory_used_bytes: used_mib.saturating_mul(1024 * 1024),
        memory_total_bytes: total_mib.saturating_mul(1024 * 1024),
    })
}

fn bucket_history(
    points: &VecDeque<HistoryPoint>,
    now_ms: u64,
    window_secs: u64,
    bar_count: usize,
) -> Vec<HistoryBucket> {
    let window_ms = window_secs.saturating_mul(1000);
    let start_ms = now_ms.saturating_sub(window_ms);
    let count = bar_count.max(1);
    let step_ms = (window_ms / count as u64).max(1);
    let mut buckets = Vec::with_capacity(count);
    for idx in 0..count {
        let b_start = start_ms.saturating_add(step_ms.saturating_mul(idx as u64));
        let b_end = if idx + 1 == count {
            now_ms
        } else {
            b_start.saturating_add(step_ms)
        };
        let mut cpu_sum = 0.0;
        let mut mem_max = 0_u64;
        let mut io_sum = 0.0;
        let mut hits = 0_u64;
        for pt in points {
            if pt.sampled_at_ms >= b_start && pt.sampled_at_ms <= b_end {
                cpu_sum += pt.cpu_percent;
                mem_max = mem_max.max(pt.memory_bytes);
                io_sum += pt.io_bytes_per_sec;
                hits += 1;
            }
        }
        buckets.push(HistoryBucket {
            start_ms: b_start,
            end_ms: b_end,
            cpu_percent: if hits > 0 {
                round1(cpu_sum / hits as f64)
            } else {
                0.0
            },
            memory_bytes: mem_max,
            io_bytes_per_sec: if hits > 0 {
                round1(io_sum / hits as f64)
            } else {
                0.0
            },
        });
    }
    buckets
}

#[cfg(test)]
mod tests {
    use super::{
        HistoryPoint, ProcessCategory, bucket_history, classify_process, parse_nvidia_smi_csv,
    };
    use std::collections::VecDeque;

    #[test]
    fn classifies_kator_subsystems() {
        assert_eq!(classify_process(10, 10, Some(20), "kator.exe"), ProcessCategory::Desktop);
        assert_eq!(
            classify_process(11, 10, Some(20), "msedgewebview2.exe"),
            ProcessCategory::Desktop
        );
        assert_eq!(classify_process(20, 10, Some(20), "node.exe"), ProcessCategory::Backend);
        assert_eq!(classify_process(30, 10, Some(20), "ffmpeg.exe"), ProcessCategory::Media);
        assert_eq!(
            classify_process(40, 10, Some(20), "whisper-cli.exe"),
            ProcessCategory::LocalAi
        );
        assert_eq!(classify_process(50, 10, Some(20), "codex.exe"), ProcessCategory::Backend);
    }

    #[test]
    fn parses_nvidia_smi_csv() {
        let gpu = parse_nvidia_smi_csv("NVIDIA GeForce RTX 4070, 42, 3072, 12288\n").unwrap();
        assert_eq!(gpu.name, "NVIDIA GeForce RTX 4070");
        assert!((gpu.utilization_percent - 42.0).abs() < 0.01);
        assert_eq!(gpu.memory_used_bytes, 3072 * 1024 * 1024);
        assert_eq!(gpu.memory_total_bytes, 12288 * 1024 * 1024);
    }

    #[test]
    fn buckets_history_points_into_bars() {
        let mut points = VecDeque::new();
        points.push_back(HistoryPoint {
            sampled_at_ms: 950_000,
            cpu_percent: 20.0,
            memory_bytes: 100,
            io_bytes_per_sec: 50.0,
        });
        points.push_back(HistoryPoint {
            sampled_at_ms: 990_000,
            cpu_percent: 40.0,
            memory_bytes: 200,
            io_bytes_per_sec: 100.0,
        });
        let buckets = bucket_history(&points, 1_000_000, 300, 10);
        assert_eq!(buckets.len(), 10);
        assert_eq!(buckets.last().unwrap().memory_bytes, 200);
    }
}
