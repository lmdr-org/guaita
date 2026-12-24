use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use kube::config::{KubeConfigOptions, Kubeconfig};
use kube::{Client, Config};
use tauri::async_runtime::JoinHandle;
use tokio::sync::Mutex;

use super::CommandResult;

#[derive(Default)]
pub struct KubeState {
    inner: Mutex<Inner>,
    // Synchronous lock: registering and stopping a stream never awaits, and
    // making it synchronous lets us register a task before it starts —
    // otherwise a very short task removes itself from the table before it was
    // ever inserted, and then stays there forever.
    streams: std::sync::Mutex<HashMap<String, JoinHandle<()>>>,
}

#[derive(Default)]
struct Inner {
    kubeconfig: Option<Arc<Kubeconfig>>,
    context: Option<String>,
    /// Client built lazily and reused: every construction redoes the TLS
    /// handshake and re-reads the certificates.
    client: Option<Client>,
}

impl KubeState {
    /// Replaces the active kubeconfig. Invalidates the cached client.
    pub async fn set_kubeconfig(&self, kubeconfig: Kubeconfig, context: Option<String>) {
        let mut inner = self.inner.lock().await;
        inner.context = context.or_else(|| kubeconfig.current_context.clone());
        inner.kubeconfig = Some(Arc::new(kubeconfig));
        inner.client = None;
    }

    pub async fn kubeconfig(&self) -> Option<Arc<Kubeconfig>> {
        self.inner.lock().await.kubeconfig.clone()
    }

    pub async fn context(&self) -> Option<String> {
        self.inner.lock().await.context.clone()
    }

    pub async fn set_context(&self, name: String) {
        let mut inner = self.inner.lock().await;
        inner.context = Some(name);
        inner.client = None;
    }

    pub async fn clear(&self) {
        let mut inner = self.inner.lock().await;
        *inner = Inner::default();
    }

    /// Client for the current context.
    ///
    /// With no imported kubeconfig we fall back to the usual discovery
    /// (`$KUBECONFIG`, `~/.kube/config`, then in-cluster). This is the desktop
    /// break-glass path: the application copies and stores nothing, it reads
    /// the file the user already manages.
    pub async fn client(&self) -> CommandResult<Client> {
        {
            let inner = self.inner.lock().await;
            if let Some(client) = &inner.client {
                return Ok(client.clone());
            }
        }

        let (kubeconfig, context) = {
            let inner = self.inner.lock().await;
            (inner.kubeconfig.clone(), inner.context.clone())
        };

        let options = KubeConfigOptions {
            context,
            ..Default::default()
        };

        let mut config: Config = match kubeconfig {
            Some(kubeconfig) => Config::from_custom_kubeconfig((*kubeconfig).clone(), &options)
                .await
                .map_err(|e| format!("unusable kubeconfig: {e}"))?,
            None => Config::from_kubeconfig(&options)
                .await
                .map_err(|e| format!("no usable kubeconfig: {e}"))?,
        };

        // Without this, an unroutable address does not fail — it hangs. A phone
        // off the LAN aims at a private IP whose packets are silently dropped,
        // and the connect waits on the OS timeout, which is minutes. Ten seconds
        // is long enough for a slow VPN handshake and short enough that "cannot
        // reach the cluster" is an answer rather than a spinner.
        config.connect_timeout = Some(Duration::from_secs(10));

        // `read_timeout` is deliberately left unset: it applies per read, and a
        // watch or a `logs -f` is idle for minutes at a time by design. Bounding
        // it here would kill exactly the streams that are working.

        let client =
            Client::try_from(config).map_err(|e| format!("Kubernetes client unavailable: {e}"))?;

        let mut inner = self.inner.lock().await;
        inner.client = Some(client.clone());
        Ok(client)
    }

    pub fn register_stream(&self, id: String, handle: JoinHandle<()>) {
        if let Ok(mut streams) = self.streams.lock() {
            streams.insert(id, handle);
        }
    }

    /// Stops a stream. Idempotent: the frontend calls `stop` both on signal
    /// abort *and* on leaving its loop, which is deliberately redundant.
    pub fn stop_stream(&self, id: &str) {
        let handle = self.streams.lock().ok().and_then(|mut s| s.remove(id));
        if let Some(handle) = handle {
            handle.abort();
        }
    }

    pub fn forget_stream(&self, id: &str) {
        if let Ok(mut streams) = self.streams.lock() {
            streams.remove(id);
        }
    }
}

#[cfg(test)]
mod tests {
    /// Guards the trap that made every native call hang.
    ///
    /// kube depends on rustls with `default-features = false`, which compiles it
    /// with no crypto provider at all. Nothing fails to build; instead the first
    /// TLS handshake panics with "no process-level CryptoProvider available" —
    /// and inside a Tauri command that panic never reaches the webview, so the
    /// invoke promise never settles and the interface waits forever.
    ///
    /// Dropping the `ring` feature from Cargo.toml brings that back silently.
    /// This test is the only thing that would notice.
    #[test]
    fn a_crypto_provider_is_compiled_in() {
        let _ = rustls::crypto::ring::default_provider().install_default();

        // Exactly the call kube makes, and exactly the one that panics without
        // a provider.
        let _config = rustls::ClientConfig::builder()
            .with_root_certificates(rustls::RootCertStore::empty())
            .with_no_client_auth();
    }
}
