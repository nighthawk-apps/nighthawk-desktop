use super::*;

/// Read at most `max_bytes` from the end of a miner log so status polls
/// do not load an unbounded file into memory.
pub(super) fn read_log_tail(path: &std::path::Path, max_bytes: u64) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(max_bytes);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = String::new();
    file.read_to_string(&mut buf).ok()?;
    if start > 0
        && let Some(idx) = buf.find('\n')
    {
        buf.drain(..=idx);
    }
    Some(buf)
}

pub(super) fn parse_hashrate(log: &str) -> Option<f64> {
    // miner    speed 10s/60s/15m 6990.2 6976.5 6986.6 H/s
    // Some XMRig builds report in kH/s or MH/s.
    for line in log.lines().rev() {
        if line.contains("speed") && (line.contains("H/s") || line.contains("h/s")) {
            let multiplier = if line.contains("MH/s") || line.contains("Mh/s") {
                1_000_000.0
            } else if line.contains("kH/s") || line.contains("kh/s") || line.contains("KH/s") {
                1_000.0
            } else {
                1.0
            };
            for part in line.split_whitespace() {
                if let Ok(v) = part.parse::<f64>() {
                    let hs = v * multiplier;
                    // L6: reject non-finite and unreasonably large values
                    if hs.is_finite() && hs > 10.0 && hs < 1_000_000_000.0 {
                        return Some(hs);
                    }
                }
            }
        }
    }
    None
}

pub(super) fn xmrig_sidecar_filename() -> &'static str {
    if cfg!(target_os = "windows") {
        "xmrig.exe"
    } else {
        "xmrig"
    }
}

pub(super) fn current_target_triple() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "aarch64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "x86_64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "aarch64-pc-windows-msvc"
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
    )))]
    {
        "unknown"
    }
}

pub(super) fn xmrig_triple_filename() -> String {
    let ext = if cfg!(target_os = "windows") {
        ".exe"
    } else {
        ""
    };
    format!("xmrig-{}{ext}", current_target_triple())
}

/// Resolve the bundled xmrig sidecar path.
///
/// Tauri 2 places `externalBin` sidecars adjacent to `std::env::current_exe()`
/// (`xmrig` on Linux/macOS, `xmrig.exe` on Windows). Checks that location first,
/// then falls back to `BaseDirectory::Resource` and the dev `binaries/` directory.
pub(super) fn resolve_xmrig_candidate(
    current_exe: Option<&std::path::Path>,
    resource_path: Option<&std::path::Path>,
    dev_binaries_dir: Option<&std::path::Path>,
) -> Option<PathBuf> {
    if let Some(exe) = current_exe
        && let Some(dir) = exe.parent()
    {
        let adjacent = dir.join(xmrig_sidecar_filename());
        if adjacent.is_file() {
            return Some(adjacent);
        }
        let adjacent_triple = dir.join(xmrig_triple_filename());
        if adjacent_triple.is_file() {
            return Some(adjacent_triple);
        }
    }
    if let Some(res) = resource_path
        && res.is_file()
    {
        return Some(res.to_path_buf());
    }
    if let Some(bin_dir) = dev_binaries_dir {
        let dev_triple = bin_dir.join(xmrig_triple_filename());
        if dev_triple.is_file() {
            return Some(dev_triple);
        }
        let dev_plain = bin_dir.join(xmrig_sidecar_filename());
        if dev_plain.is_file() {
            return Some(dev_plain);
        }
    }
    None
}

pub(super) fn xmrig_bin(app: &AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let current_exe = std::env::current_exe().ok();
    let res_rel = format!("binaries/{}", xmrig_sidecar_filename());
    let resource_path = app
        .path()
        .resolve(&res_rel, tauri::path::BaseDirectory::Resource)
        .ok();
    let dev_binaries =
        cfg!(debug_assertions).then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries"));
    resolve_xmrig_candidate(
        current_exe.as_deref(),
        resource_path.as_deref(),
        dev_binaries.as_deref(),
    )
    .ok_or_else(|| "bundled xmrig sidecar is missing from the app bundle".to_string())
}

