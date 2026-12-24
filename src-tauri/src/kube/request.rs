use http::{Method, Request};
use kube::client::Body;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

use tauri::State;

use super::state::KubeState;
use super::{to_message, CommandResult};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawRequest {
    pub method: String,
    /// Path relative to the apiserver root, without a leading slash:
    /// `api/v1/namespaces/default/pods`.
    pub path: String,
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub accept: Option<String>,
    #[serde(default)]
    pub content_type: Option<String>,
}

#[derive(Serialize)]
pub struct RawResponse {
    pub status: u16,
    pub body: String,
}

/// Absolute path handed to the kube-rs client. The cluster root is prepended
/// by the kube-rs service stack, so we only supply the path.
pub fn absolute_uri(path: &str, query: &str) -> String {
    let path = path.trim_start_matches('/');
    if query.is_empty() {
        format!("/{path}")
    } else {
        format!("/{path}?{}", query.trim_start_matches('?'))
    }
}

/// Raw request to the apiserver.
///
/// A single command covers list, get, apply, patch, delete, discovery and
/// permission reviews. The exact counterpart of the web version's
/// `/api/k8s/[...path]` proxy: knowledge of the Kubernetes model stays in
/// TypeScript, shared between both targets, and adding a feature does not mean
/// recompiling Rust for four ABIs.
///
/// The HTTP status is returned as-is rather than converted into an error: it
/// is what lets the frontend tell 401, 403, 409 and 410 apart and react to
/// each differently.
#[tauri::command]
pub async fn k8s_request(
    state: State<'_, Arc<KubeState>>,
    req: RawRequest,
) -> CommandResult<RawResponse> {
    let client = state.client().await?;

    let method = Method::from_bytes(req.method.as_bytes())
        .map_err(|_| format!("invalid HTTP method: {}", req.method))?;

    let mut builder = Request::builder()
        .method(method)
        .uri(absolute_uri(&req.path, &req.query))
        .header(
            http::header::ACCEPT,
            req.accept.as_deref().unwrap_or("application/json"),
        );

    if let Some(content_type) = &req.content_type {
        builder = builder.header(http::header::CONTENT_TYPE, content_type);
    }

    let payload = req.body.unwrap_or_default().into_bytes();
    let request = builder.body(Body::from(payload)).map_err(to_message)?;

    let response = client.send(request).await.map_err(to_message)?;
    let status = response.status().as_u16();
    let bytes = response
        .into_body()
        .collect_bytes()
        .await
        .map_err(to_message)?;

    Ok(RawResponse {
        status,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::absolute_uri;

    #[test]
    fn prefixes_a_slash_and_keeps_the_path() {
        assert_eq!(absolute_uri("api/v1/pods", ""), "/api/v1/pods");
        assert_eq!(absolute_uri("/api/v1/pods", ""), "/api/v1/pods");
    }

    #[test]
    fn appends_the_query_without_doubling_the_separator() {
        assert_eq!(
            absolute_uri("api/v1/pods", "limit=10"),
            "/api/v1/pods?limit=10"
        );
        assert_eq!(
            absolute_uri("api/v1/pods", "?limit=10"),
            "/api/v1/pods?limit=10"
        );
    }
}
