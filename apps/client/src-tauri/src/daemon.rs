#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::{
    env,
    ffi::{OsStr, OsString},
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;

const PORT: u16 = 4781;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(10);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(10);
const NODE_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const STDERR_LIMIT: usize = 4096;
const LISTENING_PREFIX: &str = "Requena_Bots daemon listening on ";

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub(crate) struct LocalDaemonConnection {
    url: String,
    token: String,
    managed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

struct ManagedProcess {
    child: Child,
    url: String,
    token: String,
    stderr: Arc<Mutex<String>>,
}

enum LaunchState {
    Starting,
    Running(ManagedProcess),
    Failed(String),
    Stopped,
}

struct SharedState {
    state: Mutex<LaunchState>,
    ready: Condvar,
}

pub(crate) struct LocalDaemon {
    shared: Arc<SharedState>,
}

struct LaunchConfig {
    app_data_dir: PathBuf,
    database_path: PathBuf,
    entry: Result<PathBuf, String>,
    home: Option<PathBuf>,
}

#[derive(Debug)]
enum SpawnError {
    Cancelled,
    Failed { addr_in_use: bool, message: String },
}

fn home_dir() -> Option<PathBuf> {
    env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

fn database_path(app_data_dir: &Path, home: Option<&Path>) -> PathBuf {
    match home {
        Some(dir) if dir.is_absolute() => dir.join(".requena-bots").join("requena.sqlite"),
        _ => app_data_dir.join("requena.sqlite"),
    }
}

fn read_existing_token(path: &Path) -> io::Result<String> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let mut file = options.open(path)?;
    let info = file.metadata()?;
    if !info.is_file() || info.len() > 66 {
        return Err(io::Error::other("Invalid token file"));
    }
    #[cfg(unix)]
    file.set_permissions(fs::Permissions::from_mode(0o600))?;
    let mut saved = String::new();
    file.read_to_string(&mut saved)?;
    let token = saved.trim_end();
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(io::Error::other("Invalid token format"));
    }
    Ok(token.to_owned())
}

fn hex_random(len: usize) -> io::Result<String> {
    let mut bytes = vec![0u8; len];
    getrandom::fill(&mut bytes).map_err(|_| io::Error::other("Token generation failed"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn read_token(dir: &Path) -> io::Result<String> {
    fs::create_dir_all(dir)?;
    let path = dir.join("daemon.token");
    match read_existing_token(&path) {
        Ok(token) => Ok(token),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            let token = hex_random(32)?;
            let suffix = hex_random(8)?;
            let tmp = dir.join(format!("daemon.token.tmp.{}.{suffix}", std::process::id()));
            let write_result = (|| -> io::Result<()> {
                let mut create = OpenOptions::new();
                create.write(true).create_new(true);
                #[cfg(unix)]
                create.mode(0o600);
                let mut file = create.open(&tmp)?;
                file.write_all(token.as_bytes())?;
                file.sync_all()?;
                Ok(())
            })();
            if let Err(err) = write_result {
                let _ = fs::remove_file(&tmp);
                return Err(err);
            }
            let link_result = fs::hard_link(&tmp, &path);
            let _ = fs::remove_file(&tmp);
            match link_result {
                Ok(()) => Ok(token),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                    read_existing_token(&path)
                }
                Err(err) => Err(err),
            }
        }
        Err(err) => Err(err),
    }
}

fn standard_search_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/sbin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/local/sbin"),
    ];
    if let Some(dir) = home.filter(|path| path.is_absolute()) {
        for suffix in [
            ".local/bin",
            ".orbstack/bin",
            ".volta/bin",
            ".npm-global/bin",
            ".bun/bin",
            ".cargo/bin",
            ".asdf/shims",
            ".mise/shims",
            ".local/share/vite-plus/bin",
        ] {
            dirs.push(dir.join(suffix));
        }
    }
    for system in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
        dirs.push(PathBuf::from(system));
    }
    dirs
}

fn collect_search_dirs(
    base_path: Option<&OsStr>,
    node_dir: Option<&Path>,
    home: Option<&Path>,
) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut push_unique = |candidate: PathBuf| {
        if candidate.is_absolute() && !dirs.contains(&candidate) {
            dirs.push(candidate);
        }
    };
    if let Some(path) = base_path {
        for dir in env::split_paths(path) {
            push_unique(dir);
        }
    }
    if let Some(dir) = node_dir {
        push_unique(dir.to_path_buf());
    }
    for dir in standard_search_dirs(home) {
        push_unique(dir);
    }
    dirs
}