/// Pre-sign SHA-256 of the sidecars under `src-tauri/binaries`: xmrig 6.27.0
/// built from source with donation off by `scripts/build-xmrig.sh` in the
/// `xmrig sidecars` workflow, which prints these hashes in its run summary.
/// Signed macOS builds pass the Team ID check before this list is consulted.
pub(super) const XMRIG_SHA256_ALLOWLIST: &[&str] = &[
    // xmrig-aarch64-apple-darwin
    "65eb426d458dd3382a13892f07a85254cd86932489d2c9b575c285eaecc399b9",
    // xmrig-x86_64-apple-darwin
    "cbaa213bf10051ea5036fc147a7dbc2f0ec56393de074c42651c0bf9672baf55",
    // xmrig-universal-apple-darwin: lipo of the two above, made in release.yml
    "6762adaa789e3cf79c2df9c663110895457e6d6c79ddd12532b8c59aaf6ccf61",
    // xmrig-x86_64-pc-windows-msvc.exe
    "7dffdd0a04a0a1da210574c147c092a956356877949418ba555944c298fa2883",
    // xmrig-x86_64-unknown-linux-gnu
    "107c886c7456c00ab95699d599e73ce2508a481f4f6cbb2336dcb782ecb71422",
];

/// SHA-256 of the sidecars that release.yml signed ad hoc, comma-separated and
/// set only while it compiles the app. Signing changes the file, and an ad hoc
/// signature has no Team ID to check instead.
const XMRIG_SHA256_ADHOC: Option<&str> = option_env!("NIGHTHAWK_XMRIG_SHA256");

/// The sidecar hashes this build accepts: the pre-sign ones plus `adhoc`.
pub(super) fn known_xmrig_hashes(adhoc: Option<&'static str>) -> Vec<&'static str> {
    let adhoc = adhoc.unwrap_or_default().split(',').map(str::trim);
    XMRIG_SHA256_ALLOWLIST
        .iter()
        .copied()
        .chain(adhoc.filter(|hash| !hash.is_empty()))
        .collect()
}

pub(super) fn file_sha256_hex(path: &std::path::Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let bytes = std::fs::read(path).map_err(|e| format!("read xmrig: {e}"))?;
    Ok(hex::encode(Sha256::digest(bytes)))
}

pub(super) fn verify_sha256_allowlist(
    path: &std::path::Path,
    allowed: &[&str],
) -> Result<(), String> {
    let digest = file_sha256_hex(path)?;
    if allowed.iter().any(|known| *known == digest) {
        Ok(())
    } else {
        Err(format!(
            "xmrig at {} has hash {digest}, which is not a known Nighthawk build",
            path.display()
        ))
    }
}

pub(super) fn verify_xmrig_hash(path: &std::path::Path) -> Result<(), String> {
    verify_sha256_allowlist(path, &known_xmrig_hashes(XMRIG_SHA256_ADHOC))
}

/// macOS: verify `xmrig` against the running app bundle's Apple Team ID requirement
/// (`anchor apple generic and certificate leaf[subject.OU] = "<team>"`) so arbitrary
/// third-party or ad-hoc signed binaries cannot pass. Unsigned/ad-hoc dev builds fall
/// through to `verify_xmrig_hash`.
#[cfg(target_os = "macos")]
pub(super) fn macos_codesign_verify_strict(path: &std::path::Path) -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let Ok(out) = Command::new("/usr/bin/codesign")
        .args(["-dvvv"])
        .arg(&exe)
        .stdin(Stdio::null())
        .output()
    else {
        return false;
    };
    let info = String::from_utf8_lossy(&out.stderr);
    let Some(team_id) = info.lines().find_map(|l| {
        let rest = l.strip_prefix("TeamIdentifier=")?.trim();
        if rest.is_empty() || rest.eq_ignore_ascii_case("not set") {
            None
        } else {
            Some(rest.to_string())
        }
    }) else {
        return false;
    };
    if !team_id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return false;
    }
    let req = format!("anchor apple generic and certificate leaf[subject.OU] = \"{team_id}\"");
    Command::new("/usr/bin/codesign")
        .args(["--verify", "--strict", "-R", &req])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// Check `path`, then the caller must spawn that same path. Do not resolve a
/// different path between this call and `Command::spawn`.
pub(super) fn verify_xmrig_for_spawn(path: &std::path::Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if macos_codesign_verify_strict(path) {
        return Ok(());
    }
    verify_xmrig_hash(path)
}

