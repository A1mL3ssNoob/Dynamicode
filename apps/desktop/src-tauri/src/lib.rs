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

struct DaemonInner {
    #[cfg(desktop)]
    child: Option<CommandChild>,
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

fn check_local_health(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));
    let req = format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 256];
    let Ok(n) = stream.read(&mut buf) else {
        return false;
    };
    let resp = String::from_utf8_lossy(&buf[..n]);
    resp.starts_with("HTTP/1.1 200") || resp.starts_with("HTTP/1.0 200")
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
    let (should_probe, port) = {
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        (guard.mode_config.mode == "standalone" && !guard.running, guard.mode_config.port)
    };
    if should_probe && check_local_health(port) {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.running = true;
        guard.last_error = None;
        return build_runtime_config(&guard);
    }
    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    build_runtime_config(&guard)
}

fn stop_daemon(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<DaemonState>() else {
        return;
    };
    #[cfg(desktop)]
    let old_child = {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.generation = guard.generation.wrapping_add(1);
        guard.managed = false;
        guard.running = false;
        guard.child.take()
    };
    #[cfg(desktop)]
    if let Some(child) = old_child {
        let _ = child.kill();
    }
}

#[cfg(desktop)]
fn spawn_sidecar(app: &tauri::AppHandle, args: Vec<String>) -> Result<u64, String> {
    let cmd = app
        .shell()
        .sidecar("dynamicode-daemon")
        .map_err(|e| format!("Bundled dynamicode-daemon sidecar unavailable: {e}"))?;
    let (mut rx, child) = cmd
        .args(args)
        .spawn()
        .map_err(|e| format!("Failed to spawn dynamicode-daemon: {e}"))?;

    let state = app.state::<DaemonState>();
    let run_id = {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.generation = guard.generation.wrapping_add(1);
        guard.child = Some(child);
        guard.managed = true;
        guard.running = true;
        guard.last_error = None;
        guard.generation
    };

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
                            g.managed = false;
                            g.running = false;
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

    if cfg.mode == "standalone" {
        if check_local_health(cfg.port) {
            let state = app.state::<DaemonState>();
            let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.managed = false;
            guard.running = true;
            guard.last_error = None;
            return Ok(());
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
            channel,
        ];
        if !cfg.worker_token.trim().is_empty() {
            args.push("--token".into());
            args.push(cfg.worker_token.trim().to_string());
        }
        let run_id = match spawn_sidecar(app, args) {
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
            if check_local_health(cfg.port) {
                let state = app.state::<DaemonState>();
                let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                if guard.generation == run_id {
                    guard.running = true;
                    guard.last_error = None;
                }
                return Ok(());
            }
            let exited = {
                let state = app.state::<DaemonState>();
                let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.generation != run_id || !guard.running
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
        if let Err(err) = spawn_sidecar(app, args) {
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
    let is_msi_ps = if is_msi { "$true" } else { "$false" };

    // UTF-8 BOM ensures Windows PowerShell 5.1 decodes Unicode / non-ASCII paths cleanly.
    let script = format!(
        "\u{FEFF}$ErrorActionPreference = 'SilentlyContinue'\r\n\
$parentPid = {current_pid}\r\n\
$installer = '{installer_ps}'\r\n\
$currentExe = '{current_exe_ps}'\r\n\
$isMsi = {is_msi_ps}\r\n\
$scriptPath = $MyInvocation.MyCommand.Path\r\n\
for ($i = 0; $i -lt 100; $i++) {{\r\n\
  if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) {{ break }}\r\n\
  Start-Sleep -Milliseconds 200\r\n\
}}\r\n\
Get-Process | Where-Object {{ $_.ProcessName -like 'dynamicode-daemon*' }} | Stop-Process -Force -ErrorAction SilentlyContinue\r\n\
Start-Sleep -Milliseconds 300\r\n\
if ($isMsi) {{\r\n\
  Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', $installer, '/qn', '/norestart') -Wait -WindowStyle Hidden\r\n\
}} else {{\r\n\
  Start-Process -FilePath $installer -ArgumentList '/S' -Wait -WindowStyle Hidden\r\n\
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

    let script = r#"
pid="$1"; dmg="$2"; target_app="$3"; mnt="$4"
i=0
while [ "$i" -lt 100 ] && kill -0 "$pid" 2>/dev/null; do
  sleep 0.2
  i=$((i + 1))
done
mkdir -p "$mnt"
if hdiutil attach -nobrowse -quiet -mountpoint "$mnt" "$dmg"; then
  src_app="$(find "$mnt" -maxdepth 2 -name '*.app' -print -quit)"
  if [ -n "$src_app" ]; then
    rm -rf "$target_app"
    cp -R "$src_app" "$target_app"
  fi
  hdiutil detach -quiet "$mnt" || true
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
                let script = r#"
pid="$1"; src="$2"; dst="$3"
i=0
while [ "$i" -lt 100 ] && kill -0 "$pid" 2>/dev/null; do
  sleep 0.2
  i=$((i + 1))
done
cp -f "$src" "$dst" && chmod +x "$dst" && "$dst" >/dev/null 2>&1 &
"#;
                std::process::Command::new("/bin/sh")
                    .arg("-c")
                    .arg(script)
                    .arg("--")
                    .arg(current_pid.to_string())
                    .arg(path)
                    .arg(target_appimage)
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
) -> Result<(), String> {
    Err("Self-update installer launch is only supported on desktop platforms".into())
}

#[tauri::command]
fn apply_downloaded_update(
    app: tauri::AppHandle,
    installer_path: String,
    silent: Option<bool>,
) -> Result<String, String> {
    let trimmed = installer_path.trim();
    if trimmed.is_empty() {
        return Err("installerPath is required".into());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_file() {
        return Err(format!("Installer file not found: {trimmed}"));
    }

    let lower = path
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

    stop_daemon(&app);
    std::thread::sleep(Duration::from_millis(250));

    launch_platform_installer(&path, &lower, is_silent, current_exe.as_deref(), current_pid)?;

    #[cfg(desktop)]
    {
        let app_handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            app_handle.exit(0);
        });
    }

    Ok(if is_silent {
        format!("Silent update started: {}", path.display())
    } else {
        format!("Launched installer: {}", path.display())
    })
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
    let channel = env_var("DYNAMIC_CHANNEL").unwrap_or_else(|| if default_port == 5174 { "dev" } else { "stable" }.into());
    let home_dir = resolve_dynamic_home(&channel);
    let mode_config = load_mode_config(&home_dir, default_port);

    let daemon_state = DaemonState {
        inner: Mutex::new(DaemonInner {
            #[cfg(desktop)]
            child: None,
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
                if let Err(err) = start_daemon(&handle, 2000) {
                    eprintln!("[dynamicode] Sidecar startup warning: {err}");
                }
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
        .build(tauri::generate_context!())
        .expect("error while building Dynamicode desktop shell");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            stop_daemon(app_handle);
        }
    });
}
