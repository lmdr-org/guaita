mod chrome;
mod kube;

use std::sync::Arc;

use kube::state::KubeState;
use tauri::Manager;

/// Entry point shared by the desktop binary and the mobile launcher.
///
/// On Android and iOS the application is not started by `main()`: the system
/// loads the library and calls this function. Hence the `main.rs` / `lib.rs`
/// split, which is not a matter of style.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Installed explicitly rather than relied upon implicitly.
    //
    // rustls compiled without a crypto provider does not fail to build — it
    // panics on the first TLS handshake, deep inside an async command, where
    // the panic never reaches the webview: the invoke promise simply never
    // settles and the interface waits forever. Doing it here means the
    // requirement is stated at the entry point instead of hiding in a Cargo
    // feature that a later edit can drop without any visible consequence.
    let _ = rustls::crypto::ring::default_provider().install_default();

    tauri::Builder::default()
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(Arc::new(KubeState::default()))
        .manage(Arc::new(kube::exec::ExecRegistry::default()))
        .setup(|app| {
            // Reload the imported kubeconfig off the startup critical path:
            // the window opens without waiting on the disk.
            let handle = app.handle().clone();
            let state = app.state::<Arc<KubeState>>().inner().clone();
            tauri::async_runtime::spawn(async move {
                kube::config::restore(&handle, &state).await;
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            chrome::set_native_theme,
            kube::config::kube_contexts,
            kube::config::kube_current_context,
            kube::config::kube_use_context,
            kube::config::kube_import_config,
            kube::config::kube_forget_config,
            kube::exec::k8s_exec_start,
            kube::exec::k8s_exec_write,
            kube::exec::k8s_exec_resize,
            kube::exec::k8s_exec_stop,
            kube::request::k8s_request,
            kube::stream::k8s_watch_start,
            kube::stream::k8s_logs_start,
            kube::stream::k8s_stream_stop,
        ])
        .run(tauri::generate_context!())
        .expect("failed to start the Tauri application");
}