pub(super) fn endpoint_url(raw: &str) -> Result<url::Url, String> {
    let trimmed = raw.trim();
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    url::Url::parse(&with_scheme).map_err(|e| e.to_string())
}

pub(super) fn ip_is_blocked(ip: std::net::IpAddr) -> bool {
    let ip = match ip {
        std::net::IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map(std::net::IpAddr::V4)
            .unwrap_or(std::net::IpAddr::V6(v6)),
        other => other,
    };
    match ip {
        std::net::IpAddr::V4(v4) => {
            v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified()
        }
        std::net::IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() {
                return true;
            }
            let o = v6.octets();
            // fc00::/7 unique-local, fe80::/10 link-local.
            (o[0] & 0xfe) == 0xfc || (o[0] == 0xfe && (o[1] & 0xc0) == 0x80)
        }
    }
}

pub(super) fn url_host_loopback(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(v4)) => v4.is_loopback(),
        Some(url::Host::Ipv6(v6)) => {
            v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
        }
        None => false,
    }
}

/// True when `url` names localhost or a blocked IP literal. Hostnames other
/// than `localhost` are not resolved here: prefs load and save must not query
/// the system resolver, and Tor/Nym leave DNS to the proxy.
pub(super) fn url_host_blocked(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(v4)) => ip_is_blocked(std::net::IpAddr::V4(v4)),
        Some(url::Host::Ipv6(v6)) => ip_is_blocked(std::net::IpAddr::V6(v6)),
        None => true,
    }
}

/// Resolve `host` on the system resolver. A failed or empty lookup is an
/// error so a Direct dial cannot proceed on an unchecked name.
fn resolve_system_addrs(host: &str, port: u16) -> Result<Vec<std::net::IpAddr>, String> {
    use std::net::ToSocketAddrs;
    let addrs = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("could not resolve {host}: {e}"))?;
    let ips: Vec<_> = addrs.map(|addr| addr.ip()).collect();
    if ips.is_empty() {
        return Err(format!("could not resolve {host}"));
    }
    Ok(ips)
}

/// When this process will dial `url` on the clearnet, resolve a hostname
/// locally and refuse a missing answer or a blocked address. Loopback names
/// stay allowed when `allow_loopback` is true. Tor and Nym must not call this.
pub(super) fn validate_direct_dial_host(
    url: &url::Url,
    label: &str,
    allow_loopback: bool,
) -> Result<(), String> {
    if allow_loopback && url_host_loopback(url) {
        return Ok(());
    }
    match url.host() {
        Some(url::Host::Ipv4(_)) | Some(url::Host::Ipv6(_)) => {
            if url_host_blocked(url) {
                return Err(format!(
                    "{label} host is private, link-local, or an IPv4-mapped loopback"
                ));
            }
            Ok(())
        }
        Some(url::Host::Domain(host)) => {
            if host.eq_ignore_ascii_case("localhost") {
                return Err(format!("{label} host is private, link-local, or loopback"));
            }
            let port = url.port_or_known_default().unwrap_or(0);
            let ips = resolve_system_addrs(host, port)?;
            if ips.iter().copied().any(ip_is_blocked) {
                return Err(format!(
                    "{label} host resolves to a private, loopback, link-local, or unspecified address"
                ));
            }
            Ok(())
        }
        None => Err(format!("invalid {label}: missing host")),
    }
}

/// Resolve a Direct-dial URL, reject blocked answers, and return the original
/// URL. The hostname stays in place so TLS SNI and certificate hostname
/// verification still see the name the certificate was issued for. Loopback
/// names stay names when `allow_loopback` is true. Tor and Nym must not call
/// this.
pub(super) fn pin_direct_dial_url(
    url: &url::Url,
    label: &str,
    allow_loopback: bool,
) -> Result<url::Url, String> {
    validate_direct_dial_host(url, label, allow_loopback)?;
    Ok(url.clone())
}

/// Lightwalletd URL the Direct client should dial. Resolves a hostname,
/// rejects blocked answers, and returns the original URL so TLS SNI and
/// certificate hostname verification still use that name.
pub(super) fn pin_direct_lwd_url(raw: &str) -> Result<String, String> {
    let parsed = super::validate_lwd_url(raw)?;
    pin_direct_dial_url(&parsed, "lightwalletd", true)?;
    Ok(raw.trim().to_string())
}

