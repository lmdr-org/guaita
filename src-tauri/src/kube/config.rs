use std::path::PathBuf;

use kube::config::Kubeconfig;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use super::state::KubeState;
use super::{to_message, CommandResult};

const STORE_FILE: &str = "kubeconfig.json";

#[derive(Serialize, Deserialize, Default)]
struct StoredConfig {
    /// The full kubeconfig, in YAML, exactly as the user imported it.
    kubeconfig: String,
    context: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextInfo {
    pub name: String,
    pub cluster: String,
    pub user: String,
    pub namespace: Option<String>,
    /// Address this context will dial. Worth surfacing: on a phone the usual
    /// failure is not a bad credential but a LAN address that is simply not
    /// routable from wherever the handset currently is.
    pub server: Option<String>,
}

fn store_path(app: &AppHandle) -> CommandResult<PathBuf> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("data directory not found: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(to_message)?;
    Ok(dir.join(STORE_FILE))
}

/// Writes the imported kubeconfig into the application's private directory.
///
/// A deliberate choice: a file rather than a system keychain.
///
/// On Android and iOS an application's data directory is isolated from other
/// applications and encrypted at rest by the OS — the same protection a
/// keychain gives, with no extra dependency. That holds only while the file
/// stays on the phone, so the Android manifest turns backups off and
/// `data_extraction_rules.xml` leaves it out of the copy to a new phone.
///
/// On desktop this path only ever holds an explicitly imported kubeconfig. The
/// default mode stores nothing: the application reads `~/.kube/config`, the
/// file the user already manages. That is what keeps the break-glass path
/// usable on the day the cluster — and therefore SSO — is down.
fn write_store(app: &AppHandle, stored: &StoredConfig) -> CommandResult<()> {
    let path = store_path(app)?;
    let data = serde_json::to_vec_pretty(stored).map_err(to_message)?;
    std::fs::write(&path, data).map_err(to_message)?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
            .map_err(to_message)?;
    }

    Ok(())
}

fn read_store(app: &AppHandle) -> Option<StoredConfig> {
    let path = store_path(app).ok()?;
    let data = std::fs::read(path).ok()?;
    serde_json::from_slice(&data).ok()
}

/// Reloads the persisted kubeconfig at startup. Silent on failure: the
/// application must open even with corrupted storage, asking for a fresh
/// import if need be.
pub async fn restore(app: &AppHandle, state: &KubeState) {
    let Some(stored) = read_store(app) else {
        return;
    };
    let Ok(kubeconfig) = Kubeconfig::from_yaml(&stored.kubeconfig) else {
        return;
    };
    state.set_kubeconfig(kubeconfig, stored.context).await;
}

fn contexts_of(kubeconfig: &Kubeconfig) -> Vec<ContextInfo> {
    kubeconfig
        .contexts
        .iter()
        .filter_map(|named| {
            let context = named.context.as_ref()?;
            let server = kubeconfig
                .clusters
                .iter()
                .find(|c| c.name == context.cluster)
                .and_then(|c| c.cluster.as_ref())
                .and_then(|c| c.server.clone());

            Some(ContextInfo {
                name: named.name.clone(),
                cluster: context.cluster.clone(),
                user: context.user.clone().unwrap_or_default(),
                namespace: context.namespace.clone(),
                server,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn kube_contexts(state: State<'_, Arc<KubeState>>) -> CommandResult<Vec<ContextInfo>> {
    if let Some(kubeconfig) = state.kubeconfig().await {
        return Ok(contexts_of(&kubeconfig));
    }
    // Nothing imported: show what the system already exposes.
    match Kubeconfig::read() {
        Ok(kubeconfig) => Ok(contexts_of(&kubeconfig)),
        Err(_) => Ok(Vec::new()),
    }
}

#[tauri::command]
pub async fn kube_current_context(
    state: State<'_, Arc<KubeState>>,
) -> CommandResult<Option<String>> {
    if let Some(context) = state.context().await {
        return Ok(Some(context));
    }
    Ok(Kubeconfig::read().ok().and_then(|k| k.current_context))
}

#[tauri::command]
pub async fn kube_use_context(
    app: AppHandle,
    state: State<'_, Arc<KubeState>>,
    name: String,
) -> CommandResult<()> {
    state.set_context(name.clone()).await;

    // The choice is only persisted if a kubeconfig belongs to us. With no
    // import there is no file of ours, and we do not write into the user's:
    // `~/.kube/config` stays theirs.
    if let Some(mut stored) = read_store(&app) {
        stored.context = Some(name);
        write_store(&app, &stored)?;
    }

    Ok(())
}

#[tauri::command]
pub async fn kube_import_config(
    app: AppHandle,
    state: State<'_, Arc<KubeState>>,
    contents: String,
) -> CommandResult<Vec<ContextInfo>> {
    let kubeconfig =
        Kubeconfig::from_yaml(&contents).map_err(|e| format!("unreadable kubeconfig: {e}"))?;

    if kubeconfig.contexts.is_empty() {
        return Err("this kubeconfig declares no context".into());
    }

    let context = kubeconfig.current_context.clone();
    let infos = contexts_of(&kubeconfig);

    write_store(
        &app,
        &StoredConfig {
            kubeconfig: contents,
            context: context.clone(),
        },
    )?;
    state.set_kubeconfig(kubeconfig, context).await;

    Ok(infos)
}

/// Clears the stored kubeconfig. The application falls back to system
/// discovery on the next call.
#[tauri::command]
pub async fn kube_forget_config(
    app: AppHandle,
    state: State<'_, Arc<KubeState>>,
) -> CommandResult<()> {
    if let Ok(path) = store_path(&app) {
        let _ = std::fs::remove_file(path);
    }
    state.clear().await;
    Ok(())
}
