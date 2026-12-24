use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures::SinkExt;
use k8s_openapi::api::core::v1::Pod;
use kube::api::{Api, AttachParams, TerminalSize};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::state::KubeState;
use super::CommandResult;

/// `kubectl exec`, natively.
///
/// The web build relays the apiserver's channel protocol byte for byte through
/// a WebSocket proxy. Here there is no proxy to write: kube-rs already speaks
/// the protocol, so the session is opened directly and only the decoded bytes
/// cross into the webview.
///
/// Input travels through a channel rather than a stored handle. `AttachedProcess`
/// hands out `stdin` as an anonymous writer, and one task owning it is simpler
/// than naming that type well enough to keep it in a map — it also serialises
/// writes for free, which matters when a keystroke and a resize arrive together.

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecRequest {
    pub namespace: String,
    pub pod: String,
    #[serde(default)]
    pub container: Option<String>,
    pub command: Vec<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", tag = "kind", content = "text")]
pub enum ExecFrame {
    /// Terminal output, already decoded.
    Data(String),
    /// The session could not start, or died mid-way.
    Error(String),
    /// The remote process is gone; the terminal should say so and stop.
    Exit(String),
}

enum Input {
    Data(Vec<u8>),
    Resize(u16, u16),
}

/// Live sessions, keyed by the id handed back to the frontend.
#[derive(Default)]
pub struct ExecRegistry {
    sessions: Mutex<HashMap<String, tokio::sync::mpsc::UnboundedSender<Input>>>,
}

impl ExecRegistry {
    fn insert(&self, id: String, tx: tokio::sync::mpsc::UnboundedSender<Input>) {
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(id, tx);
        }
    }

    fn get(&self, id: &str) -> Option<tokio::sync::mpsc::UnboundedSender<Input>> {
        self.sessions.lock().ok()?.get(id).cloned()
    }

    fn remove(&self, id: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            map.remove(id);
        }
    }
}

async fn run(
    state: Arc<KubeState>,
    registry: Arc<ExecRegistry>,
    id: String,
    req: ExecRequest,
    channel: Channel<ExecFrame>,
    mut rx: tokio::sync::mpsc::UnboundedReceiver<Input>,
) {
    let client = match state.client().await {
        Ok(client) => client,
        Err(message) => {
            let _ = channel.send(ExecFrame::Error(message));
            registry.remove(&id);
            return;
        }
    };

    let pods: Api<Pod> = Api::namespaced(client, &req.namespace);

    let mut params = AttachParams::interactive_tty();
    if let Some(container) = req.container.as_deref() {
        params = params.container(container);
    }

    let mut process = match pods.exec(&req.pod, req.command.clone(), &params).await {
        Ok(process) => process,
        Err(e) => {
            // Carries the apiserver's own words: a 403 from RBAC and a 404 for a
            // pod that has moved need different reactions from the person.
            let _ = channel.send(ExecFrame::Error(format!("{e}")));
            registry.remove(&id);
            return;
        }
    };

    // With a TTY the apiserver folds stderr into stdout, so there is one stream
    // to read and `stderr()` is None by construction.
    let Some(mut stdout) = process.stdout() else {
        let _ = channel.send(ExecFrame::Error("the session exposes no output".into()));
        registry.remove(&id);
        return;
    };
    let Some(mut stdin) = process.stdin() else {
        let _ = channel.send(ExecFrame::Error("the session accepts no input".into()));
        registry.remove(&id);
        return;
    };
    let mut sizes = process.terminal_size();

    let mut buffer = [0u8; 8192];
    loop {
        tokio::select! {
            read = stdout.read(&mut buffer) => match read {
                Ok(0) => break,
                Ok(n) => {
                    // Lossy on purpose: a read can land mid-codepoint, and a
                    // terminal that stops on a split character is worse than one
                    // that shows a replacement glyph for an instant.
                    let text = String::from_utf8_lossy(&buffer[..n]).into_owned();
                    if channel.send(ExecFrame::Data(text)).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = channel.send(ExecFrame::Error(format!("{e}")));
                    break;
                }
            },

            input = rx.recv() => match input {
                Some(Input::Data(bytes)) => {
                    if stdin.write_all(&bytes).await.is_err() {
                        break;
                    }
                    let _ = stdin.flush().await;
                }
                Some(Input::Resize(cols, rows)) => {
                    if let Some(sizes) = sizes.as_mut() {
                        let _ = sizes
                            .send(TerminalSize { width: cols, height: rows })
                            .await;
                    }
                }
                // Every sender dropped: the frontend closed the session.
                None => break,
            },
        }
    }

    registry.remove(&id);
    let _ = channel.send(ExecFrame::Exit("session closed".into()));
    let _ = process.join().await;
}

#[tauri::command]
pub async fn k8s_exec_start(
    state: State<'_, Arc<KubeState>>,
    registry: State<'_, Arc<ExecRegistry>>,
    req: ExecRequest,
    on_frame: Channel<ExecFrame>,
) -> CommandResult<String> {
    if req.command.is_empty() {
        return Err("no command".into());
    }

    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();

    // Registered before the task starts: a session that fails on its first line
    // would otherwise try to remove itself from a table it is not in yet.
    registry.insert(id.clone(), tx);

    let task_state = Arc::clone(&state);
    let task_registry = Arc::clone(&registry);
    let task_id = id.clone();
    tauri::async_runtime::spawn(async move {
        run(task_state, task_registry, task_id, req, on_frame, rx).await;
    });

    Ok(id)
}

#[tauri::command]
pub async fn k8s_exec_write(
    registry: State<'_, Arc<ExecRegistry>>,
    id: String,
    data: String,
) -> CommandResult<()> {
    let Some(tx) = registry.get(&id) else {
        return Err("unknown session".into());
    };
    tx.send(Input::Data(data.into_bytes()))
        .map_err(|_| "session closed".to_string())
}

#[tauri::command]
pub async fn k8s_exec_resize(
    registry: State<'_, Arc<ExecRegistry>>,
    id: String,
    cols: u16,
    rows: u16,
) -> CommandResult<()> {
    let Some(tx) = registry.get(&id) else {
        // A resize racing the close is ordinary, not an error worth surfacing.
        return Ok(());
    };
    let _ = tx.send(Input::Resize(cols, rows));
    Ok(())
}

#[tauri::command]
pub async fn k8s_exec_stop(
    registry: State<'_, Arc<ExecRegistry>>,
    id: String,
) -> CommandResult<()> {
    // Dropping the sender ends the task's `select!`, which closes the session.
    registry.remove(&id);
    Ok(())
}
