//! Connect-time DNS pinning for Direct (clearnet) lightwalletd dials.
//!
//! blackhawk dials a Direct lightwalletd with `TcpStream::connect((host, port))`,
//! which resolves the hostname itself. A check that resolves a name earlier and
//! then hands blackhawk the same hostname therefore leaves a DNS-rebinding
//! window: the second lookup can answer with a private or loopback address.
//!
//! For a Direct dial of a remote hostname, desktop instead hands blackhawk
//! `socks5://127.0.0.1:<port>/https://<host>:<port>`. blackhawk connects to this
//! loopback SOCKS5 proxy and sends it the destination hostname. The proxy
//! resolves that name once, refuses the dial if the lookup fails or any answer
//! is loopback, private, link-local, or unspecified, and connects to one of the
//! checked addresses. The hostname stays in the URL, so TLS SNI and the
//! certificate pin check still see the name. Nothing here resolves DNS while a
//! wallet opens or settings are saved, so a Direct wallet still opens offline.

use super::mining::ip_is_blocked;
use std::io::{Read, Write};
use std::net::{IpAddr, Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::OnceLock;
use std::time::Duration;

/// Resolves a hostname to IP addresses. Tests pass a stub so they never query
/// live DNS.
pub(super) type Resolver = fn(&str, u16) -> Result<Vec<IpAddr>, String>;

const IO_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// System resolver used by the running app.
fn system_resolver(host: &str, port: u16) -> Result<Vec<IpAddr>, String> {
    let addrs = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("could not resolve {host}: {e}"))?;
    Ok(addrs.map(|addr| addr.ip()).collect())
}

#[cfg(test)]
static TEST_RESOLVER: parking_lot::Mutex<Option<Resolver>> = parking_lot::Mutex::new(None);

/// Install a stub resolver for tests. `None` restores the system resolver.
#[cfg(test)]
pub(super) fn set_test_resolver(resolver: Option<Resolver>) {
    *TEST_RESOLVER.lock() = resolver;
}

pub(super) fn active_resolver() -> Resolver {
    #[cfg(test)]
    if let Some(resolver) = *TEST_RESOLVER.lock() {
        return resolver;
    }
    system_resolver
}

/// Resolve `host` once and return the addresses to dial, or an error when the
/// lookup fails, returns nothing, or any answer is blocked.
pub(super) fn checked_dial_addrs(
    host: &str,
    port: u16,
    resolver: Resolver,
) -> Result<Vec<SocketAddr>, String> {
    let host = host.trim_matches(['[', ']']);
    if host.eq_ignore_ascii_case("localhost") {
        return Err("direct dial refused: localhost".into());
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if ip_is_blocked(ip) {
            return Err(format!(
                "direct dial refused: {host} is a private, loopback, link-local, or unspecified address"
            ));
        }
        return Ok(vec![SocketAddr::new(ip, port)]);
    }
    let ips = resolver(host, port)?;
    if ips.is_empty() {
        return Err(format!("could not resolve {host}"));
    }
    if ips.iter().copied().any(ip_is_blocked) {
        return Err(format!(
            "{host} resolves to a private, loopback, link-local, or unspecified address"
        ));
    }
    Ok(ips
        .into_iter()
        .map(|ip| SocketAddr::new(ip, port))
        .collect())
}

fn read_exact(stream: &mut TcpStream, buf: &mut [u8]) -> std::io::Result<()> {
    stream.read_exact(buf)
}

fn reply(stream: &mut TcpStream, code: u8) {
    let _ = stream.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
}

fn relay(mut from: TcpStream, mut to: TcpStream) {
    let _ = std::io::copy(&mut from, &mut to);
    let _ = to.shutdown(Shutdown::Write);
    let _ = from.shutdown(Shutdown::Read);
}