/// Stratum endpoint xmrig should dial on Direct. Resolves a hostname, rejects
/// blocked answers, and returns the original endpoint so TLS certificate
/// verification still uses the pool hostname.
pub(super) fn pin_direct_stratum_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let parsed = endpoint_url(trimmed).map_err(|e| format!("invalid stratum: {e}"))?;
    if url_host_loopback(&parsed) {
        return Ok(trimmed.to_string());
    }
    pin_direct_dial_url(&parsed, "stratum", true)?;
    Ok(trimmed.to_string())
}

pub(super) fn validate_host_port(raw: &str, label: &str) -> Result<(), String> {
    let parsed = endpoint_url(raw).map_err(|e| format!("invalid {label}: {e}"))?;
    if !url_host_loopback(&parsed) && url_host_blocked(&parsed) {
        return Err(format!(
            "{label} host is private, link-local, or an IPv4-mapped loopback"
        ));
    }
    Ok(())
}

/// The proxy that the settings name. xmrig dials [`dialled_proxy`].
pub(super) fn miner_socks5_proxy(prefs: &Prefs, stratum_loopback: bool) -> Option<String> {
    let direct_blocked = prefs.disable_direct_connection || transport_manager::direct_disabled();
    if stratum_loopback || (!direct_blocked && transport_manager::session_direct()) {
        return None;
    }
    match transport_kind_for_prefs(prefs) {
        TransportKind::Nym => {
            let port = if prefs.nym_socks_port == 0 {
                1080
            } else {
                prefs.nym_socks_port
            };
            Some(format!("127.0.0.1:{port}"))
        }
        TransportKind::Tor => {
            let port = if prefs.tor_socks_port == 0 {
                9050
            } else {
                prefs.tor_socks_port
            };
            Some(format!("127.0.0.1:{port}"))
        }
        TransportKind::Direct => None,
    }
}

/// Where a running `proxy` listens. Nym takes a free port when another program
/// holds the configured one, and that program must not get the miner's traffic.
/// When a displaced Nym proxy has stopped, [`transport_manager::loopback_proxy_port`]
/// returns `None`; this refuses the dial instead of falling back to the
/// configured port.
pub(super) fn dialled_proxy(proxy: &str) -> Result<String, String> {
    match proxy
        .rsplit_once(':')
        .map(|(host, port)| (host, port.parse()))
    {
        Some((host, Ok(port))) => {
            let port = transport_manager::loopback_proxy_port(port).ok_or_else(|| {
                "The displaced Nym proxy has stopped; refusing to dial the configured port"
                    .to_string()
            })?;
            Ok(format!("{host}:{port}"))
        }
        _ => Ok(proxy.to_string()),
    }
}

#[tauri::command]
pub async fn mine_status(state: State<'_, AppState>) -> Result<MineStatusDto, String> {
    let prefs = state.prefs.lock().clone();
    let address = if state.wallet.lock().is_some() {
        with_wallet_blocking(&state, |w| {
            Ok(w.primary_deposit_address().unwrap_or_default())
        })
        .await
        .unwrap_or_default()
    } else {
        String::new()
    };
    let mut miner = state.miner.lock();

    if let Some(m) = miner.as_mut() {
        // Reap exited child
        if let Ok(Some(_)) = m.child.try_wait() {
            *miner = None;
            transport_manager::set_allow_unauth_socks_for_miner(false);
        }
    }

    let running = miner.is_some();
    let (threads, stratum, addr, log_path) = if let Some(m) = miner.as_ref() {
        (
            m.threads,
            m.stratum_url.clone(),
            m.address.clone(),
            Some(m.log_path.clone()),
        )
    } else {
        (prefs.mine_threads, prefs.stratum_url.clone(), address, None)
    };

    let last_log = log_path
        .as_ref()
        .and_then(|p| read_log_tail(p, 64 * 1024))
        .unwrap_or_default();
    let last_tail: String = last_log
        .lines()
        .rev()
        .take(12)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n");
    let hashrate_hs = parse_hashrate(&last_log);

    Ok(MineStatusDto {
        running,
        threads,
        stratum_url: stratum,
        address: addr,
        hashrate_hs,
        last_log: last_tail,
    })
}

