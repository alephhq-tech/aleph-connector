mod agent_pack;
mod agents;
mod bridge;
mod identity;
mod install;
mod mcp_config;
mod runtime;
mod update_package;
mod updates;

use agents::DetectedAgent;
use tauri::Manager;
use updates::{IntegrationStatus, UpdateCheck};

#[tauri::command]
fn detect_agents() -> Vec<DetectedAgent> {
    agents::detect_all()
}

#[tauri::command]
fn write_mcp_config(
    kind: String,
    config_path: String,
    mcp_url: String,
    stdio_exe: Option<String>,
) -> Result<String, String> {
    mcp_config::write_mcp_config(&kind, &config_path, &mcp_url, stdio_exe.as_deref())
}

/// Deploy AGENTS.md + skills into agent client directories (after MCP config is written).
#[tauri::command]
fn install_agent_pack(kinds: Vec<String>) -> Result<Vec<agent_pack::PackInstallResult>, String> {
    agent_pack::install_pack_for_kinds(&kinds)
}

#[tauri::command]
async fn install_autocad(
    device_gateway_url: String,
    device_id: Option<String>,
    device_token: Option<String>,
    token_expires_at: Option<i64>,
) -> Result<(bool, String), String> {
    let credentials = match (device_id, device_token) {
        (Some(device_id), Some(device_token))
            if !device_id.trim().is_empty() && !device_token.trim().is_empty() =>
        {
            Some(install::InstallCredentials {
                device_id,
                device_token,
                token_expires_at,
            })
        }
        _ => None,
    };
    // PowerShell install can take minutes — never block the UI/IPC thread.
    tauri::async_runtime::spawn_blocking(move || {
        install::install_autocad(&device_gateway_url, credentials)
    })
    .await
    .map_err(|e| format!("install task join failed: {e}"))?
}

#[tauri::command]
async fn uninstall_autocad() -> Result<(bool, String), String> {
    tauri::async_runtime::spawn_blocking(updates::uninstall_autocad)
        .await
        .map_err(|e| format!("uninstall task join failed: {e}"))?
}

#[tauri::command]
fn integration_status() -> IntegrationStatus {
    updates::integration_status()
}

#[tauri::command]
async fn check_updates() -> Result<UpdateCheck, String> {
    tauri::async_runtime::spawn_blocking(updates::check_updates)
        .await
        .map_err(|e| format!("update check join failed: {e}"))?
}

#[tauri::command]
async fn apply_update() -> Result<(), String> {
    let installer = tauri::async_runtime::spawn_blocking(updates::prepare_update)
        .await
        .map_err(|e| format!("update task join failed: {e}"))??;
    updates::launch_installer(&installer)
}

#[tauri::command]
fn stdio_exe(app: tauri::AppHandle) -> Result<String, String> {
    let resource_dir = app.path().resource_dir().ok();
    runtime::resolve_stdio_exe(resource_dir.as_deref()).map(|p| p.to_string_lossy().into())
}

#[tauri::command]
fn package_root() -> String {
    install::resource_dir_hint()
}

async fn start_runtime_task(
    resource_dir: Option<std::path::PathBuf>,
    port: Option<u16>,
) -> Result<runtime::RuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || runtime::start(resource_dir.as_deref(), port))
        .await
        .map_err(|e| format!("runtime start task join failed: {e}"))?
}

#[tauri::command]
async fn start_runtime(
    app: tauri::AppHandle,
    port: Option<u16>,
) -> Result<runtime::RuntimeStatus, String> {
    let resource_dir = app.path().resource_dir().ok();
    start_runtime_task(resource_dir, port).await
}

/// Ensure the installed Bridge is running (called once per launch by the frontend).
/// Never fails hard — returns a BridgeLaunchStatus the UI can show.
#[tauri::command]
async fn ensure_bridge_running() -> Result<bridge::BridgeLaunchStatus, String> {
    tauri::async_runtime::spawn_blocking(bridge::ensure_bridge_running)
        .await
        .map_err(|e| format!("bridge start task join failed: {e}"))
}

/// Whether AutoCAD is open / Bridge is running — call before install, repair, or uninstall.
#[tauri::command]
async fn install_preflight() -> Result<bridge::InstallPreflight, String> {
    tauri::async_runtime::spawn_blocking(bridge::install_preflight)
        .await
        .map_err(|e| format!("install preflight join failed: {e}"))
}