/// Handle one SOCKS5 CONNECT from blackhawk.
pub(super) fn serve_socks5(mut client: TcpStream, resolver: Resolver) {
    let _ = client.set_read_timeout(Some(IO_TIMEOUT));
    let _ = client.set_write_timeout(Some(IO_TIMEOUT));
    let mut head = [0u8; 2];
    if read_exact(&mut client, &mut head).is_err() || head[0] != 5 {
        return;
    }
    let mut methods = vec![0u8; head[1] as usize];
    if read_exact(&mut client, &mut methods).is_err() {
        return;
    }
    if client.write_all(&[5, 0]).is_err() {
        return;
    }
    let mut req = [0u8; 4];
    if read_exact(&mut client, &mut req).is_err() || req[0] != 5 {
        return;
    }
    if req[1] != 1 {
        reply(&mut client, 7);
        return;
    }
    let host = match req[3] {
        1 => {
            let mut b = [0u8; 4];
            if read_exact(&mut client, &mut b).is_err() {
                return;
            }
            IpAddr::from(b).to_string()
        }
        4 => {
            let mut b = [0u8; 16];
            if read_exact(&mut client, &mut b).is_err() {
                return;
            }
            IpAddr::from(b).to_string()
        }
        3 => {
            let mut len = [0u8; 1];
            if read_exact(&mut client, &mut len).is_err() {
                return;
            }
            let mut name = vec![0u8; len[0] as usize];
            if read_exact(&mut client, &mut name).is_err() {
                return;
            }
            match String::from_utf8(name) {
                Ok(name) => name,
                Err(_) => {
                    reply(&mut client, 1);
                    return;
                }
            }
        }
        _ => {
            reply(&mut client, 8);
            return;
        }
    };
    let mut port_bytes = [0u8; 2];
    if read_exact(&mut client, &mut port_bytes).is_err() {
        return;
    }
    let port = u16::from_be_bytes(port_bytes);

    let addrs = match checked_dial_addrs(&host, port, resolver) {
        Ok(addrs) => addrs,
        Err(e) => {
            tracing::warn!(target: "direct-pin", "refusing Direct lightwalletd dial: {e}");
            reply(&mut client, 2);
            return;
        }
    };
    let mut upstream = None;
    for addr in &addrs {
        if let Ok(stream) = TcpStream::connect_timeout(addr, CONNECT_TIMEOUT) {
            upstream = Some(stream);
            break;
        }
    }
    let Some(upstream) = upstream else {
        reply(&mut client, 4);
        return;
    };
    let _ = upstream.set_nodelay(true);
    // The handshake timeouts must not cut an idle but healthy gRPC stream.
    let _ = client.set_read_timeout(None);
    let _ = client.set_write_timeout(None);
    reply(&mut client, 0);
    let (Ok(client_read), Ok(upstream_write)) = (client.try_clone(), upstream.try_clone()) else {
        return;
    };
    std::thread::spawn(move || relay(client_read, upstream_write));
    relay(upstream, client);
}

fn spawn_proxy(listener: TcpListener) {
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            std::thread::spawn(move || serve_socks5(stream, active_resolver()));
        }
    });
}

/// Loopback port of the process-wide pinning proxy, started on first use.
fn proxy_port() -> Result<u16, String> {
    static PORT: OnceLock<Result<u16, String>> = OnceLock::new();
    PORT.get_or_init(|| {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("could not start the Direct dial proxy: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("could not start the Direct dial proxy: {e}"))?
            .port();
        spawn_proxy(listener);
        Ok(port)
    })
    .clone()
}

/// URL blackhawk should dial for a Direct lightwalletd connection.
///
/// Loopback servers and public IP literals are dialled as given (an IP literal
/// cannot be rebound). A remote hostname is routed through the pinning proxy,
/// with the explicit port filled in, so the checked address is the one dialled
/// and the hostname still reaches TLS as SNI. Does not resolve DNS.
pub(super) fn direct_pinned_lwd_url(raw: &str) -> Result<String, String> {
    let parsed = super::validate_lwd_url(raw)?;
    if super::url_host_loopback(&parsed) {
        return Ok(raw.trim().to_string());
    }
    match parsed.host() {
        Some(url::Host::Ipv4(_)) | Some(url::Host::Ipv6(_)) => {
            if super::url_host_blocked(&parsed) {
                return Err("lightwalletd host is private, link-local, or loopback".into());
            }
            Ok(raw.trim().to_string())
        }
        Some(url::Host::Domain(host)) => {
            let port = parsed
                .port_or_known_default()
                .ok_or_else(|| "lightwalletd URL has no port".to_string())?;
            let proxy = proxy_port()?;
            Ok(format!("socks5://127.0.0.1:{proxy}/https://{host}:{port}"))
        }
        None => Err("invalid lightwalletd: missing host".into()),
    }
}

/// Serializes tests that install a stub resolver.
#[cfg(test)]
pub(super) static RESOLVER_TEST_LOCK: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

/// Stub resolver: fixed answers, and an error for every other name, so a test
/// that reaches an unexpected name fails instead of querying live DNS.
#[cfg(test)]
pub(super) fn stub_resolver(host: &str, _port: u16) -> Result<Vec<IpAddr>, String> {
    let ip = |s: &str| s.parse::<IpAddr>().unwrap();
    match host {
        "lwd.example" | "pool.example" | "example.com" | "testnet.lightwalletd.com" => {
            Ok(vec![ip("93.184.216.34")])
        }
        "rebind.example" | "localtest.me" => Ok(vec![ip("127.0.0.1")]),
        "private.example" => Ok(vec![ip("10.0.0.5")]),
        "mixed.example" => Ok(vec![ip("93.184.216.34"), ip("192.168.1.1")]),
        "mapped.example" => Ok(vec![ip("::ffff:127.0.0.1")]),
        "empty.example" => Ok(vec![]),
        _ => Err(format!(
            "could not resolve {host}: stub resolver has no answer"
        )),
    }
}
