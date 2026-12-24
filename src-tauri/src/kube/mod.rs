pub mod config;
pub mod exec;
pub mod request;
pub mod state;
pub mod stream;

/// Error handed back to the frontend.
///
/// Tauri commands return `Result<T, String>`: the frontend receives a string
/// and displays it. Errors that carry meaning (401, 403, 409) travel through
/// the *HTTP status* of `k8s_request`, not through this type — that is what
/// lets `kubeErrorFrom()` on the TypeScript side rebuild the same error
/// hierarchy as the web version.
pub type CommandResult<T> = Result<T, String>;

pub fn to_message<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}