fn build_daemon_path(
    base_path: Option<&OsStr>,
    node_dir: Option<&Path>,
    home: Option<&Path>,
) -> Result<OsString, env::JoinPathsError> {
    env::join_paths(collect_search_dirs(base_path, node_dir, home))
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn run_bounded_probe(program: &Path, args: &[&str], timeout: Duration) -> Option<(bool, String)> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take();
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut output = String::new();
                if let Some(mut reader) = stdout {
                    let _ = reader.read_to_string(&mut output);
                }
                return Some((status.success(), output.trim().to_owned()));
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn find_node_in(base_path: Option<&OsStr>, home: Option<&Path>) -> Result<PathBuf, String> {
    let binary = if cfg!(windows) { "node.exe" } else { "node" };
    let mut found_old: Option<String> = None;
    for dir in collect_search_dirs(base_path, None, home) {
        let candidate = dir.join(binary);
        if !is_executable_file(&candidate) {
            continue;
        }
        if let Some((ok, _)) = run_bounded_probe(
            &candidate,
            &[
                "-e",
                "const { DatabaseSync } = require('node:sqlite'); new DatabaseSync(':memory:').close();",
            ],
            NODE_PROBE_TIMEOUT,
        ) {
            if ok {
                return Ok(candidate);
            }
            if found_old.is_none() {
                if let Some((true, version)) =
                    run_bounded_probe(&candidate, &["-v"], NODE_PROBE_TIMEOUT)
                {
                    if !version.is_empty() {
                        found_old = Some(version);
                    }
                }
            }
        }
    }
    match found_old {
        Some(version) => Err(format!(
            "Node.js with built-in node:sqlite is required (found {version})."
        )),
        None => Err("Could not find Node.js 22+ with node:sqlite in PATH or standard macOS locations.".to_owned()),
    }
}

fn entry(app: &tauri::App) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    {
        let local = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../daemon/dist/server.js");
        if local.is_file() {
            return Ok(local);
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        let packaged = resource_dir.join("daemon-bundle/server.mjs");
        if packaged.is_file() {
            return Ok(packaged);
        }
    }
    Err("Bundled daemon entry point is missing.".to_owned())
}

fn parse_listening_url(line: &str) -> Option<String> {
    let rest = line.trim().strip_prefix(LISTENING_PREFIX)?;
    let url = rest.split_whitespace().next()?;
    let port_str = url.strip_prefix("http://127.0.0.1:")?;
    if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port = port_str.parse::<u16>().ok()?;
    if port == 0 {
        return None;
    }
    Some(format!("http://127.0.0.1:{port}"))
}

fn sanitize_message(text: &str, token: &str) -> String {
    if token.is_empty() {
        text.to_owned()
    } else {
        text.replace(token, "[redacted]")
    }
}

fn is_stderr_boilerplate(line: &str) -> bool {
    line.starts_with("Node.js v")
        || line.starts_with("at ")
        || line == "{"
        || line == "}"
        || line.bytes().all(|b| b == b'^' || b == b'~')
        || (line.starts_with("(node:") && line.contains("Warning:"))
        || line.starts_with("(Use `node --trace-warnings")
}

fn is_property_or_location_line(line: &str) -> bool {
    line.starts_with("file:///")
        || line.starts_with("node:")
        || line.starts_with("code: ")
        || line.starts_with("errno: ")
        || line.starts_with("syscall: ")
        || line.starts_with("errcode: ")
        || line.starts_with("errstr: ")
}

fn extract_error_line(raw: &str) -> &str {
    let lines: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let meaningful: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|line| !is_stderr_boilerplate(line))
        .collect();
    if let Some(line) = meaningful
        .iter()
        .copied()
        .find(|line| line.contains("Error:") || line.contains("Error ("))
    {
        return line;
    }
    if let Some(line) = meaningful.iter().copied().find(|line| {
        line.contains("ERR_")
            || line.contains("EADDRINUSE")
            || line.contains("EACCES")
            || line.contains("ENOENT")
    }) {
        return line;
    }
    if let Some(line) = meaningful
        .iter()
        .rev()
        .copied()
        .find(|line| !is_property_or_location_line(line))
    {
        return line;
    }
    meaningful
        .last()
        .or_else(|| lines.last())
        .copied()
        .unwrap_or("")
}

