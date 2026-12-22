mod hot_assets;

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, RunEvent, Url,
};
#[cfg(desktop)]
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopModeConfig {
    pub mode: String,
    pub port: u16,
    pub allow_remote: bool,
    pub remote_hub_url: String,
    pub worker_token: String,
    pub connect_worker_in_remote: bool,
}

impl Default for DesktopModeConfig {
    fn default() -> Self {
        Self {
            mode: "standalone".into(),
            port: 5173,
            allow_remote: false,
            remote_hub_url: String::new(),
            worker_token: String::new(),
            connect_worker_in_remote: true,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopModePatch {
    pub mode: Option<String>,
    pub port: Option<u16>,
    pub allow_remote: Option<bool>,
    pub remote_hub_url: Option<String>,
    pub worker_token: Option<String>,
    pub connect_worker_in_remote: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeConfig {
    pub hub_url: String,
    pub port: u16,
    pub home_dir: String,
    pub channel: String,
    pub version: String,
    pub build_tag: Option<String>,
    pub mode: String,
    pub allow_remote: bool,
    pub remote_hub_url: String,
    pub worker_token: String,
    pub connect_worker_in_remote: bool,
    pub daemon_managed: bool,
    pub daemon_running: bool,
    pub daemon_error: Option<String>,
}

#[derive(Debug, Clone)]
enum HealthProbe {
    HealthyMatch {
        pid: Option<u32>,
    },
    Mismatched {
        #[allow(dead_code)]
        pid: Option<u32>,
        version: Option<String>,
    },
    Unreachable,
}

struct DaemonInner {
    #[cfg(desktop)]
    child: Option<CommandChild>,
    daemon_pid: Option<u32>,
    mode_config: DesktopModeConfig,
    home_dir: PathBuf,
    channel: String,
    managed: bool,
    running: bool,
    last_error: Option<String>,
    generation: u64,
}

pub struct DaemonState {
    inner: Mutex<DaemonInner>,
}

fn env_var(key: &str) -> Option<String> {
    std::env::var(key).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn resolve_build_tag() -> Option<String> {
    env_var("DYNAMIC_BUILD_TAG").or_else(|| {
        option_env!("DYNAMIC_BUILD_TAG")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    })
}

fn resolve_user_home() -> PathBuf {
    env_var("HOME")
        .or_else(|| env_var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

fn resolve_dynamic_home(channel: &str) -> PathBuf {
    if let Some(raw) = env_var("DYNAMIC_HOME") {
        if raw == "~" {
            return resolve_user_home();
        }
        if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
            return resolve_user_home().join(rest);
        }
        return PathBuf::from(raw);
    }
    resolve_user_home().join(if channel == "dev" { ".dynamic-dev" } else { ".dynamic" })
}

fn daemon_pid_path(home_dir: &Path) -> PathBuf {
    home_dir.join("daemon.pid")
}

fn write_daemon_pid(home_dir: &Path, pid: u32) {
    let _ = fs::create_dir_all(home_dir);
    let _ = fs::write(daemon_pid_path(home_dir), pid.to_string());
}

fn read_daemon_pid(home_dir: &Path) -> Option<u32> {
    fs::read_to_string(daemon_pid_path(home_dir))
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok())
        .filter(|&pid| pid > 0)
}

fn remove_daemon_pid(home_dir: &Path) {
    let _ = fs::remove_file(daemon_pid_path(home_dir));
}

fn load_mode_config(home_dir: &Path, default_port: u16) -> DesktopModeConfig {
    let mut fallback = DesktopModeConfig { port: default_port, ..DesktopModeConfig::default() };
    if let Some(tok) = env_var("DYNAMIC_WORKER_TOKEN") {
        fallback.worker_token = tok;
    }
    let path = home_dir.join("desktop-mode.json");
    let Ok(raw) = fs::read_to_string(path) else {
        return fallback;
    };
    let mut parsed: DesktopModeConfig = serde_json::from_str(&raw).unwrap_or(fallback);
    if parsed.mode != "standalone" && parsed.mode != "remote" {
        parsed.mode = "standalone".into();
    }
    if parsed.port == 0 {
        parsed.port = default_port;
    }
    parsed
}

fn save_mode_config(home_dir: &Path, cfg: &DesktopModeConfig) -> Result<(), String> {
    fs::create_dir_all(home_dir).map_err(|e| format!("Failed to create home directory: {e}"))?;
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(home_dir.join("desktop-mode.json"), json)
        .map_err(|e| format!("Failed to write desktop-mode.json: {e}"))
}

pub(crate) fn parse_semver_core(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches('v').trim_start_matches('V');
    let core = trimmed.split(['-', '+']).next().unwrap_or(trimmed);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub(crate) fn semver_gte(actual: &str, minimum: &str) -> bool {
    match (parse_semver_core(actual), parse_semver_core(minimum)) {
        (Some(a), Some(m)) => a >= m,
        _ => actual.trim() == minimum.trim(),
    }
}

fn probe_local_health(port: u16, expected_version: &str, expected_channel: &str) -> HealthProbe {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) else {
        return HealthProbe::Unreachable;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));
    let req = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return HealthProbe::Unreachable;
    }

    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                raw.extend_from_slice(&chunk[..n]);
                if raw.len() >= 65_536 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if raw.is_empty() {
        return HealthProbe::Unreachable;
    }

    let text = String::from_utf8_lossy(&raw);
    let Some((headers, body)) = text.split_once("\r\n\r\n") else {
        return HealthProbe::Unreachable;
    };
    let status_line = headers.lines().next().unwrap_or("");
    if !status_line.starts_with("HTTP/1.1 200") && !status_line.starts_with("HTTP/1.0 200") {
        return HealthProbe::Unreachable;
    }

    // Slice from first '{' to last '}' to tolerate chunked transfer framing cleanly.
    let (Some(start), Some(end)) = (body.find('{'), body.rfind('}')) else {
        return HealthProbe::Unreachable;
    };
    if end < start {
        return HealthProbe::Unreachable;
    }
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&body[start..=end]) else {
        return HealthProbe::Unreachable;
    };

    let ok = json.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let version = json.get("version").and_then(|v| v.as_str()).map(String::from);
    let channel = json.get("channel").and_then(|v| v.as_str()).map(String::from);
    let pid = json.get("pid").and_then(|v| v.as_u64()).and_then(|n| u32::try_from(n).ok());

    if ok
        && version
            .as_deref()
            .map(|v| semver_gte(v, expected_version))
            .unwrap_or(false)
        && channel.as_deref() == Some(expected_channel)
    {
        HealthProbe::HealthyMatch { pid }
    } else if ok || version.is_some() {
        HealthProbe::Mismatched { pid, version }
    } else {
        HealthProbe::Unreachable
    }
}

fn request_graceful_shutdown(port: u16) {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) else {
        return;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));
    let req = format!(
        "POST /api/admin/shutdown HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    let _ = stream.write_all(req.as_bytes());
    let mut drain = [0u8; 256];
    let _ = stream.read(&mut drain);
}

fn wait_until_port_down(port: u16, max_wait_ms: u64) {
    let steps = (max_wait_ms / 100).max(1);
    for _ in 0..steps {
        if matches!(probe_local_health(port, "", ""), HealthProbe::Unreachable) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn build_runtime_config(inner: &DaemonInner) -> RuntimeConfig {
    let cfg = &inner.mode_config;
    let hub_url = if let Some(explicit) = env_var("DYNAMIC_HUB_URL") {
        explicit.trim_end_matches('/').to_string()
    } else if cfg.mode == "remote" && !cfg.remote_hub_url.trim().is_empty() {
        cfg.remote_hub_url.trim().trim_end_matches('/').to_string()
    } else {
        format!("http://127.0.0.1:{}", cfg.port)
    };
    RuntimeConfig {
        hub_url,
        port: cfg.port,
        home_dir: inner.home_dir.to_string_lossy().to_string(),
        channel: inner.channel.clone(),
        version: env!("CARGO_PKG_VERSION").into(),
        build_tag: resolve_build_tag(),
        mode: cfg.mode.clone(),
        allow_remote: cfg.allow_remote,
        remote_hub_url: cfg.remote_hub_url.clone(),
        worker_token: cfg.worker_token.clone(),
        connect_worker_in_remote: cfg.connect_worker_in_remote,
        daemon_managed: inner.managed,
        daemon_running: inner.running,
        daemon_error: inner.last_error.clone(),
    }
}

fn snapshot_runtime_config(app: &tauri::AppHandle) -> RuntimeConfig {
    let state = app.state::<DaemonState>();
    let (should_probe, port, channel) = {
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        (
            guard.mode_config.mode == "standalone" && !guard.running,
            guard.mode_config.port,
            guard.channel.clone(),
        )
    };
    if should_probe {
        if let HealthProbe::HealthyMatch { pid } =
            probe_local_health(port, env!("CARGO_PKG_VERSION"), &channel)
        {
            let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.running = true;
            if let Some(p) = pid {
                guard.daemon_pid = Some(p);
                write_daemon_pid(&guard.home_dir, p);
            }
            guard.last_error = None;
            return build_runtime_config(&guard);
        }
    }
    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    build_runtime_config(&guard)
}

fn stop_daemon(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<DaemonState>() else {
        return;
    };
    #[cfg(desktop)]
    let (mode, port, home_dir, old_child) = {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.generation = guard.generation.wrapping_add(1);
        guard.managed = false;
        guard.running = false;
        guard.daemon_pid = None;
        (
            guard.mode_config.mode.clone(),
            guard.mode_config.port,
            guard.home_dir.clone(),
            guard.child.take(),
        )
    };
    #[cfg(desktop)]
    {
        if mode == "standalone" {
            request_graceful_shutdown(port);
            wait_until_port_down(port, 2500);
        }
        if let Some(child) = old_child {
            let _ = child.kill();
        }
        remove_daemon_pid(&home_dir);
    }
}

#[cfg(desktop)]
fn spawn_sidecar(
    app: &tauri::AppHandle,
    args: Vec<String>,
    mark_running_immediately: bool,
) -> Result<u64, String> {
    let cmd = app
        .shell()
        .sidecar("dynamicode-daemon")
        .map_err(|e| format!("Bundled dynamicode-daemon sidecar unavailable: {e}"))?;
    let (mut rx, child) = cmd
        .args(args)
        .spawn()
        .map_err(|e| format!("Failed to spawn dynamicode-daemon: {e}"))?;
    let spawned_pid = child.pid();

    let state = app.state::<DaemonState>();
    let (run_id, home_dir) = {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.generation = guard.generation.wrapping_add(1);
        guard.child = Some(child);
        guard.daemon_pid = Some(spawned_pid);
        guard.managed = true;
        guard.running = mark_running_immediately;
        guard.last_error = None;
        (guard.generation, guard.home_dir.clone())
    };
    write_daemon_pid(&home_dir, spawned_pid);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_stderr: Option<String> = None;
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stderr(bytes) => {
                    let msg = String::from_utf8_lossy(&bytes).trim().to_string();
                    if !msg.is_empty() {
                        last_stderr = Some(msg);
                    }
                }
                CommandEvent::Error(err) => {
                    if let Some(st) = app_handle.try_state::<DaemonState>() {
                        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
                        if g.generation == run_id {
                            g.last_error = Some(err);
                        }
                    }
                }
                CommandEvent::Terminated(payload) => {
                    if let Some(st) = app_handle.try_state::<DaemonState>() {
                        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
                        if g.generation == run_id {
                            g.child = None;
                            g.daemon_pid = None;
                            g.managed = false;
                            g.running = false;
                            remove_daemon_pid(&g.home_dir);
                            if payload.code != Some(0) {
                                g.last_error = last_stderr.clone().or_else(|| {
                                    Some(format!("dynamicode-daemon exited (code={:?})", payload.code))
                                });
                            }
                        }
                    }
                    break;
                }
                _ => {}
            }
        }
    });

    Ok(run_id)
}