#[tauri::command]
async fn stop_runtime() -> Result<runtime::RuntimeStatus, String> {
    tauri::async_runtime::spawn_blocking(runtime::stop)
        .await
        .map_err(|e| format!("runtime stop task join failed: {e}"))?
}

#[tauri::command]
fn runtime_status() -> runtime::RuntimeStatus {
    runtime::status()
}

#[tauri::command]
fn hide_to_tray(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn default_urls() -> String {
    std::env::var("ALEPH_MCP_URL").unwrap_or_else(|_| runtime::mcp_url(runtime::DEFAULT_PORT))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // Must be first so deep-link argv from a second process is forwarded here.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_focus();
                let _ = win.unminimize();
                let _ = win.show();
            }
        }));

        // Intercept close button to hide to tray (background running like ChatGPT/Claude)
        builder = builder.on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        });
    }

    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            #[cfg(desktop)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let handle = app.handle().clone();
                // Dev builds: register scheme so browser "Open Aleph Connector" hits this process.
                #[cfg(any(windows, target_os = "linux"))]
                {
                    let _ = app.deep_link().register_all();
                }
                // Frontend listens via @tauri-apps/plugin-deep-link (onOpenUrl / getCurrent).
                // Focus when a deep link arrives while already running.
                app.deep_link().on_open_url(move |_event| {
                    if let Some(win) = handle.get_webview_window("main") {
                        let _ = win.set_focus();
                        let _ = win.unminimize();
                        let _ = win.show();
                    }
                });

                // System Tray Icon & Context Menu (like ChatGPT and Claude desktop apps)
                let show_item = tauri::menu::MenuItem::with_id(app, "show", "Open Aleph Connector", true, None::<&str>)?;
                let sep1 = tauri::menu::PredefinedMenuItem::separator(app)?;
                let hide_item = tauri::menu::MenuItem::with_id(app, "hide", "Hide to Tray", true, None::<&str>)?;
                let sep2 = tauri::menu::PredefinedMenuItem::separator(app)?;
                let quit_item = tauri::menu::MenuItem::with_id(app, "quit", "Quit Aleph Connector", true, None::<&str>)?;

                let menu = tauri::menu::Menu::with_items(app, &[&show_item, &sep1, &hide_item, &sep2, &quit_item])?;

                let mut tray_builder = tauri::tray::TrayIconBuilder::with_id("main-tray")
                    .tooltip("Aleph Connector — AutoCAD AI Bridge")
                    .menu(&menu)
                    .show_menu_on_left_click(false);

                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                }

                let _tray = tray_builder
                    .on_tray_icon_event(|tray, event| {
                        if let tauri::tray::TrayIconEvent::Click {
                            button: tauri::tray::MouseButton::Left,
                            button_state: tauri::tray::MouseButtonState::Up,
                            ..
                        } = event {
                            let app = tray.app_handle();
                            if let Some(win) = app.get_webview_window("main") {
                                if win.is_visible().unwrap_or(false) && !win.is_minimized().unwrap_or(false) {
                                    let _ = win.hide();
                                } else {
                                    let _ = win.show();
                                    let _ = win.unminimize();
                                    let _ = win.set_focus();
                                }
                            }
                        }
                    })
                    .on_menu_event(|app, event| {
                        match event.id.as_ref() {
                            "show" => {
                                if let Some(win) = app.get_webview_window("main") {
                                    let _ = win.show();
                                    let _ = win.unminimize();
                                    let _ = win.set_focus();
                                }
                            }
                            "hide" => {
                                if let Some(win) = app.get_webview_window("main") {
                                    let _ = win.hide();
                                }
                            }
                            "quit" => {
                                app.exit(0);
                            }
                            _ => {}
                        }
                    })
                    .build(app)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            detect_agents,
            write_mcp_config,
            install_agent_pack,
            install_autocad,
            uninstall_autocad,
            integration_status,
            check_updates,
            apply_update,
            package_root,
            stdio_exe,
            start_runtime,
            stop_runtime,
            ensure_bridge_running,
            install_preflight,
            runtime_status,
            default_urls,
            hide_to_tray
        ])
        .build(tauri::generate_context!())
        .expect("error while building Aleph Connector")
        .run(|_app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let _ = runtime::stop();
            }
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn start_runtime_task_runs_without_nested_block_on() {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let result = tauri::async_runtime::block_on(async move {
            tauri::async_runtime::spawn(super::start_runtime_task(None, Some(port)))
                .await
                .unwrap()
        });
        assert!(result.is_err());
    }
}
