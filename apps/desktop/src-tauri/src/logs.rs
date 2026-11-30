//! The app's log: a file per day in `logs/` under the data directory, the
//! last seven kept, so a bug report has something behind it. Development
//! builds also log to the terminal. Panics are logged before the app goes
//! down.

use std::path::{Path, PathBuf};

use tracing_appender::non_blocking::WorkerGuard;
use tracing_appender::rolling::{Builder, Rotation};
use tracing_subscriber::EnvFilter;
use tracing_subscriber::fmt::writer::MakeWriterExt;

/// How many daily files are kept.
const KEEP: usize = 7;

/// The log directory inside the data directory `root`.
pub fn dir(root: &Path) -> PathBuf {
    root.join("logs")
}

/// Starts logging into `dir(root)`. Keep the guard for the life of the app:
/// dropping it flushes and stops the writer. `RUST_LOG` overrides the
/// default level (info for Quicksilver's crates, warn for the rest).
pub fn init(root: &Path) -> Option<WorkerGuard> {
    let appender = Builder::new()
        .rotation(Rotation::DAILY)
        .filename_prefix("quicksilver")
        .filename_suffix("log")
        .max_log_files(KEEP)
        .build(dir(root));
    let appender = match appender {
        Ok(appender) => appender,
        Err(err) => {
            eprintln!("the log could not be opened: {err}");
            return None;
        }
    };
    let (file, guard) = tracing_appender::non_blocking(appender);
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("warn,quicksilver_lib=info,ui=info,qs_mcp=info,qs_service=info,qs_store=info,qs_drivers=info,qs_io=info,qs_net=info"));
    let writer = file.and(std::io::stderr.with_filter(|_| cfg!(debug_assertions)));
    let installed = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(writer)
        .with_ansi(false)
        .try_init();
    if installed.is_err() {
        return None;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        tracing::error!("panic: {info}");
        previous(info);
    }));
    tracing::info!("Quicksilver {} started", env!("CARGO_PKG_VERSION"));
    Some(guard)
}

/// Shows `path` in the OS file manager.
pub fn reveal(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)?;
    let program = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    std::process::Command::new(program)
        .arg(path)
        .spawn()
        .map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_live_in_the_data_directory() {
        assert_eq!(dir(Path::new("/data")), PathBuf::from("/data/logs"));
    }

    #[test]
    fn what_is_logged_lands_in_a_dated_file() {
        let root = tempfile::tempdir().expect("temp dir");
        let guard = init(root.path()).expect("the first logger installs");
        tracing::warn!(target: "ui", "Could not connect to prod");
        drop(guard); // flushes
        let files: Vec<_> = std::fs::read_dir(dir(root.path()))
            .expect("logs/ exists")
            .filter_map(Result::ok)
            .map(|e| e.path())
            .collect();
        assert_eq!(files.len(), 1, "{files:?}");
        let name = files[0]
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        assert!(
            name.starts_with("quicksilver.") && name.ends_with(".log"),
            "{name}"
        );
        let text = std::fs::read_to_string(&files[0]).expect("readable");
        assert!(text.contains("started"), "{text}");
        assert!(text.contains("Could not connect to prod"), "{text}");
    }
}
