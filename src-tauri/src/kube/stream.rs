use std::sync::Arc;

use futures::io::AsyncBufReadExt;
use futures::StreamExt;
use http::Request;
use serde::Deserialize;
use tauri::ipc::Channel;
use tauri::State;

use super::request::absolute_uri;
use super::state::KubeState;
use super::{to_message, CommandResult};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PodRef {
    pub namespace: String,
    pub pod: String,
    #[serde(default)]
    pub container: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogOptions {
    #[serde(default = "yes")]
    pub follow: bool,
    #[serde(default)]
    pub tail_lines: Option<i64>,
    #[serde(default)]
    pub since_seconds: Option<i64>,
    #[serde(default)]
    pub previous: bool,
    #[serde(default)]
    pub timestamps: bool,
}

fn yes() -> bool {
    true
}

/// Opens a line-by-line stream and pushes it into a Tauri channel.
///
/// The channel is the native counterpart of the web version's SSE: same
/// granularity (one line, one message), same contract on the TypeScript side.
async fn pump(
    state: &KubeState,
    uri: String,
    accept: &str,
    channel: Channel<String>,
) -> CommandResult<()> {
    let client = state.client().await?;

    let request = Request::builder()
        .method(http::Method::GET)
        .uri(uri)
        .header(http::header::ACCEPT, accept)
        .body(Vec::new())
        .map_err(to_message)?;

    // kube-rs returns a `futures::io::AsyncBufRead`, not tokio's; and it does
    // not promise `Unpin`, hence pinning it on the heap.
    let reader = client.request_stream(request).await.map_err(to_message)?;
    let mut lines = Box::pin(reader).lines();

    while let Some(Ok(line)) = lines.next().await {
        if line.is_empty() {
            continue;
        }
        // A failed send means the frontend closed the channel: the task has no
        // recipient left, so it stops quietly.
        if channel.send(line).is_err() {
            break;
        }
    }

    Ok(())
}

fn spawn_stream(
    state: &Arc<KubeState>,
    uri: String,
    accept: String,
    channel: Channel<String>,
) -> String {
    let id = uuid::Uuid::new_v4().to_string();

    // The gate guarantees the task is registered before it starts: a stream
    // that fails immediately would otherwise remove itself from a table it is
    // not in yet, and then stay in it forever.
    let (gate, wait) = tokio::sync::oneshot::channel::<()>();

    let task_state = Arc::clone(state);
    let task_id = id.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let _ = wait.await;

        if let Err(message) = pump(&task_state, uri, &accept, channel.clone()).await {
            // The frontend expects watch JSON or log text; a Status object
            // speaks to it either way, and spares it a stream that stops with
            // no explanation.
            let _ = channel.send(
                serde_json::json!({
                    "type": "ERROR",
                    "object": { "code": 0, "reason": message }
                })
                .to_string(),
            );
        }

        task_state.forget_stream(&task_id);
    });

    state.register_stream(id.clone(), handle);
    let _ = gate.send(());

    id
}

#[tauri::command]
pub async fn k8s_watch_start(
    state: State<'_, Arc<KubeState>>,
    path: String,
    query: String,
    accept: String,
    on_event: Channel<String>,
) -> CommandResult<String> {
    let mut query = query;
    // `allowWatchBookmarks` is what allows resuming a watch after the app was
    // backgrounded without relisting the whole collection.
    for extra in ["watch=true", "allowWatchBookmarks=true"] {
        if !query.is_empty() {
            query.push('&');
        }
        query.push_str(extra);
    }

    Ok(spawn_stream(
        &state,
        absolute_uri(&path, &query),
        accept,
        on_event,
    ))
}

#[tauri::command]
pub async fn k8s_logs_start(
    state: State<'_, Arc<KubeState>>,
    pod_ref: PodRef,
    opts: LogOptions,
    on_line: Channel<String>,
) -> CommandResult<String> {
    let mut query = format!("follow={}&timestamps={}", opts.follow, opts.timestamps);
    if let Some(tail) = opts.tail_lines {
        query.push_str(&format!("&tailLines={tail}"));
    }
    if let Some(since) = opts.since_seconds {
        query.push_str(&format!("&sinceSeconds={since}"));
    }
    if opts.previous {
        query.push_str("&previous=true");
    }
    if let Some(container) = &pod_ref.container {
        query.push_str(&format!("&container={container}"));
    }

    let path = format!(
        "api/v1/namespaces/{}/pods/{}/log",
        pod_ref.namespace, pod_ref.pod
    );

    // Not `text/plain`: the apiserver content-negotiates `pods/log` against its
    // own media type list and answers 406 NotAcceptable. kubectl sends `*/*`.
    Ok(spawn_stream(
        &state,
        absolute_uri(&path, &query),
        "*/*".to_string(),
        on_line,
    ))
}

#[tauri::command]
pub async fn k8s_stream_stop(state: State<'_, Arc<KubeState>>, id: String) -> CommandResult<()> {
    state.stop_stream(&id);
    Ok(())
}
