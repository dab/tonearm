//! Finds Plex servers on the local network by asking aloud, the way Plex's own apps do.
//! Nothing private is sent.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub id: String,
    pub name: String,
    pub base: String,
}

const PORT: u16 = 32414;
const GROUP: Ipv4Addr = Ipv4Addr::new(239, 0, 0, 250);

fn parse(reply: &str, from: IpAddr) -> Option<Found> {
    let field = |name: &str| {
        reply.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.trim().eq_ignore_ascii_case(name).then(|| v.trim().to_string())
        })
    };
    if field("Content-Type")? != "plex/media-server" {
        return None;
    }
    let port: u16 = field("Port")?.parse().ok()?;
    Some(Found {
        id: field("Resource-Identifier")?,
        name: field("Name").filter(|n| !n.is_empty()).unwrap_or_else(|| "Plex server".into()),
        base: format!("http://{}", SocketAddr::new(from, port)),
    })
}

fn ask(address: Ipv4Addr, broadcast: Option<Ipv4Addr>, wait: Duration) -> std::io::Result<Vec<Found>> {
    // Bound to one adapter at a time: otherwise a VPN or virtual adapter can swallow the question.
    let socket = UdpSocket::bind((address, 0))?;
    socket.set_broadcast(true)?;
    for to in [Some(GROUP), broadcast].into_iter().flatten() {
        let _ = socket.send_to(b"M-SEARCH * HTTP/1.1\r\n\r\n", (to, PORT));
    }
    let end = Instant::now() + wait;
    let mut found = Vec::new();
    let mut buffer = [0u8; 2048];
    loop {
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(found);
        }
        socket.set_read_timeout(Some(left))?;
        // Windows reports unreachable hosts as read errors; keep listening until time is up.
        if let Ok((n, from)) = socket.recv_from(&mut buffer) {
            found.extend(parse(&String::from_utf8_lossy(&buffer[..n]), from.ip()));
        }
    }
}

/// Blocks for `wait`. Every adapter is asked at the same time.
pub fn servers(wait: Duration) -> Vec<Found> {
    let threads: Vec<_> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.addr {
            if_addrs::IfAddr::V4(a) if !a.ip.is_loopback() => Some((a.ip, a.broadcast)),
            _ => None,
        })
        .map(|(ip, broadcast)| std::thread::spawn(move || ask(ip, broadcast, wait).unwrap_or_default()))
        .collect();
    let mut all = HashMap::new();
    for f in threads.into_iter().filter_map(|t| t.join().ok()).flatten() {
        all.entry(f.id.clone()).or_insert(f);
    }
    let mut list: Vec<Found> = all.into_values().collect();
    list.sort_by(|a, b| a.name.cmp(&b.name));
    list
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_server_and_ignores_players() {
        let from = IpAddr::from([192, 168, 1, 5]);
        let reply = "HTTP/1.0 200 OK\r\nContent-Type: plex/media-server\r\nName: Home: NAS\r\nPort: 32400\r\nResource-Identifier: abc\r\n";
        assert_eq!(
            parse(reply, from),
            Some(Found { id: "abc".into(), name: "Home: NAS".into(), base: "http://192.168.1.5:32400".into() })
        );
        assert_eq!(parse(&reply.replace("media-server", "media-player"), from), None);
        assert_eq!(parse("nonsense", from), None);
    }
}