#[cfg(desktop)]
fn start_daemon(app: &tauri::AppHandle, wait_ms: u64) -> Result<(), String> {
    stop_daemon(app);
    let (cfg, home_dir, channel) = {
        let state = app.state::<DaemonState>();
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        (guard.mode_config.clone(), guard.home_dir.clone(), guard.channel.clone())
    };

    let expected_version = env!("CARGO_PKG_VERSION");

    if cfg.mode == "standalone" {
        match probe_local_health(cfg.port, expected_version, &channel) {
            HealthProbe::HealthyMatch { pid } => {
                let state = app.state::<DaemonState>();
                let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.managed = false;
                guard.running = true;
                guard.daemon_pid = pid;
                if let Some(p) = pid {
                    write_daemon_pid(&guard.home_dir, p);
                }
                guard.last_error = None;
                return Ok(());
            }
            HealthProbe::Mismatched { version, .. } => {
                eprintln!(
                    "[dynamicode] Detected stale/mismatched daemon on port {} (version={:?}, expected={}); requesting graceful shutdown",
                    cfg.port, version, expected_version
                );
                request_graceful_shutdown(cfg.port);
                wait_until_port_down(cfg.port, 3000);
            }
            HealthProbe::Unreachable => {}
        }

        let host = if cfg.allow_remote { "0.0.0.0" } else { "127.0.0.1" };
        let mut args = vec![
            "--mode".into(),
            "standalone".into(),
            "--host".into(),
            host.into(),
            "--port".into(),
            cfg.port.to_string(),
            "--home".into(),
            home_dir.to_string_lossy().to_string(),
            "--channel".into(),
            channel.clone(),
        ];
        if !cfg.worker_token.trim().is_empty() {
            args.push("--token".into());
            args.push(cfg.worker_token.trim().to_string());
        }

        let run_id = match spawn_sidecar(app, args, false) {
            Ok(id) => id,
            Err(err) => {
                let state = app.state::<DaemonState>();
                let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.running = false;
                guard.last_error = Some(err.clone());
                return Err(err);
            }
        };

        let steps = (wait_ms / 100).max(1);
        for _ in 0..steps {
            if let HealthProbe::HealthyMatch { pid } =
                probe_local_health(cfg.port, expected_version, &channel)
            {
                let state = app.state::<DaemonState>();
                let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                if guard.generation == run_id {
                    guard.running = true;
                    if let Some(p) = pid {
                        guard.daemon_pid = Some(p);
                        write_daemon_pid(&guard.home_dir, p);
                    }
                    guard.last_error = None;
                }
                return Ok(());
            }
            let exited = {
                let state = app.state::<DaemonState>();
                let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.generation != run_id || guard.child.is_none()
            };
            if exited {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        return Ok(());
    }

    // Remote mode: optionally connect local WorkerDaemon to the remote Hub.
    if cfg.connect_worker_in_remote && !cfg.remote_hub_url.trim().is_empty() {
        let mut args = vec![
            "--mode".into(),
            "worker".into(),
            "--hub-url".into(),
            cfg.remote_hub_url.trim().to_string(),
            "--home".into(),
            home_dir.to_string_lossy().to_string(),
            "--channel".into(),
            channel,
        ];
        if !cfg.worker_token.trim().is_empty() {
            args.push("--token".into());
            args.push(cfg.worker_token.trim().to_string());
        }
        if let Err(err) = spawn_sidecar(app, args, true) {
            let state = app.state::<DaemonState>();
            let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.running = false;
            guard.last_error = Some(err.clone());
            return Err(err);
        }
    }
    Ok(())
}

fn apply_desktop_mode(app: &tauri::AppHandle, patch: DesktopModePatch) -> Result<RuntimeConfig, String> {
    let (updated_cfg, home_dir) = {
        let state = app.state::<DaemonState>();
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut cfg = guard.mode_config.clone();
        if let Some(mode) = patch.mode {
            let m = mode.trim().to_string();
            if m != "standalone" && m != "remote" {
                return Err("mode must be 'standalone' or 'remote'".into());
            }
            cfg.mode = m;
        }
        if let Some(port) = patch.port {
            if port < 1024 {
                return Err("port must be between 1024 and 65535".into());
            }
            cfg.port = port;
        }
        if let Some(allow_remote) = patch.allow_remote {
            cfg.allow_remote = allow_remote;
        }
        if let Some(remote_hub_url) = patch.remote_hub_url {
            cfg.remote_hub_url = remote_hub_url.trim().trim_end_matches('/').to_string();
        }
        if let Some(worker_token) = patch.worker_token {
            cfg.worker_token = worker_token.trim().to_string();
        }
        if let Some(connect) = patch.connect_worker_in_remote {
            cfg.connect_worker_in_remote = connect;
        }
        if cfg.mode == "remote" {
            let url = cfg.remote_hub_url.as_str();
            if url.is_empty() || (!url.starts_with("http://") && !url.starts_with("https://")) {
                return Err("remoteHubUrl must start with http:// or https:// in remote mode".into());
            }
        }
        (cfg, guard.home_dir.clone())
    };

    save_mode_config(&home_dir, &updated_cfg)?;
    {
        let state = app.state::<DaemonState>();
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.mode_config = updated_cfg;
        guard.last_error = None;
    }

    #[cfg(desktop)]
    if let Err(err) = start_daemon(app, 5000) {
        let state = app.state::<DaemonState>();
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_error = Some(err);
    }

    Ok(snapshot_runtime_config(app))
}

#[tauri::command]
fn get_runtime_config(app: tauri::AppHandle) -> RuntimeConfig {
    snapshot_runtime_config(&app)
}

#[tauri::command]
async fn set_desktop_mode(app: tauri::AppHandle, patch: DesktopModePatch) -> Result<RuntimeConfig, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || apply_desktop_mode(&handle, patch))
        .await
        .map_err(|e| format!("Failed to update desktop mode: {e}"))?
}