fn stderr_summary(stderr: &Arc<Mutex<String>>, token: &str) -> String {
    let raw = stderr.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let line = extract_error_line(&raw);
    let safe = sanitize_message(line, token);
    if safe.chars().count() > 240 {
        safe.chars().take(240).collect()
    } else {
        safe
    }
}

fn append_bounded(buffer: &mut String, chunk: &str) {
    buffer.push_str(chunk);
    if buffer.len() > STDERR_LIMIT {
        let mut start = buffer.len() - STDERR_LIMIT;
        while start < buffer.len() && !buffer.is_char_boundary(start) {
            start += 1;
        }
        buffer.drain(..start);
    }
}

fn terminate(mut child: Child) {
    drop(child.stdin.take());
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    #[cfg(unix)]
    {
        let _ = Command::new("/bin/kill")
            .arg("-TERM")
            .arg(child.id().to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let limit = Instant::now() + SHUTDOWN_TIMEOUT;
        while Instant::now() < limit {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(30));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

impl SharedState {
    fn is_stopped(&self) -> bool {
        matches!(
            *self.state.lock().unwrap_or_else(|e| e.into_inner()),
            LaunchState::Stopped
        )
    }

    fn resolve_connection(&self) -> Option<LocalDaemonConnection> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        while matches!(*guard, LaunchState::Starting) {
            guard = self.ready.wait(guard).unwrap_or_else(|e| e.into_inner());
        }
        match &mut *guard {
            LaunchState::Running(proc) => match proc.child.try_wait() {
                Ok(None) => Some(LocalDaemonConnection {
                    url: proc.url.clone(),
                    token: proc.token.clone(),
                    managed: true,
                    error: None,
                }),
                Ok(Some(status)) => {
                    let detail = stderr_summary(&proc.stderr, &proc.token);
                    let message = if detail.is_empty() {
                        format!("Local daemon stopped unexpectedly ({status}).")
                    } else {
                        format!("Local daemon stopped unexpectedly ({status}): {detail}")
                    };
                    *guard = LaunchState::Failed(message.clone());
                    Some(LocalDaemonConnection {
                        url: String::new(),
                        token: String::new(),
                        managed: false,
                        error: Some(message),
                    })
                }
                Err(err) => {
                    let message = format!("Could not verify local daemon status: {err}");
                    *guard = LaunchState::Failed(message.clone());
                    Some(LocalDaemonConnection {
                        url: String::new(),
                        token: String::new(),
                        managed: false,
                        error: Some(message),
                    })
                }
            },
            LaunchState::Failed(message) => Some(LocalDaemonConnection {
                url: String::new(),
                token: String::new(),
                managed: false,
                error: Some(message.clone()),
            }),
            LaunchState::Stopped | LaunchState::Starting => None,
        }
    }

    fn stop(&self) {
        let process = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let previous = std::mem::replace(&mut *guard, LaunchState::Stopped);
            self.ready.notify_all();
            match previous {
                LaunchState::Running(proc) => Some(proc.child),
                _ => None,
            }
        };
        if let Some(child) = process {
            terminate(child);
        }
    }
}

fn spawn_and_verify_port(
    node: &Path,
    entry: &Path,
    database_path: &Path,
    daemon_path: &OsStr,
    token: &str,
    port: u16,
    shared: &SharedState,
) -> Result<ManagedProcess, SpawnError> {
    let mut command = Command::new(node);
    command
        .arg(entry)
        .args(["--host", "127.0.0.1", "--port", &port.to_string(), "--db"])
        .arg(database_path)
        .env("PATH", daemon_path)
        .env("REQUENA_DAEMON_TOKEN", token)
        .env("REQUENA_EXIT_ON_STDIN_EOF", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command.spawn().map_err(|err| SpawnError::Failed {
        addr_in_use: false,
        message: format!("Could not start local daemon: {err}"),
    })?;

    let stderr = Arc::new(Mutex::new(String::new()));
    let stderr_handle = child.stderr.take().and_then(|mut child_stderr| {
        let buffer = Arc::clone(&stderr);
        thread::Builder::new()
            .name("requena-daemon-stderr".into())
            .spawn(move || {
                let mut chunk = [0u8; 1024];
                while let Ok(read) = child_stderr.read(&mut chunk) {
                    if read == 0 {
                        break;
                    }
                    let text = String::from_utf8_lossy(&chunk[..read]);
                    let mut guard = buffer.lock().unwrap_or_else(|e| e.into_inner());
                    append_bounded(&mut guard, &text);
                }
            })
            .ok()
    });

    let (tx, rx) = mpsc::sync_channel::<String>(1);
    if let Some(child_stdout) = child.stdout.take() {
        let _ = thread::Builder::new()
            .name("requena-daemon-stdout".into())
            .spawn(move || {
                let mut reader = BufReader::new(child_stdout);
                let mut line = String::new();
                let mut announced = false;
                while let Ok(read) = reader.read_line(&mut line) {
                    if read == 0 {
                        break;
                    }
                    if !announced {
                        if let Some(url) = parse_listening_url(&line) {
                            let _ = tx.try_send(url);
                            announced = true;
                        }
                    }
                    line.clear();
                }
            });
    }

    let deadline = Instant::now() + STARTUP_TIMEOUT;
    loop {
        if shared.is_stopped() {
            terminate(child);
            return Err(SpawnError::Cancelled);
        }
        match rx.recv_timeout(Duration::from_millis(40)) {
            Ok(url) => match child.try_wait() {
                Ok(None) => {
                    return Ok(ManagedProcess {
                        child,
                        url,
                        token: token.to_owned(),
                        stderr,
                    });
                }
                Ok(Some(status)) => {
                    if let Some(handle) = stderr_handle {
                        let _ = handle.join();
                    }
                    let detail = stderr_summary(&stderr, token);
                    let message = if detail.is_empty() {
                        format!("Local daemon exited immediately after binding ({status}).")
                    } else {
                        format!("Local daemon exited immediately after binding ({status}): {detail}")
                    };
                    return Err(SpawnError::Failed {
                        addr_in_use: false,
                        message,
                    });
                }
                Err(err) => {
                    terminate(child);
                    return Err(SpawnError::Failed {
                        addr_in_use: false,
                        message: format!("Could not check local daemon status: {err}"),
                    });
                }
            },
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                let wait_limit = Instant::now() + Duration::from_millis(500);
                let mut status_text = String::from("exited before listening");
                while Instant::now() < wait_limit {
                    if let Ok(Some(status)) = child.try_wait() {
                        status_text = format!("exited with {status}");
                        break;
                    }
                    thread::sleep(Duration::from_millis(20));
                }
                if !matches!(child.try_wait(), Ok(Some(_))) {
                    terminate(child);
                }
                if let Some(handle) = stderr_handle {
                    let _ = handle.join();
                }
                let raw_stderr = stderr.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let addr_in_use = raw_stderr.contains("EADDRINUSE");
                let detail = stderr_summary(&stderr, token);
                let message = if detail.is_empty() {
                    format!("Local daemon {status_text}.")
                } else {
                    format!("Local daemon {status_text}: {detail}")
                };
                return Err(SpawnError::Failed {
                    addr_in_use,
                    message,
                });
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(Some(status)) = child.try_wait() {
                    if let Some(handle) = stderr_handle {
                        let _ = handle.join();
                    }
                    let raw_stderr = stderr.lock().unwrap_or_else(|e| e.into_inner()).clone();
                    let addr_in_use = raw_stderr.contains("EADDRINUSE");
                    let detail = stderr_summary(&stderr, token);
                    let message = if detail.is_empty() {
                        format!("Local daemon exited before listening ({status}).")
                    } else {
                        format!("Local daemon exited before listening ({status}): {detail}")
                    };
                    return Err(SpawnError::Failed {
                        addr_in_use,
                        message,
                    });
                }
                if Instant::now() >= deadline {
                    terminate(child);
                    if let Some(handle) = stderr_handle {
                        let _ = handle.join();
                    }
                    let detail = stderr_summary(&stderr, token);
                    let message = if detail.is_empty() {
                        "Local daemon did not become ready within 10 seconds.".to_owned()
                    } else {
                        format!("Local daemon timed out during startup: {detail}")
                    };
                    return Err(SpawnError::Failed {
                        addr_in_use: false,
                        message,
                    });
                }
            }
        }
    }
}

fn launch_blocking(config: LaunchConfig, shared: &SharedState) -> Result<ManagedProcess, SpawnError> {
    if shared.is_stopped() {
        return Err(SpawnError::Cancelled);
    }
    let entry = config.entry.map_err(|message| SpawnError::Failed {
        addr_in_use: false,
        message,
    })?;
    let token = read_token(&config.app_data_dir).map_err(|err| SpawnError::Failed {
        addr_in_use: false,
        message: format!("Could not prepare desktop daemon token: {err}"),
    })?;
    let base_path = env::var_os("PATH");
    let node = find_node_in(base_path.as_deref(), config.home.as_deref()).map_err(|message| {
        SpawnError::Failed {
            addr_in_use: false,
            message,
        }
    })?;
    let daemon_path = build_daemon_path(base_path.as_deref(), node.parent(), config.home.as_deref())
        .map_err(|err| SpawnError::Failed {
            addr_in_use: false,
            message: format!("Could not build daemon PATH: {err}"),
        })?;

    match spawn_and_verify_port(
        &node,
        &entry,
        &config.database_path,
        &daemon_path,
        &token,
        PORT,
        shared,
    ) {
        Ok(proc) => Ok(proc),
        Err(SpawnError::Failed {
            addr_in_use: true, ..
        }) => spawn_and_verify_port(
            &node,
            &entry,
            &config.database_path,
            &daemon_path,
            &token,
            0,
            shared,
        ),
        Err(err) => Err(err),
    }
}

impl LocalDaemon {
    pub(crate) fn start(app: &tauri::App) -> Self {
        let shared = Arc::new(SharedState {
            state: Mutex::new(LaunchState::Starting),
            ready: Condvar::new(),
        });
        let Ok(app_data_dir) = app.path().app_data_dir() else {
            let message = "Could not resolve app data directory.".to_owned();
            eprintln!("requena-bots: {message}");
            *shared.state.lock().unwrap_or_else(|e| e.into_inner()) = LaunchState::Failed(message);
            return Self { shared };
        };
        let home = home_dir();
        let config = LaunchConfig {
            database_path: database_path(&app_data_dir, home.as_deref()),
            app_data_dir,
            entry: entry(app),
            home,
        };
        let worker_shared = Arc::clone(&shared);
        if let Err(err) = thread::Builder::new()
            .name("requena-daemon-launch".into())
            .spawn(move || {
                let outcome = launch_blocking(config, &worker_shared);
                let mut orphan: Option<Child> = None;
                {
                    let mut guard = worker_shared
                        .state
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    match outcome {
                        Ok(proc) => {
                            if matches!(*guard, LaunchState::Stopped) {
                                orphan = Some(proc.child);
                            } else {
                                *guard = LaunchState::Running(proc);
                            }
                        }
                        Err(SpawnError::Cancelled) => {}
                        Err(SpawnError::Failed { message, .. }) => {
                            eprintln!("requena-bots: {message}");
                            if !matches!(*guard, LaunchState::Stopped) {
                                *guard = LaunchState::Failed(message);
                            }
                        }
                    }
                    worker_shared.ready.notify_all();
                }
                if let Some(child) = orphan {
                    terminate(child);
                }
            })
        {
            *shared.state.lock().unwrap_or_else(|e| e.into_inner()) =
                LaunchState::Failed(format!("Could not start daemon launcher thread: {err}"));
            shared.ready.notify_all();
        }
        Self { shared }
    }

    pub(crate) fn stop(&self) {
        self.shared.stop();
    }
}

impl Drop for LocalDaemon {
    fn drop(&mut self) {
        self.stop();
    }
}

#[tauri::command]
pub(crate) async fn get_local_daemon_connection(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, LocalDaemon>,
) -> Result<Option<LocalDaemonConnection>, String> {
    if window.label() != "main" {
        return Ok(None);
    }
    let shared = Arc::clone(&state.shared);
    tauri::async_runtime::spawn_blocking(move || shared.resolve_connection())
        .await
        .map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn keeps_private_token_and_never_replaces_invalid_data() {
        let dir = env::temp_dir().join(format!("requena-token-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("daemon.token");
        let token = read_token(&dir).unwrap();
        assert_eq!(token.len(), 64);
        assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));
        let entries: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(entries.len(), 1);
        #[cfg(unix)]
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(read_token(&dir).unwrap(), token);
        #[cfg(unix)]
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        fs::write(&file, "existing").unwrap();
        assert!(read_token(&dir).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "existing");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn build_daemon_path_adds_standard_mac_dirs_and_drops_relative_entries() {
        let finder_path = OsStr::new("/usr/bin:./relative:/bin:bin");
        let home = Path::new("/Users/tester");
        let node_dir = Path::new("/custom/node/bin");
        let built = build_daemon_path(Some(finder_path), Some(node_dir), Some(home)).unwrap();
        let dirs: Vec<PathBuf> = env::split_paths(&built).collect();
        assert!(dirs.iter().all(|dir| dir.is_absolute()));
        assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")));
        assert!(dirs.contains(&PathBuf::from("/usr/local/bin")));
        assert!(dirs.contains(&PathBuf::from("/Users/tester/.local/bin")));
        assert!(dirs.contains(&PathBuf::from("/Users/tester/.orbstack/bin")));
        assert!(dirs.contains(&PathBuf::from("/custom/node/bin")));
        assert!(!dirs.contains(&PathBuf::from("./relative")));
        assert!(!dirs.contains(&PathBuf::from("bin")));
    }

    #[test]
    fn parse_listening_url_accepts_only_loopback_http_origin() {
        assert_eq!(
            parse_listening_url(
                "Requena_Bots daemon listening on http://127.0.0.1:4781 (bind 127.0.0.1, db x)"
            ),
            Some("http://127.0.0.1:4781".to_owned())
        );
        assert_eq!(
            parse_listening_url("Requena_Bots daemon listening on http://127.0.0.1:54321"),
            Some("http://127.0.0.1:54321".to_owned())
        );
        for rejected in [
            "Requena_Bots daemon listening on http://0.0.0.0:4781",
            "Requena_Bots daemon listening on http://evil.example:4781",
            "Requena_Bots daemon listening on https://127.0.0.1:4781",
            "Requena_Bots daemon listening on http://127.0.0.1:0",
            "Requena_Bots daemon listening on http://127.0.0.1:4781/extra",
            "Other output http://127.0.0.1:4781",
        ] {
            assert_eq!(parse_listening_url(rejected), None, "rejected: {rejected}");
        }
    }

    #[test]
    fn extract_error_line_skips_node_banner_stack_and_warnings() {
        let stack = "\
(node:1234) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
node:internal/sqlite:42
  throw err;
  ^

Error: file is not a database
    at new DatabaseSync (node:sqlite:10:5)
    at file:///tmp/server.mjs:1:1 {
  code: 'ERR_SQLITE_ERROR',
  errcode: 26
}

Node.js v25.1.0
";
        assert_eq!(extract_error_line(stack), "Error: file is not a database");
        assert_eq!(
            extract_error_line("Error (ERR_SQLITE_ERROR): unable to open database file\n"),
            "Error (ERR_SQLITE_ERROR): unable to open database file"
        );
    }

    #[cfg(unix)]
    #[test]
    fn spawn_reports_real_uncaught_node_error_instead_of_version_banner() {
        let Ok(node) = find_node_in(env::var_os("PATH").as_deref(), home_dir().as_deref()) else {
            return;
        };
        let dir = env::temp_dir().join(format!("requena-uncaught-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let script = dir.join("throw-daemon.mjs");
        fs::write(&script, "throw new Error('corrupt sqlite database');\n").unwrap();
        let token = "e".repeat(64);
        let shared = SharedState {
            state: Mutex::new(LaunchState::Starting),
            ready: Condvar::new(),
        };
        let daemon_path =
            build_daemon_path(env::var_os("PATH").as_deref(), node.parent(), home_dir().as_deref())
                .unwrap();
        let outcome = spawn_and_verify_port(
            &node,
            &script,
            &dir.join("db.sqlite"),
            &daemon_path,
            &token,
            0,
            &shared,
        );
        match outcome {
            Err(SpawnError::Failed { message, .. }) => {
                assert!(
                    message.contains("corrupt sqlite database"),
                    "expected real error cause, got: {message}"
                );
                assert!(
                    !message.contains("Node.js v"),
                    "must not show Node version banner, got: {message}"
                );
            }
            Ok(proc) => {
                terminate(proc.child);
                panic!("expected uncaught throw to fail startup");
            }
            Err(SpawnError::Cancelled) => panic!("unexpected cancel"),
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[test]
    fn stops_and_reaps_only_the_managed_child() {
        let child = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        let id = child.id();
        let daemon = LocalDaemon {
            shared: Arc::new(SharedState {
                state: Mutex::new(LaunchState::Running(ManagedProcess {
                    child,
                    url: "http://127.0.0.1:4781".to_owned(),
                    token: "a".repeat(64),
                    stderr: Arc::new(Mutex::new(String::new())),
                })),
                ready: Condvar::new(),
            }),
        };
        daemon.stop();
        daemon.stop();
        assert!(daemon.shared.is_stopped());
        assert!(!Command::new("/bin/kill")
            .arg("-0")
            .arg(id.to_string())
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success());
    }

    #[cfg(unix)]
    #[test]
    fn resolve_connection_clears_state_and_omits_token_after_child_exits() {
        let token = "c".repeat(64);
        let child = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        let id = child.id();
        let stderr = Arc::new(Mutex::new(format!("fatal leak {token}\n")));
        let shared = Arc::new(SharedState {
            state: Mutex::new(LaunchState::Running(ManagedProcess {
                child,
                url: "http://127.0.0.1:4781".to_owned(),
                token: token.clone(),
                stderr,
            })),
            ready: Condvar::new(),
        });
        let live = shared.resolve_connection().unwrap();
        assert!(live.managed);
        assert_eq!(live.token, token);

        let _ = Command::new("/bin/kill")
            .arg("-KILL")
            .arg(id.to_string())
            .status();
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut after = None;
        while Instant::now() < deadline {
            let result = shared.resolve_connection().unwrap();
            if !result.managed {
                after = Some(result);
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let dead = after.expect("expected exited child to be detected");
        assert!(!dead.managed);
        assert!(dead.token.is_empty());
        assert!(dead.url.is_empty());
        let err = dead.error.expect("expected exit error message");
        assert!(!err.contains(&token));
        assert!(err.contains("[redacted]"));
    }

    #[cfg(unix)]
    #[test]
    fn spawn_verifies_stdout_ownership_and_recovers_when_port_is_busy() {
        let Ok(node) = find_node_in(env::var_os("PATH").as_deref(), home_dir().as_deref()) else {
            return;
        };
        let dir = env::temp_dir().join(format!("requena-spawn-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-daemon.mjs");
        fs::write(
            &script,
            r#"import http from "node:http";
const portIdx = process.argv.indexOf("--port");
const port = Number(process.argv[portIdx + 1]);
const server = http.createServer((_req, res) => { res.end("ok"); });
if (process.env.REQUENA_EXIT_ON_STDIN_EOF === "1") {
  process.stdin.resume();
  process.stdin.once("end", () => { server.close(); process.exit(0); });
  process.stdin.once("close", () => { server.close(); process.exit(0); });
}
server.on("error", (err) => {
  console.error(err.code + " " + process.env.REQUENA_DAEMON_TOKEN);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  console.log(`Requena_Bots daemon listening on http://127.0.0.1:${addr.port} (bind 127.0.0.1, db test)`);
});
"#,
        )
        .unwrap();

        let squatter = TcpListener::bind("127.0.0.1:0").unwrap();
        let busy_port = squatter.local_addr().unwrap().port();
        let token = "d".repeat(64);
        let shared = SharedState {
            state: Mutex::new(LaunchState::Starting),
            ready: Condvar::new(),
        };
        let daemon_path =
            build_daemon_path(env::var_os("PATH").as_deref(), node.parent(), home_dir().as_deref())
                .unwrap();

        let conflict = spawn_and_verify_port(
            &node,
            &script,
            &dir.join("db.sqlite"),
            &daemon_path,
            &token,
            busy_port,
            &shared,
        );
        match conflict {
            Err(SpawnError::Failed {
                addr_in_use,
                message,
            }) => {
                assert!(addr_in_use, "expected EADDRINUSE, got: {message}");
                assert!(!message.contains(&token));
            }
            Ok(proc) => {
                terminate(proc.child);
                panic!("must not treat squatted port as managed");
            }
            Err(SpawnError::Cancelled) => panic!("unexpected cancel"),
        }

        let mut proc = spawn_and_verify_port(
            &node,
            &script,
            &dir.join("db.sqlite"),
            &daemon_path,
            &token,
            0,
            &shared,
        )
        .expect("ephemeral fallback should succeed");
        assert!(proc.url.starts_with("http://127.0.0.1:"));
        assert_ne!(proc.url, format!("http://127.0.0.1:{busy_port}"));

        drop(proc.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut exited = false;
        while Instant::now() < deadline {
            if matches!(proc.child.try_wait(), Ok(Some(_))) {
                exited = true;
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        if !exited {
            terminate(proc.child);
            panic!("child should exit promptly on stdin EOF");
        }
        drop(squatter);
        let _ = fs::remove_dir_all(dir);
    }
}