/// Verify current preferences and direct-disabled state still permit launching
/// the miner with the planned `stratum` endpoint and `expected_proxy`.
pub(super) fn validate_miner_launch_prefs(
    prefs: &Prefs,
    stratum: &str,
    stratum_loopback: bool,
    expected_proxy: Option<&str>,
) -> Result<(), String> {
    let current_proxy = miner_socks5_proxy(prefs, stratum_loopback);
    if !stratum_loopback
        && current_proxy.is_none()
        && (prefs.disable_direct_connection || transport_manager::direct_disabled())
    {
        return Err(
            "Direct connections are disabled; enable Tor or Nym before mining on a remote stratum pool."
                .into(),
        );
    }
    if prefs.stratum_url != stratum || current_proxy.as_deref() != expected_proxy {
        return Err("Mining transport preferences changed while starting miner; retry".into());
    }
    Ok(())
}

/// Store a newly spawned miner handle in `slot`. If a live miner unexpectedly
/// occupies `slot`, kill and reap the newly spawned child, reset
/// `ALLOW_UNAUTH_SOCKS_FOR_MINER`, and return `Err`.
pub(super) fn install_miner_handle(
    slot: &parking_lot::Mutex<Option<MinerHandle>>,
    mut handle: MinerHandle,
    proxy_used: bool,
) -> Result<(), String> {
    let mut miner = slot.lock();
    if let Some(existing) = miner.as_mut() {
        if existing.child.try_wait().ok().flatten().is_none() {
            drop(miner);
            let _ = handle.child.kill();
            let _ = handle.child.wait();
            drop(handle);
            transport_manager::set_allow_unauth_socks_for_miner(false);
            return Err("Miner already running".into());
        }
        // Reap an already-exited handle before activating the new one so its
        // Drop cannot clear `ALLOW_UNAUTH_SOCKS_FOR_MINER` after installation.
        drop(miner.take());
    }
    if proxy_used {
        transport_manager::set_allow_unauth_socks_for_miner(true);
    }
    *miner = Some(handle);
    Ok(())
}

pub(super) fn is_same_app_parent(
    own_exe: Option<&std::path::Path>,
    parent_exe: Option<&std::path::Path>,
) -> bool {
    let Some(parent_exe) = parent_exe else {
        return false;
    };
    if own_exe.is_some() && Some(parent_exe) == own_exe {
        return true;
    }
    // Two AppImage launches mount at different `/tmp/.mount_*` paths,
    // so compare by executable file name when the parent is AppImage-mounted.
    let is_appimage_mount = {
        let mut comps = parent_exe.components();
        matches!(
            (comps.next(), comps.next(), comps.next()),
            (
                Some(std::path::Component::RootDir),
                Some(std::path::Component::Normal(tmp)),
                Some(std::path::Component::Normal(mount)),
            ) if tmp == "tmp" && mount.to_str().is_some_and(|s| s.starts_with(".mount_"))
        )
    };
    is_appimage_mount
        && own_exe
            .and_then(|p| p.file_name())
            .is_some_and(|own_name| parent_exe.file_name() == Some(own_name))
}

/// End the miner although another thread holds `state.miner`. Only a child of this app is ended,
/// so a process id that the system gave to another program since then is safe.
#[cfg(unix)]
pub(crate) fn kill_miner_without_lock(state: &AppState) {
    use sysinfo::{Pid, ProcessesToUpdate, System};
    let pid = Pid::from_u32(state.miner_pid.load(std::sync::atomic::Ordering::SeqCst));
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
    if let Some(process) = system.process(pid)
        && process.parent() == Some(Pid::from_u32(std::process::id()))
    {
        process.kill();
    }
}