#[tauri::command]
async fn restart_daemon(app: tauri::AppHandle) -> Result<RuntimeConfig, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<RuntimeConfig, String> {
        #[cfg(desktop)]
        if let Err(err) = start_daemon(&handle, 5000) {
            let state = handle.state::<DaemonState>();
            let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.last_error = Some(err);
        }
        Ok(snapshot_runtime_config(&handle))
    })
    .await
    .map_err(|e| format!("Failed to restart daemon: {e}"))?
}

#[cfg(target_os = "windows")]
fn ps_single_quote(raw: &str) -> String {
    raw.replace('\'', "''")
}

#[cfg(target_os = "windows")]
fn launch_platform_installer(
    path: &Path,
    lower_name: &str,
    silent: bool,
    current_exe: Option<&Path>,
    current_pid: u32,
    home_dir: &Path,
    daemon_pid: Option<u32>,
) -> Result<(), String> {
    let is_msi = lower_name.ends_with(".msi");
    let is_exe = lower_name.ends_with(".exe");
    if !is_msi && !is_exe {
        return Err(format!("Unsupported Windows installer: {lower_name}"));
    }

    if !silent {
        let mut cmd = if is_msi {
            let mut c = std::process::Command::new("msiexec");
            c.arg("/i").arg(path);
            c
        } else {
            std::process::Command::new(path)
        };
        cmd.spawn()
            .map_err(|e| format!("Failed to launch Windows installer: {e}"))?;
        return Ok(());
    }

    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let installer_ps = ps_single_quote(&path.to_string_lossy());
    let current_exe_ps = current_exe
        .map(|p| ps_single_quote(&p.to_string_lossy()))
        .unwrap_or_default();
    let error_log_ps = ps_single_quote(&home_dir.join("update-error.txt").to_string_lossy());
    let is_msi_ps = if is_msi { "$true" } else { "$false" };
    let daemon_pid_num = daemon_pid.unwrap_or(0);

    // UTF-8 BOM ensures Windows PowerShell 5.1 decodes Unicode / non-ASCII paths cleanly.
    let script = format!(
        "\u{FEFF}$ErrorActionPreference = 'SilentlyContinue'\r\n\
$parentPid = {current_pid}\r\n\
$daemonPid = {daemon_pid_num}\r\n\
$installer = '{installer_ps}'\r\n\
$currentExe = '{current_exe_ps}'\r\n\
$errorLog = '{error_log_ps}'\r\n\
$isMsi = {is_msi_ps}\r\n\
$scriptPath = $MyInvocation.MyCommand.Path\r\n\
for ($i = 0; $i -lt 100; $i++) {{\r\n\
  if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) {{ break }}\r\n\
  Start-Sleep -Milliseconds 200\r\n\
}}\r\n\
if ($daemonPid -gt 0) {{\r\n\
  if (Get-Process -Id $daemonPid -ErrorAction SilentlyContinue) {{\r\n\
    Stop-Process -Id $daemonPid -Force -ErrorAction SilentlyContinue\r\n\
  }}\r\n\
}}\r\n\
Start-Sleep -Milliseconds 300\r\n\
if ($isMsi) {{\r\n\
  $p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', $installer, '/qn', '/norestart') -Wait -PassThru -WindowStyle Hidden\r\n\
}} else {{\r\n\
  $p = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden\r\n\
}}\r\n\
if ($p -and $p.ExitCode -ne 0) {{\r\n\
  $ts = (Get-Date).ToString('o')\r\n\
  Set-Content -LiteralPath $errorLog -Value \"$ts Installer exited with code $($p.ExitCode) ($installer)\" -Encoding UTF8\r\n\
}}\r\n\
Start-Sleep -Milliseconds 500\r\n\
$candidates = @()\r\n\
if ($currentExe) {{ $candidates += $currentExe }}\r\n\
if ($env:LOCALAPPDATA) {{ $candidates += (Join-Path $env:LOCALAPPDATA 'Dynamicode\\Dynamicode.exe') }}\r\n\
if ($env:ProgramFiles) {{ $candidates += (Join-Path $env:ProgramFiles 'Dynamicode\\Dynamicode.exe') }}\r\n\
foreach ($target in $candidates) {{\r\n\
  if ($target -and (Test-Path -LiteralPath $target)) {{\r\n\
    Start-Process -FilePath $target\r\n\
    break\r\n\
  }}\r\n\
}}\r\n\
if ($scriptPath -and (Test-Path -LiteralPath $scriptPath)) {{\r\n\
  Remove-Item -LiteralPath $scriptPath -Force -ErrorAction SilentlyContinue\r\n\
}}\r\n"
    );

    let script_path = std::env::temp_dir().join(format!("dynamicode-updater-{current_pid}.ps1"));
    fs::write(&script_path, script)
        .map_err(|e| format!("Failed to write silent updater script: {e}"))?;

    std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&script_path)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Failed to spawn silent Windows updater: {e}"))?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn launch_platform_installer(
    path: &Path,
    lower_name: &str,
    silent: bool,
    current_exe: Option<&Path>,
    current_pid: u32,
    home_dir: &Path,
    _daemon_pid: Option<u32>,
) -> Result<(), String> {
    if !lower_name.ends_with(".dmg") {
        return Err(format!("Unsupported macOS installer: {lower_name}"));
    }
    if !silent {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open macOS disk image: {e}"))?;
        return Ok(());
    }

    let target_app = current_exe
        .and_then(|exe| {
            exe.ancestors()
                .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
                .map(PathBuf::from)
        })
        .unwrap_or_else(|| PathBuf::from("/Applications/Dynamicode.app"));
    let mount_point = std::env::temp_dir().join(format!("dynamicode-dmg-{current_pid}"));
    let error_log = home_dir.join("update-error.txt");

    let script = r#"
pid="$1"; dmg="$2"; target_app="$3"; mnt="$4"; errlog="$5"
i=0
while [ "$i" -lt 100 ] && kill -0 "$pid" 2>/dev/null; do
  sleep 0.2
  i=$((i + 1))
done
mkdir -p "$mnt"
if hdiutil attach -nobrowse -quiet -mountpoint "$mnt" "$dmg"; then
  src_app="$(find "$mnt" -maxdepth 2 -name '*.app' -print -quit)"
  if [ -n "$src_app" ]; then
    new_app="${target_app}.new"
    bak_app="${target_app}.bak"
    rm -rf "$new_app" "$bak_app"
    if cp -R "$src_app" "$new_app"; then
      if [ -e "$target_app" ]; then
        if mv "$target_app" "$bak_app"; then
          if mv "$new_app" "$target_app"; then
            rm -rf "$bak_app"
          else
            mv "$bak_app" "$target_app" || true
            rm -rf "$new_app"
            printf 'Atomic swap into %s failed\n' "$target_app" > "$errlog"
          fi
        else
          rm -rf "$new_app"
          printf 'Failed to move existing %s to backup\n' "$target_app" > "$errlog"
        fi
      else
        mv "$new_app" "$target_app" || printf 'Failed to install %s\n' "$target_app" > "$errlog"
      fi
    else
      rm -rf "$new_app"
      printf 'Failed to copy %s into staging bundle\n' "$src_app" > "$errlog"
    fi
  else
    printf 'No .app bundle found inside %s\n' "$dmg" > "$errlog"
  fi
  hdiutil detach -quiet "$mnt" || true
else
  printf 'Failed to mount disk image %s\n' "$dmg" > "$errlog"
fi
rmdir "$mnt" 2>/dev/null || true
open -a "$target_app"
"#;

    std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg("--")
        .arg(current_pid.to_string())
        .arg(path)
        .arg(&target_app)
        .arg(&mount_point)
        .arg(&error_log)
        .spawn()
        .map_err(|e| format!("Failed to spawn silent macOS updater: {e}"))?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn launch_platform_installer(
    path: &Path,
    lower_name: &str,
    silent: bool,
    _current_exe: Option<&Path>,
    current_pid: u32,
    home_dir: &Path,
    _daemon_pid: Option<u32>,
) -> Result<(), String> {
    if lower_name.ends_with(".appimage") {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(path) {
            let mut perms = meta.permissions();
            perms.set_mode(perms.mode() | 0o755);
            let _ = fs::set_permissions(path, perms);
        }
        if silent {
            if let Some(target_appimage) = env_var("APPIMAGE") {
                let error_log = home_dir.join("update-error.txt");
                let script = r#"
pid="$1"; src="$2"; dst="$3"; errlog="$4"
i=0
while [ "$i" -lt 100 ] && kill -0 "$pid" 2>/dev/null; do
  sleep 0.2
  i=$((i + 1))
done
tmp="${dst}.new"
if cp -f "$src" "$tmp" && chmod +x "$tmp" && mv -f "$tmp" "$dst"; then
  "$dst" >/dev/null 2>&1 &
else
  rm -f "$tmp"
  printf 'Atomic AppImage update failed for %s\n' "$dst" > "$errlog"
  "$dst" >/dev/null 2>&1 &
fi
"#;
                std::process::Command::new("/bin/sh")
                    .arg("-c")
                    .arg(script)
                    .arg("--")
                    .arg(current_pid.to_string())
                    .arg(path)
                    .arg(target_appimage)
                    .arg(&error_log)
                    .spawn()
                    .map_err(|e| format!("Failed to spawn silent Linux AppImage updater: {e}"))?;
                return Ok(());
            }
        }
        std::process::Command::new(path)
            .spawn()
            .map_err(|e| format!("Failed to launch AppImage: {e}"))?;
        Ok(())
    } else if lower_name.ends_with(".deb") {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open .deb package: {e}"))?;
        Ok(())
    } else {
        Err(format!("Unsupported Linux installer: {lower_name}"))
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn launch_platform_installer(
    _path: &Path,
    _lower_name: &str,
    _silent: bool,
    _current_exe: Option<&Path>,
    _current_pid: u32,
    _home_dir: &Path,
    _daemon_pid: Option<u32>,
) -> Result<(), String> {
    Err("Self-update installer launch is only supported on desktop platforms".into())
}

fn apply_downloaded_update_blocking(
    app: &tauri::AppHandle,
    installer_path: String,
    silent: Option<bool>,
) -> Result<String, String> {
    let trimmed = installer_path.trim();
    if trimmed.is_empty() {
        return Err("installerPath is required".into());
    }
    let raw_path = PathBuf::from(trimmed);
    if !raw_path.is_file() {
        return Err(format!("Installer file not found: {trimmed}"));
    }

    let (home_dir, tracked_daemon_pid) = {
        let state = app.state::<DaemonState>();
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        (guard.home_dir.clone(), guard.daemon_pid)
    };

    // Security boundary: strictly require the canonical installer path to reside inside <home_dir>/updates/.
    let updates_dir = home_dir.join("updates");
    let canonical_updates = fs::canonicalize(&updates_dir).map_err(|e| {
        format!("Updates directory does not exist ({}): {e}", updates_dir.display())
    })?;
    let canonical_installer = fs::canonicalize(&raw_path)
        .map_err(|e| format!("Failed to canonicalize installer path: {e}"))?;
    if !canonical_installer.starts_with(&canonical_updates) {
        return Err(format!(
            "Refusing to launch installer outside {}",
            canonical_updates.display()
        ));
    }

    let lower = canonical_installer
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let allowed = lower.ends_with(".exe")
        || lower.ends_with(".msi")
        || lower.ends_with(".dmg")
        || lower.ends_with(".appimage")
        || lower.ends_with(".deb");
    if !allowed {
        return Err(
            "Unsupported installer format (expected .exe, .msi, .dmg, .AppImage, or .deb)".into(),
        );
    }

    let is_silent = silent.unwrap_or(true);
    let current_exe = std::env::current_exe().ok();
    let current_pid = std::process::id();
    let daemon_pid = tracked_daemon_pid.or_else(|| read_daemon_pid(&home_dir));

    stop_daemon(app);

    launch_platform_installer(
        &canonical_installer,
        &lower,
        is_silent,
        current_exe.as_deref(),
        current_pid,
        &home_dir,
        daemon_pid,
    )?;

    #[cfg(desktop)]
    {
        let app_handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            app_handle.exit(0);
        });
    }

    Ok(if is_silent {
        format!("Silent update started: {}", canonical_installer.display())
    } else {
        format!("Launched installer: {}", canonical_installer.display())
    })
}

#[tauri::command]
async fn apply_downloaded_update(
    app: tauri::AppHandle,
    installer_path: String,
    silent: Option<bool>,
) -> Result<String, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        apply_downloaded_update_blocking(&handle, installer_path, silent)
    })
    .await
    .map_err(|e| format!("Failed to launch update installer: {e}"))?
}

