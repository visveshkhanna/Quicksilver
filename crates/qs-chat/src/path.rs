//! Finding the agents' programs.
//!
//! An app started from the Dock or a launcher gets a minimal `PATH`, without
//! the directories a shell adds (Homebrew, `~/.local/bin`, nvm's Node). The
//! user's login shell is asked for its `PATH` once, and the usual places are
//! added after it.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
#[cfg(unix)]
use std::time::Duration;

/// How long the login shell may take to say its `PATH`.
#[cfg(unix)]
const SHELL_TIMEOUT: Duration = Duration::from_secs(5);

static SEARCH: OnceLock<Vec<PathBuf>> = OnceLock::new();

/// The directories programs are looked for in, in order.
pub fn search_path() -> &'static [PathBuf] {
    SEARCH.get_or_init(|| {
        let mut dirs: Vec<PathBuf> = Vec::new();
        let mut add = |dir: PathBuf| {
            if !dir.as_os_str().is_empty() && !dirs.contains(&dir) {
                dirs.push(dir);
            }
        };
        if let Some(path) = login_shell_path() {
            std::env::split_paths(&path).for_each(&mut add);
        }
        if let Some(path) = std::env::var_os("PATH") {
            std::env::split_paths(&path).for_each(&mut add);
        }
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            for dir in [
                ".local/bin",
                ".bun/bin",
                ".npm-global/bin",
                ".cargo/bin",
                ".volta/bin",
            ] {
                add(home.join(dir));
            }
        }
        for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
            add(PathBuf::from(dir));
        }
        dirs
    })
}

/// The `PATH` the user's login shell sets up, if it says within the timeout.
#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    use std::process::{Command, Stdio};
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_owned());
    // Interactive shells may print greetings; the markers find the PATH.
    let mut child = Command::new(shell)
        .args(["-ilc", "printf '__QS_PATH__%s__QS_PATH__' \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < SHELL_TIMEOUT => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let output = child.wait_with_output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let (_, rest) = text.split_once("__QS_PATH__")?;
    let (path, _) = rest.split_once("__QS_PATH__")?;
    Some(path.to_owned())
}

#[cfg(not(unix))]
fn login_shell_path() -> Option<String> {
    None
}

/// The first program named `name` in `dirs`.
pub fn find_in(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    let names: Vec<String> = if cfg!(windows) {
        ["exe", "cmd", "bat"]
            .iter()
            .map(|ext| format!("{name}.{ext}"))
            .collect()
    } else {
        vec![name.to_owned()]
    };
    dirs.iter()
        .flat_map(|dir| names.iter().map(move |n| dir.join(n)))
        .find(|candidate| is_program(candidate))
}

/// The first program named `name` on the search path.
pub fn find(name: &str) -> Option<PathBuf> {
    find_in(name, search_path())
}

fn is_program(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

/// The search path as one `PATH` value, for the agents' own children (Node
/// for npm-installed agents).
pub fn path_value() -> std::ffi::OsString {
    std::env::join_paths(search_path()).unwrap_or_default()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn finds_programs_by_name_and_skips_plain_files() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("dir");
        let tool = dir.path().join("tool");
        std::fs::write(&tool, "#!/bin/sh\n").expect("write");
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        std::fs::write(dir.path().join("notes"), "").expect("write");
        let dirs = vec![PathBuf::from("/nonexistent"), dir.path().to_path_buf()];
        assert_eq!(find_in("tool", &dirs), Some(tool));
        assert_eq!(find_in("notes", &dirs), None);
        assert_eq!(find_in("missing", &dirs), None);
    }
}