/// End the miners that a crashed or killed app left running. They are known by their config
/// file under `app_root`, so no other xmrig is touched, nor one of a second running app.
pub(crate) fn end_leftover_miners(app_root: &std::path::Path) {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut system = System::new();
    // On Linux sysinfo also lists each thread, as a child of its own process. A thread of a
    // miner would look like a miner without an app, and ending it ends the whole miner.
    let what = ProcessRefreshKind::nothing()
        .without_tasks()
        .with_cmd(UpdateKind::Always)
        .with_exe(UpdateKind::Always);
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, what);
    let own_exe = std::env::current_exe().ok();
    for process in system.processes().values() {
        let is_xmrig = process
            .exe()
            .and_then(|p| p.file_name())
            .or_else(|| Some(process.name()))
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.to_ascii_lowercase().starts_with("xmrig"));
        if !is_xmrig {
            continue;
        }
        let uses_our_config = process.cmd().windows(2).any(|args| {
            let config = std::path::Path::new(&args[1]);
            args[0] == "-c" && config.starts_with(app_root) && config.ends_with("xmrig.json")
        });
        let parent = process.parent().and_then(|pid| system.process(pid));
        let app_runs =
            parent.is_some_and(|parent| is_same_app_parent(own_exe.as_deref(), parent.exe()));
        if uses_our_config && !app_runs {
            tracing::warn!("ending a miner that an earlier run left behind");
            process.kill();
        }
    }
}