fn focus_main(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let default_port = env_var("DYNAMIC_PORT").and_then(|v| v.parse::<u16>().ok()).unwrap_or(5173);
    let channel = env_var("DYNAMIC_CHANNEL")
        .unwrap_or_else(|| if default_port == 5174 { "dev" } else { "stable" }.into());
    let home_dir = resolve_dynamic_home(&channel);
    let mode_config = load_mode_config(&home_dir, default_port);

    let mut context = tauri::generate_context!();
    hot_assets::install(&mut context, home_dir.clone());

    let daemon_state = DaemonState {
        inner: Mutex::new(DaemonInner {
            #[cfg(desktop)]
            child: None,
            daemon_pid: None,
            mode_config,
            home_dir,
            channel: channel.clone(),
            managed: false,
            running: false,
            last_error: None,
            generation: 0,
        }),
    };

    let mut builder = tauri::Builder::default()
        .manage(daemon_state)
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init());

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _, _| focus_main(app)))
            .plugin(tauri_plugin_updater::Builder::new().build());
    }

    let app = builder
        .invoke_handler(tauri::generate_handler![
            get_runtime_config,
            set_desktop_mode,
            restart_daemon,
            apply_downloaded_update
        ])
        .setup(move |app| {
            #[cfg(desktop)]
            if env_var("DYNAMIC_NO_DAEMON").as_deref() != Some("1") {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(err) = start_daemon(&handle, 5000) {
                        eprintln!("[dynamicode] Sidecar startup warning: {err}");
                    }
                });
            }

            if let Some(win) = app.get_webview_window("main") {
                if let Some(url) = env_var("DYNAMIC_HUB_URL").and_then(|raw| Url::parse(&raw).ok()) {
                    let _ = win.navigate(url);
                }
                if channel == "dev" {
                    let _ = win.set_title("Dynamicode (Dev)");
                }
            }

            #[cfg(desktop)]
            if env_var("DYNAMIC_NO_TRAY").as_deref() != Some("1") {
                let open = MenuItem::with_id(app, "open", "Open Dynamicode", true, None::<&str>)?;
                let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&open, &quit])?;
                let mut tray = TrayIconBuilder::new()
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, e| match e.id.as_ref() {
                        "open" => focus_main(app),
                        "quit" => {
                            stop_daemon(app);
                            app.exit(0);
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, e| {
                        if matches!(
                            e,
                            TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            }
                        ) {
                            focus_main(tray.app_handle());
                        }
                    });
                if let Some(icon) = app.default_window_icon() {
                    tray = tray.icon(icon.clone());
                }
                tray.build(app)?;
            }
            Ok(())
        })
        .build(context)
        .expect("error while building Dynamicode desktop shell");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            stop_daemon(app_handle);
        }
    });
}
