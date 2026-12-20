use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, Url,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeConfig {
    pub hub_url: String,
    pub port: u16,
    pub home_dir: String,
    pub channel: String,
    pub version: String,
}

fn env_var(key: &str) -> Option<String> {
    std::env::var(key).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn resolve_runtime_config() -> RuntimeConfig {
    let port = env_var("DYNAMIC_PORT").and_then(|v| v.parse::<u16>().ok()).unwrap_or(5173);
    let channel = env_var("DYNAMIC_CHANNEL").unwrap_or_else(|| if port == 5174 { "dev" } else { "stable" }.into());
    let home_dir = env_var("DYNAMIC_HOME")
        .unwrap_or_else(|| if channel == "dev" { "~/.dynamic-dev" } else { "~/.dynamic" }.into());
    let hub_url = env_var("DYNAMIC_HUB_URL").unwrap_or_else(|| format!("http://127.0.0.1:{port}"));
    RuntimeConfig { hub_url, port, home_dir, channel, version: env!("CARGO_PKG_VERSION").into() }
}

#[tauri::command]
fn get_runtime_config() -> RuntimeConfig { resolve_runtime_config() }

fn focus_main(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config = resolve_runtime_config();
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init());

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _, _| focus_main(app)))
            .plugin(tauri_plugin_updater::Builder::new().build());
    }

    builder
        .invoke_handler(tauri::generate_handler![get_runtime_config])
        .setup(move |app| {
            if let Some(win) = app.get_webview_window("main") {
                if let Some(url) = env_var("DYNAMIC_HUB_URL").and_then(|raw| Url::parse(&raw).ok()) {
                    let _ = win.navigate(url);
                }
                if config.channel == "dev" { let _ = win.set_title("Dynamic ADE (Dev)"); }
            }
            #[cfg(desktop)]
            if env_var("DYNAMIC_NO_TRAY").as_deref() != Some("1") {
                let open = MenuItem::with_id(app, "open", "Open Dynamic ADE", true, None::<&str>)?;
                let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&open, &quit])?;
                let mut tray = TrayIconBuilder::new()
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, e| match e.id.as_ref() {
                        "open" => focus_main(app),
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, e| {
                        if matches!(e, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                            focus_main(tray.app_handle());
                        }
                    });
                if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
                tray.build(app)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Dynamic ADE desktop shell");
}