pub(super) async fn mine_start_with<AddrFut, AddrFn, ProxyFn, PrepareCmdFn>(
    state: &AppState,
    threads: Option<u32>,
    resolve_address: AddrFn,
    ensure_proxy: ProxyFn,
    prepare_cmd: PrepareCmdFn,
) -> Result<(), String>
where
    AddrFut: std::future::Future<Output = Result<String, String>>,
    AddrFn: FnOnce(Option<Arc<DarkfiWalletHandle>>) -> AddrFut,
    ProxyFn: FnOnce(Prefs) -> Result<(), String> + Send + 'static,
    PrepareCmdFn:
        FnOnce(&std::path::Path, &std::path::Path, u32) -> Result<(PathBuf, Command), String>,
{
    let _lifecycle = state.lifecycle_lock.lock().await;
    {
        let mut miner = state.miner.lock();
        if let Some(m) = miner.as_mut()
            && m.child.try_wait().ok().flatten().is_none()
        {
            return Err("Miner already running".into());
        }
        *miner = None;
    }

    let mut prefs = state.prefs.lock().clone();
    let threads = threads.unwrap_or(prefs.mine_threads).clamp(1, 64);
    prefs.mine_threads = threads;
    save_prefs(&prefs).map_err(map_err)?;
    *state.prefs.lock() = prefs.clone();

    let wallet = state.wallet.lock().clone();
    let address = resolve_address(wallet).await?;

    let prefs = state.prefs.lock().clone();
    let stratum = prefs.stratum_url.clone();
    validate_host_port(&stratum, "stratum")?;
    let stratum_loopback = endpoint_url(&stratum)
        .map(|u| url_host_loopback(&u))
        .unwrap_or(false);
    let proxy = miner_socks5_proxy(&prefs, stratum_loopback);
    if !stratum_loopback
        && proxy.is_none()
        && (prefs.disable_direct_connection || transport_manager::direct_disabled())
    {
        return Err(
            "Direct connections are disabled; enable Tor or Nym before mining on a remote stratum pool."
                .into(),
        );
    }
    // Direct xmrig still dials the original hostname so TLS can verify the
    // pool certificate. Resolve first and refuse a blocked answer. Tor and
    // Nym leave DNS to the proxy.
    let xmrig_stratum = if proxy.is_none() && !stratum_loopback {
        pin_direct_stratum_url(&stratum)?
    } else {
        stratum.clone()
    };
    if proxy.is_some() {
        let prefs_for_proxy = prefs.clone();
        tauri::async_runtime::spawn_blocking(move || ensure_proxy(prefs_for_proxy))
            .await
            .map_err(|e| format!("Transport start interrupted: {e}"))??;
    }

    // Re-check current prefs and direct-disabled state right before writing
    // config, enabling unauthenticated local SOCKS5, and spawning xmrig.
    {
        let current_prefs = state.prefs.lock().clone();
        validate_miner_launch_prefs(&current_prefs, &stratum, stratum_loopback, proxy.as_deref())?;
    }

    let root = crate::paths::wallet_data_root();
    let log_path = root.join("xmrig.log");
    let cfg_path = root.join("xmrig.json");
    let mut pool = serde_json::json!({
        "url": xmrig_stratum,
        "user": address,
        "pass": "x",
        "keepalive": true,
        "tls": !stratum_loopback
    });
    let proxy_used = proxy.is_some();
    if let Some(ref socks5) = proxy {
        pool["socks5"] = serde_json::json!(dialled_proxy(socks5)?);
    }
    let cfg = serde_json::json!({
        "donate-level": 0,
        "donate-over-proxy": 0,
        "cpu": {
            "enabled": true,
            "yield": false,
            "max-threads-hint": 100
        },
        "pools": [pool],
        "print-time": 15
    });
    let cfg_bytes = serde_json::to_vec_pretty(&cfg).map_err(map_err)?;
    crate::paths::write_atomic(&cfg_path, &cfg_bytes, true).map_err(map_err)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let _ = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(&log_path);
    }

    let (bin, mut cmd) = prepare_cmd(&cfg_path, &log_path, threads)?;
    {
        let final_prefs = state.prefs.lock().clone();
        validate_miner_launch_prefs(&final_prefs, &stratum, stratum_loopback, proxy.as_deref())?;
    }
    if proxy_used {
        transport_manager::set_allow_unauth_socks_for_miner(true);
    }
    let child = cmd.spawn().map_err(|e| {
        if proxy_used {
            transport_manager::set_allow_unauth_socks_for_miner(false);
        }
        format!("Failed to start xmrig ({bin:?}): {e}")
    })?;

    let child_pid = child.id();
    install_miner_handle(
        &state.miner,
        MinerHandle {
            child,
            threads,
            stratum_url: stratum,
            address,
            log_path,
        },
        proxy_used,
    )?;
    state
        .miner_pid
        .store(child_pid, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn mine_start(
    app: AppHandle,
    state: State<'_, AppState>,
    threads: Option<u32>,
) -> Result<(), String> {
    mine_start_with(
        state.inner(),
        threads,
        |wallet| async move {
            let handle = wallet.ok_or_else(|| "Wallet locked".to_string())?;
            tauri::async_runtime::spawn_blocking(move || {
                handle.primary_deposit_address().map_err(ffi_err)
            })
            .await
            .map_err(|e| format!("Wallet operation interrupted: {e}"))?
        },
        |prefs_for_proxy| {
            let desired = transport_kind_for_prefs(&prefs_for_proxy);
            let proxy_missing = match desired {
                TransportKind::Nym => !is_nym_running(),
                TransportKind::Tor => !is_arti_running(),
                TransportKind::Direct => false,
            };
            if proxy_missing {
                start_miner_proxy(&prefs_for_proxy)?;
            }
            Ok(())
        },
        |cfg_path, log_path, threads| {
            let bin = xmrig_bin(&app)?;
            let mut cmd = Command::new(&bin);
            cmd.arg("-c")
                .arg(cfg_path)
                .arg("--log-file")
                .arg(log_path)
                .arg(format!("--threads={threads}"))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            // Verify this path, then spawn it. Do not resolve a different path here.
            verify_xmrig_for_spawn(&bin)?;
            Ok((bin, cmd))
        },
    )
    .await
}

/// Start the proxy the miner needs. The network choice stays as it is, so a chat that runs on
/// the direct fallback must keep saying so.
pub(super) fn start_miner_proxy(prefs: &Prefs) -> Result<(), String> {
    let chat_is_direct = super::chat_session_direct();
    let started = apply_transport_for_prefs(None, prefs);
    super::set_chat_session_direct(chat_is_direct);
    started
}

pub(super) async fn mine_stop_inner(state: &AppState) -> Result<(), String> {
    // Kill any running miner immediately before waiting on lifecycle_lock
    // (e.g., during a slow wallet reopen in set_prefs).
    stop_miner_if_running(state);
    // Acquire lifecycle_lock to serialize with any in-flight mine_start and
    // repeat cleanup cleanly in case a handle was installed while we waited.
    let _lifecycle = state.lifecycle_lock.lock().await;
    stop_miner_if_running(state);
    Ok(())
}

#[tauri::command]
pub async fn mine_stop(state: State<'_, AppState>) -> Result<(), String> {
    mine_stop_inner(state.inner()).await
}
