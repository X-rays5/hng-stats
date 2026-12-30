use futures::future::join_all;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;
use tracing::{info, warn};

use crate::cache::Cache;
use crate::chat::{IrcProbeResult, derive_irc_password, irc_channels_for_war, probe_irc_server};
use crate::geo::enrich_server_samples;
use crate::hng::client::{
    HOSTING_CENTERS_TIMEOUT, HngClient, HngSession, HostingCenterInfoData, MonitorLoad,
    MonitorWaitingTime, REQUEST_TIMEOUT, SERVER_INFO_TIMEOUT, TCP_CONNECT_TIMEOUT, WAR_MAP_TIMEOUT,
    WarMapData, login_hng, parse_zulu_ms,
};
use crate::models::{
    DiscoveredServers, GameServerInfo, IrcStats, MonitorHostingSummary, MonitorSnapshot,
    MonitorWaitingSummary, ServerAddress, ServerDetails, ServerStatusSample, Snapshot,
    WarMapActionGame, WarMapAssaultTeamCount, WarMapBattleLine, WarMapBattleResources,
    WarMapBattlefield, WarMapFactionResources, WarMapResourceCount, WarMapSkirmish, WarMapSnapshot,
    WarMapSupplyLine, WarStats,
};
use crate::net::BufferedTcp;
use crate::settings::{SettingsDiscovery, address_to_string};

pub const HTTP_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
pub const CHAT_TCP_PROBE_TIMEOUT: Duration = Duration::from_secs(6);

// HNG Sync measures hosting-center connectivity with ICMP echo (IcmpSendEcho2).
// Use an unprivileged ICMP datagram socket directly instead of spawning ping.
const ICMP_PING_TIMEOUT: Duration = Duration::from_millis(2000);

fn icmp_checksum(data: &[u8]) -> u16 {
    let mut sum: u32 = 0;
    for chunk in data.chunks(2) {
        let word = if chunk.len() == 2 {
            u16::from_be_bytes([chunk[0], chunk[1]])
        } else {
            u16::from_be_bytes([chunk[0], 0])
        };
        sum += word as u32;
    }
    while (sum >> 16) != 0 {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    !(sum as u16)
}

fn icmp_echo_request(identifier: u16, sequence: u16, payload_len: usize) -> Vec<u8> {
    let mut packet = Vec::with_capacity(8 + payload_len);
    packet.extend_from_slice(&[8, 0, 0, 0]);
    packet.extend_from_slice(&identifier.to_be_bytes());
    packet.extend_from_slice(&sequence.to_be_bytes());
    for i in 0..payload_len {
        packet.push((i % 251) as u8);
    }
    let checksum = icmp_checksum(&packet);
    packet[2..4].copy_from_slice(&checksum.to_be_bytes());
    packet
}

fn is_icmp_echo_reply(packet: &[u8], expected_sequence: u16) -> bool {
    // DGRAM ICMP replies start at the ICMP header; tolerate an IPv4 header too.
    let icmp = match packet.first() {
        Some(first) if first >> 4 == 4 => {
            let ihl = usize::from(first & 0x0f) * 4;
            match packet.get(ihl..) {
                Some(rest) => rest,
                None => return false,
            }
        }
        Some(_) => packet,
        None => return false,
    };
    icmp.len() >= 8 && icmp[0] == 0 && u16::from_be_bytes([icmp[6], icmp[7]]) == expected_sequence
}

async fn resolve_ipv4(host: &str) -> Option<std::net::Ipv4Addr> {
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        return Some(ip);
    }
    tokio::net::lookup_host((host, 0))
        .await
        .ok()?
        .find_map(|addr| match addr.ip() {
            std::net::IpAddr::V4(ip) => Some(ip),
            std::net::IpAddr::V6(_) => None,
        })
}

async fn ping_host_latency(host: &str) -> Option<i64> {
    let host = host.trim();
    if host.is_empty() {
        return None;
    }
    let ip = resolve_ipv4(host).await?;
    let raw = socket2::Socket::new(
        socket2::Domain::IPV4,
        socket2::Type::DGRAM,
        Some(socket2::Protocol::ICMPV4),
    )
    .ok()?;
    raw.set_nonblocking(true).ok()?;
    let std_socket: std::net::UdpSocket = raw.into();
    let socket = tokio::net::UdpSocket::from_std(std_socket).ok()?;

    let sequence = 1u16;
    let identifier = std::process::id() as u16;
    let request = icmp_echo_request(identifier, sequence, 32);
    let destination = std::net::SocketAddr::from((ip, 0));
    let started = Instant::now();
    socket.send_to(&request, destination).await.ok()?;

    let mut buffer = [0u8; 512];
    loop {
        let elapsed = started.elapsed();
        if elapsed >= ICMP_PING_TIMEOUT {
            return None;
        }
        let remaining = ICMP_PING_TIMEOUT - elapsed;
        let received = tokio::time::timeout(remaining, socket.recv_from(&mut buffer))
            .await
            .ok()?
            .ok()?;
        if is_icmp_echo_reply(&buffer[..received.0], sequence) {
            return Some(started.elapsed().as_millis() as i64);
        }
    }
}

#[derive(Debug, Clone)]
struct GameProbe {
    addr: ServerAddress,
    sample: ServerStatusSample,
    info: Option<GameServerInfo>,
}

fn error_message(err: &anyhow::Error) -> String {
    err.to_string()
}

pub(crate) fn split_host_port(value: &str, default_port: u16) -> ServerAddress {
    if let Some(idx) = value.rfind(':') {
        if idx > 0 {
            if let Ok(port) = value[idx + 1..].parse::<u16>() {
                if port > 0 {
                    return ServerAddress {
                        host: value[..idx].to_string(),
                        port,
                    };
                }
            }
        }
    }
    ServerAddress {
        host: value.to_string(),
        port: default_port,
    }
}

async fn probe_game_server(addr: &ServerAddress) -> GameProbe {
    let address = address_to_string(addr);
    let started = Instant::now();
    let mut tcp_connected = false;
    match HngClient::connect(addr, TCP_CONNECT_TIMEOUT).await {
        Ok(mut client) => {
            tcp_connected = true;
            match client.query_server_info(SERVER_INFO_TIMEOUT).await {
                Ok(info) => {
                    let latency_ms = started.elapsed().as_millis() as i64;
                    let sample = ServerStatusSample {
                        server_type: "game".to_string(),
                        host: addr.host.clone(),
                        port: addr.port,
                        address,
                        status: "up".to_string(),
                        latency_ms: Some(latency_ms),
                        version: Some(info.version.clone()),
                        server_time: Some(info.servertime.clone()),
                        online_players: Some(info.onlineplayers),
                        players_in_war: Some(info.players_in_war),
                        error: None,
                        ..Default::default()
                    };
                    client.close();
                    GameProbe {
                        addr: addr.clone(),
                        sample,
                        info: Some(info),
                    }
                }
                Err(err) => {
                    let latency_ms = started.elapsed().as_millis() as i64;
                    client.close();
                    GameProbe {
                        addr: addr.clone(),
                        sample: ServerStatusSample {
                            server_type: "game".to_string(),
                            host: addr.host.clone(),
                            port: addr.port,
                            address,
                            status: "degraded".to_string(),
                            latency_ms: Some(latency_ms),
                            error: Some(error_message(&err)),
                            ..Default::default()
                        },
                        info: None,
                    }
                }
            }
        }
        Err(err) => GameProbe {
            addr: addr.clone(),
            sample: ServerStatusSample {
                server_type: "game".to_string(),
                host: addr.host.clone(),
                port: addr.port,
                address,
                status: if tcp_connected { "degraded" } else { "down" }.to_string(),
                latency_ms: Some(started.elapsed().as_millis() as i64),
                error: Some(error_message(&err)),
                ..Default::default()
            },
            info: None,
        },
    }
}

async fn probe_http_server(
    client: &reqwest::Client,
    server_type: &str,
    label: &str,
    host: &str,
    port: u16,
    url: &str,
    method: reqwest::Method,
    file_server: bool,
) -> ServerStatusSample {
    let started = Instant::now();
    let address = if file_server {
        format!("{host}:{port}")
    } else {
        url.to_string()
    };
    let result = tokio::time::timeout(HTTP_PROBE_TIMEOUT, async {
        let builder = client
            .request(method, url)
            .header("user-agent", "hng-stats/0.1");
        let response = builder
            .send()
            .await
            .map_err(|e| format!("request failed: {e}"))?;
        let status = response.status().as_u16() as i64;
        drop(response);
        Ok::<i64, String>(status)
    })
    .await;
    match result {
        Ok(Ok(status)) => {
            let ok = if file_server {
                (200..400).contains(&status)
            } else {
                status < 500
            };
            ServerStatusSample {
                server_type: server_type.to_string(),
                host: host.to_string(),
                port,
                address,
                label: Some(label.to_string()),
                status: if ok { "up" } else { "degraded" }.to_string(),
                latency_ms: Some(started.elapsed().as_millis() as i64),
                http_status: Some(status),
                details: Some(ServerDetails {
                    url: Some(url.to_string()),
                    ..Default::default()
                }),
                error: if ok {
                    None
                } else {
                    Some(format!("HTTP {status}"))
                },
                ..Default::default()
            }
        }
        Ok(Err(message)) => ServerStatusSample {
            server_type: server_type.to_string(),
            host: host.to_string(),
            port,
            address,
            label: Some(label.to_string()),
            status: "down".to_string(),
            latency_ms: Some(started.elapsed().as_millis() as i64),
            details: Some(ServerDetails {
                url: Some(url.to_string()),
                ..Default::default()
            }),
            error: Some(message),
            ..Default::default()
        },
        Err(_) => ServerStatusSample {
            server_type: server_type.to_string(),
            host: host.to_string(),
            port,
            address,
            label: Some(label.to_string()),
            status: "down".to_string(),
            latency_ms: Some(started.elapsed().as_millis() as i64),
            details: Some(ServerDetails {
                url: Some(url.to_string()),
                ..Default::default()
            }),
            error: Some("HTTP probe timed out".to_string()),
            ..Default::default()
        },
    }
}

async fn probe_tcp_reachable(addr: &ServerAddress) -> ServerStatusSample {
    let address = address_to_string(addr);
    let started = Instant::now();
    match BufferedTcp::connect(&addr.host, addr.port, CHAT_TCP_PROBE_TIMEOUT).await {
        Ok(_) => ServerStatusSample {
            server_type: "chat".to_string(),
            host: addr.host.clone(),
            port: addr.port,
            address,
            status: "degraded".to_string(),
            latency_ms: Some(started.elapsed().as_millis() as i64),
            error: Some("Chat auth skipped (no game session)".to_string()),
            ..Default::default()
        },
        Err(err) => ServerStatusSample {
            server_type: "chat".to_string(),
            host: addr.host.clone(),
            port: addr.port,
            address,
            status: "down".to_string(),
            latency_ms: Some(started.elapsed().as_millis() as i64),
            error: Some(err.to_string()),
            ..Default::default()
        },
    }
}

fn canonical_wait_float(value: f32) -> u32 {
    if value.is_nan() {
        return u32::MAX;
    }
    if value == 0.0 {
        return 0;
    }
    value.to_bits()
}

pub fn dedupe_waiting_times(waiting_times: &[MonitorWaitingTime]) -> Vec<MonitorWaitingTime> {
    let mut groups: HashMap<String, MonitorWaitingTime> = HashMap::new();
    for waiting in waiting_times {
        let key = format!(
            "{}|{}|{}|{}|{}|{}|{}|{}",
            waiting.character_template_id,
            waiting.faction_template_id,
            waiting.command_template_id,
            waiting.mission_type_mask,
            waiting.mission_preset_id,
            waiting.player_tier,
            if waiting.only_war_missions { 1 } else { 0 },
            canonical_wait_float(waiting.average_waiting_time)
        );
        match groups.get(&key) {
            Some(existing) if existing.count >= waiting.count => {}
            _ => {
                groups.insert(key, waiting.clone());
            }
        }
    }
    groups.into_values().collect()
}

/// Faction online counts reported by the game monitor for the active war.
/// Template id 0 (players without a war faction) is intentionally excluded;
/// callers derive that bucket from total online minus the three factions.
pub(crate) fn monitor_faction_online(
    monitor: Option<&MonitorSnapshot>,
    active_war_name: Option<&str>,
) -> HashMap<i64, i64> {
    let Some(monitor) = monitor else {
        return HashMap::new();
    };
    let war = active_war_name
        .and_then(|name| monitor.wars.iter().find(|war| war.name == name))
        .or_else(|| (monitor.wars.len() == 1).then(|| &monitor.wars[0]));
    let Some(war) = war else {
        return HashMap::new();
    };
    let mut counts: HashMap<i64, i64> = HashMap::new();
    for faction in &war.factions {
        if faction.faction_template_id > 0 {
            let entry = counts.entry(faction.faction_template_id).or_insert(0);
            *entry += faction.players_online.max(0);
        }
    }
    counts
}

/// Apply the game monitor's authoritative per-faction online counts to the
/// snapshot's active war factions and recompute `players_in_war`.
pub(crate) fn apply_monitor_faction_online(
    snapshot: &mut Snapshot,
    monitor: &MonitorSnapshot,
) -> bool {
    let war_name = snapshot.wars.first().map(|war| war.name.clone());
    let counts = monitor_faction_online(Some(monitor), war_name.as_deref());
    if counts.is_empty() {
        return false;
    }
    let mut changed = false;
    for war in &mut snapshot.wars {
        for faction in &mut war.factions {
            if let Some(count) = counts.get(&faction.faction_template_id) {
                if faction.irc_online != Some(*count) {
                    faction.irc_online = Some(*count);
                    changed = true;
                }
            }
        }
    }
    let faction_counts: Vec<i64> = snapshot
        .wars
        .iter()
        .flat_map(|war| war.factions.iter().filter_map(|faction| faction.irc_online))
        .collect();
    if !faction_counts.is_empty() {
        let total: i64 = faction_counts.into_iter().sum();
        if snapshot.players_in_war != Some(total) {
            snapshot.players_in_war = Some(total);
            changed = true;
        }
    }
    changed
}

pub(crate) fn build_monitor_snapshot(monitor: Option<MonitorLoad>) -> Option<MonitorSnapshot> {
    let monitor = monitor?;
    let hosting = MonitorHostingSummary {
        centers: monitor.hosting_centers.len() as i64,
        free: monitor.hosting_centers.iter().map(|h| h.free).sum(),
        busy: monitor.hosting_centers.iter().map(|h| h.busy).sum(),
        reserved: monitor.hosting_centers.iter().map(|h| h.reserved).sum(),
        running_servers: monitor
            .hosting_centers
            .iter()
            .map(|h| h.running_servers.len() as i64)
            .sum(),
        players: monitor.hosting_centers.iter().map(|h| h.players).sum(),
    };
    let waiting_groups = dedupe_waiting_times(&monitor.waiting_times);
    let waiting_count: i64 = waiting_groups.iter().map(|w| w.count.max(0)).sum();
    let finite_wait_groups: Vec<&MonitorWaitingTime> = waiting_groups
        .iter()
        .filter(|w| w.average_waiting_time.is_finite())
        .collect();
    let weighted_wait: f64 = finite_wait_groups
        .iter()
        .map(|w| w.average_waiting_time as f64 * w.count.max(1) as f64)
        .sum();
    let weight_total: i64 = finite_wait_groups.iter().map(|w| w.count.max(1)).sum();
    let avg_wait = if !finite_wait_groups.is_empty() && weight_total > 0 {
        let value = weighted_wait / weight_total as f64;
        value.is_finite().then_some(value)
    } else {
        None
    };

    Some(MonitorSnapshot {
        players_in_queue: monitor.players_in_queue,
        sessions: monitor.concurrent_sessions,
        action_sessions: monitor.concurrent_action_sessions,
        lobby_sessions: (monitor.concurrent_sessions - monitor.concurrent_action_sessions).max(0),
        wars: monitor.wars,
        hosting,
        waiting: MonitorWaitingSummary {
            entries: waiting_groups.len() as i64,
            count: waiting_count,
            avg_wait,
        },
        auto_generated: monitor.auto_generated_missions,
        currency: monitor.currency,
    })
}

async fn collect_action_servers(
    session: &mut HngSession,
    servers: &mut Vec<ServerStatusSample>,
) -> Option<MonitorLoad> {
    let mut hosting_centers: Vec<HostingCenterInfoData> = Vec::new();
    let mut monitor: Option<MonitorLoad> = None;
    let mut hosting_error: Option<String> = None;
    let mut monitor_error: Option<String> = None;

    match session
        .client
        .query_hosting_centers(HOSTING_CENTERS_TIMEOUT)
        .await
    {
        Ok(centers) => hosting_centers = centers,
        Err(err) => hosting_error = Some(err.to_string()),
    }
    match session
        .client
        .query_monitor_load(crate::hng::client::MONITOR_LOAD_TIMEOUT)
        .await
    {
        Ok(load) => monitor = Some(load),
        Err(err) => monitor_error = Some(err.to_string()),
    }

    let monitor_by_name: HashMap<String, crate::hng::client::MonitorHostingCenter> = monitor
        .as_ref()
        .map(|m| {
            m.hosting_centers
                .iter()
                .map(|h| (h.name.clone(), h.clone()))
                .collect()
        })
        .unwrap_or_default();

    let ping_latencies = join_all(hosting_centers.iter().map(|hc| {
        let addr = split_host_port(&hc.ping_service_connect, 25000);
        async move { ping_host_latency(&addr.host).await }
    }))
    .await;

    for (index, hc) in hosting_centers.iter().enumerate() {
        let addr = split_host_port(&hc.ping_service_connect, 25000);
        let mon = monitor_by_name.get(&hc.name);
        let status = if mon.is_some() { "up" } else { "degraded" };
        let error = if mon.is_some() {
            None
        } else if monitor.is_some() {
            Some("Not reported by monitor".to_string())
        } else if let Some(err) = &monitor_error {
            Some(format!("Monitor data unavailable: {err}"))
        } else {
            Some("Monitor data unavailable".to_string())
        };
        servers.push(ServerStatusSample {
            server_type: "action".to_string(),
            host: addr.host,
            port: addr.port,
            address: hc.ping_service_connect.clone(),
            label: Some(hc.name.clone()),
            status: status.to_string(),
            latency_ms: ping_latencies[index],
            details: mon.map(|m| ServerDetails {
                free: Some(m.free),
                busy: Some(m.busy),
                reserved: Some(m.reserved),
                running_servers: Some(m.running_servers.len() as i64),
                players: Some(m.players),
                ..Default::default()
            }),
            error,
            ..Default::default()
        });
    }

    if hosting_centers.is_empty() {
        if let Some(err) = hosting_error {
            servers.push(ServerStatusSample {
                server_type: "action".to_string(),
                host: "hosting-centers".to_string(),
                port: 0,
                address: "hosting center directory".to_string(),
                label: Some("hosting centers".to_string()),
                status: "down".to_string(),
                latency_ms: None,
                error: Some(err),
                ..Default::default()
            });
        }
    }
    monitor
}

pub struct CollectOptions {
    pub username: String,
    pub password: String,
    pub discovery: SettingsDiscovery,
    pub cache: Arc<Cache>,
    pub http_client: Arc<reqwest::Client>,
    pub cloudflare_api_token: Option<String>,
    pub captured_at: i64,
    pub session: Option<Arc<tokio::sync::Mutex<Option<HngSession>>>>,
}

async fn login_on_up_gateways(
    opts: &CollectOptions,
    game_probes: &[GameProbe],
    up_indices: &[usize],
    servers: &mut [ServerStatusSample],
) -> (Option<HngSession>, Option<GameServerInfo>, Option<String>) {
    let mut session: Option<HngSession> = None;
    let mut primary_info: Option<GameServerInfo> = None;
    let mut login_error: Option<String> = None;

    for &idx in up_indices {
        let probe = &game_probes[idx];
        match HngClient::connect(&probe.addr, TCP_CONNECT_TIMEOUT).await {
            Ok(mut client) => {
                client.add_allowed_redirect_hosts(
                    opts.discovery
                        .game_servers
                        .iter()
                        .map(|server| server.host.as_str()),
                );
                match login_hng(client, &opts.username, &opts.password).await {
                    Ok(logged_in) => {
                        info!("Authenticated new game session");
                        session = Some(logged_in);
                        primary_info = probe.info.clone();
                        break;
                    }
                    Err(err) => {
                        let message = err.to_string();
                        login_error = Some(message.clone());
                        if let Some(sample) = servers
                            .iter_mut()
                            .find(|s| s.address == probe.sample.address && s.server_type == "game")
                        {
                            sample.status = "degraded".to_string();
                            sample.error = Some(message);
                        }
                    }
                }
            }
            Err(err) => {
                login_error = Some(err.to_string());
            }
        }
    }
    (session, primary_info, login_error)
}

pub async fn collect_snapshot(opts: CollectOptions) -> Snapshot {
    let captured_at = opts.captured_at;
    let mut servers = vec![opts.discovery.sample.clone()];
    let mut snapshot = Snapshot {
        captured_at,
        ok: false,
        error: None,
        discovered: DiscoveredServers {
            game_servers: opts
                .discovery
                .game_servers
                .iter()
                .map(address_to_string)
                .collect(),
            irc_servers: opts
                .discovery
                .irc_servers
                .iter()
                .map(address_to_string)
                .collect(),
            file_servers: opts
                .discovery
                .file_servers
                .iter()
                .map(|f| f.host.clone())
                .collect(),
            web_servers: opts
                .discovery
                .web_servers
                .iter()
                .map(|w| w.url.clone())
                .collect(),
        },
        server: None,
        total_online: None,
        players_in_war: None,
        irc: IrcStats::default(),
        wars: Vec::new(),
        monitor: None,
        war_map: None,
        servers: Vec::new(),
    };

    // Content probes (files + web) run concurrently and preserve discovery order.
    let mut content_futures = Vec::new();
    for file in &opts.discovery.file_servers {
        content_futures.push(probe_http_server(
            &opts.http_client,
            "file",
            &file.label,
            &file.host,
            file.port,
            &file.url,
            reqwest::Method::HEAD,
            true,
        ));
    }
    for web in &opts.discovery.web_servers {
        let method = if web.label == "account" {
            reqwest::Method::GET
        } else {
            reqwest::Method::HEAD
        };
        content_futures.push(probe_http_server(
            &opts.http_client,
            "web",
            &web.label,
            &web.host,
            web.port,
            &web.url,
            method,
            false,
        ));
    }
    let content_samples = join_all(content_futures).await;
    servers.extend(content_samples);

    // Probe all game gateways concurrently, then preserve discovery order.
    let game_futures = opts.discovery.game_servers.iter().map(probe_game_server);
    let game_probes: Vec<GameProbe> = join_all(game_futures).await;
    for probe in &game_probes {
        servers.push(probe.sample.clone());
    }

    let up_indices: Vec<usize> = game_probes
        .iter()
        .enumerate()
        .filter(|(_, p)| p.sample.status == "up" && p.info.is_some())
        .map(|(i, _)| i)
        .collect();

    if up_indices.is_empty() {
        snapshot.error = Some("No game server reachable".to_string());
        let chat_samples =
            join_all(opts.discovery.irc_servers.iter().map(probe_tcp_reachable)).await;
        servers.extend(chat_samples);
        enrich_server_samples(
            &mut servers,
            opts.cache.clone(),
            opts.http_client.clone(),
            opts.cloudflare_api_token.as_deref(),
        )
        .await;
        snapshot.servers = servers;
        return snapshot;
    }

    let existing = match opts.session.as_ref() {
        Some(slot) => slot.lock().await.take(),
        None => None,
    };
    let mut reused_session = false;
    let mut session: Option<HngSession> = None;
    let mut primary_info: Option<GameServerInfo> = None;
    let mut login_error: Option<String> = None;

    if let Some(mut existing) = existing {
        match existing.client.query_server_info(SERVER_INFO_TIMEOUT).await {
            Ok(info) => {
                info!("Reusing persistent game session");
                reused_session = true;
                primary_info = Some(info);
                session = Some(existing);
            }
            Err(err) => {
                warn!(error = %err, "Persistent game session unavailable; re-authenticating");
                existing.client.close();
            }
        }
    }

    if session.is_none() {
        let (logged_in, info, error) =
            login_on_up_gateways(&opts, &game_probes, &up_indices, &mut servers).await;
        session = logged_in;
        primary_info = info;
        login_error = error;
    }

    let (Some(mut session), Some(primary_info)) = (session, primary_info) else {
        snapshot.error = Some(match login_error {
            Some(err) => format!("Login failed on all reachable game servers: {err}"),
            None => "No game server reachable".to_string(),
        });
        let chat_samples =
            join_all(opts.discovery.irc_servers.iter().map(probe_tcp_reachable)).await;
        servers.extend(chat_samples);
        enrich_server_samples(
            &mut servers,
            opts.cache.clone(),
            opts.http_client.clone(),
            opts.cloudflare_api_token.as_deref(),
        )
        .await;
        snapshot.servers = servers;
        return snapshot;
    };

    snapshot.server = Some(primary_info.clone());
    snapshot.total_online = Some(primary_info.onlineplayers);

    let mut war_result = session
        .client
        .query_war_catalogue(crate::hng::client::WAR_CATALOGUE_TIMEOUT)
        .await;
    if war_result.is_err() && reused_session {
        let failure = war_result
            .as_ref()
            .err()
            .map(|err| err.to_string())
            .unwrap_or_default();
        warn!(error = %failure, "Persistent game session request failed; re-authenticating");
        let old_session = session;
        old_session.client.close();
        let (relogged, relogin_info, relogin_error) =
            login_on_up_gateways(&opts, &game_probes, &up_indices, &mut servers).await;
        match (relogged, relogin_info) {
            (Some(new_session), Some(new_info)) => {
                session = new_session;
                snapshot.server = Some(new_info.clone());
                snapshot.total_online = Some(new_info.onlineplayers);
                war_result = session
                    .client
                    .query_war_catalogue(crate::hng::client::WAR_CATALOGUE_TIMEOUT)
                    .await;
            }
            _ => {
                snapshot.error = Some(match relogin_error {
                    Some(err) => format!(
                        "War catalogue failed after persistent session loss: {failure}; re-login failed: {err}"
                    ),
                    None => format!(
                        "War catalogue failed after persistent session loss: {failure}; no game server reachable"
                    ),
                });
                snapshot.ok = false;
                let chat_samples =
                    join_all(opts.discovery.irc_servers.iter().map(probe_tcp_reachable)).await;
                servers.extend(chat_samples);
                enrich_server_samples(
                    &mut servers,
                    opts.cache.clone(),
                    opts.http_client.clone(),
                    opts.cloudflare_api_token.as_deref(),
                )
                .await;
                snapshot.servers = servers;
                return snapshot;
            }
        }
    }

    match war_result {
        Ok(wars) => {
            snapshot.wars = wars;
            snapshot.ok = true;
        }
        Err(err) => {
            snapshot.error = Some(format!("War catalogue failed: {err}"));
            snapshot.ok = false;
        }
    }

    if let Some(wars) = snapshot.wars.first() {
        if let Ok(war_id) = wars.id.parse::<i64>() {
            if session.war_id != war_id {
                match session.client.join_war(war_id, REQUEST_TIMEOUT).await {
                    Ok(code) if code == 1 || code == 48 => {
                        session.war_id = war_id;
                    }
                    Ok(code) => warn!(code, "Join war rejected; war map may be unavailable"),
                    Err(err) => warn!(error = %err, "Join war failed"),
                }
            }
        }
        match session.client.query_war_map(WAR_MAP_TIMEOUT).await {
            Ok(map) => {
                let mut action_games: BTreeMap<String, WarMapActionGame> = BTreeMap::new();
                let mut battle_resources: HashMap<String, Vec<WarMapFactionResources>> =
                    HashMap::new();
                let mut battle_lines: HashMap<String, Vec<WarMapBattleLine>> = HashMap::new();
                let mut skirmish_resources: HashMap<String, Vec<WarMapFactionResources>> =
                    HashMap::new();
                let mut skirmish_action_games: BTreeMap<String, WarMapActionGame> = BTreeMap::new();
                for battle in &map.active_battles {
                    let Ok(battle_id) = battle.battle_id.parse::<i64>() else {
                        warn!(battle_id = %battle.battle_id, "Invalid battle id");
                        continue;
                    };
                    match session
                        .client
                        .query_battle_details(battle_id, REQUEST_TIMEOUT)
                        .await
                    {
                        Ok(details) => {
                            let (resources, lines) =
                                convert_mission_resources_with_lines(&details, wars);
                            if !resources.is_empty() {
                                battle_resources.insert(battle.battlefield_id.clone(), resources);
                                battle_lines.insert(battle.battlefield_id.clone(), lines);
                            }
                            if let Some(game) =
                                qualify_action_game(&battle.battlefield_id, &details)
                            {
                                action_games
                                    .entry(game.battlefield_id.clone())
                                    .and_modify(|existing| {
                                        existing.players += game.players;
                                        existing.ending = existing.ending && game.ending;
                                    })
                                    .or_insert(game);
                            }
                        }
                        Err(err) => warn!(
                            battle_id = %battle.battle_id,
                            battlefield_id = %battle.battlefield_id,
                            error = %err,
                            "Battle action-game query failed"
                        ),
                    }
                }
                for skirmish in &map.skirmishes {
                    let Ok(battle_id) = skirmish.battle_id.parse::<i64>() else {
                        warn!(battle_id = %skirmish.battle_id, "Invalid skirmish battle id");
                        continue;
                    };
                    match session
                        .client
                        .query_battle_details(battle_id, REQUEST_TIMEOUT)
                        .await
                    {
                        Ok(details) => {
                            let resources = convert_mission_resources(&details, wars);
                            if !resources.is_empty() {
                                skirmish_resources.insert(skirmish.battle_id.clone(), resources);
                            }
                            if let Some(game) =
                                qualify_action_game(&skirmish.supply_line_id, &details)
                            {
                                skirmish_action_games.insert(skirmish.battle_id.clone(), game);
                            }
                        }
                        Err(err) => warn!(
                            battle_id = %skirmish.battle_id,
                            supply_line_id = %skirmish.supply_line_id,
                            error = %err,
                            "Skirmish details query failed"
                        ),
                    }
                }
                snapshot.war_map = Some(convert_war_map(
                    map,
                    wars,
                    action_games.into_values().collect(),
                    &battle_resources,
                    &battle_lines,
                    &skirmish_resources,
                    &skirmish_action_games,
                ));
            }
            Err(err) => warn!(error = %err, "War map query failed"),
        }
    }

    let monitor = collect_action_servers(&mut session, &mut servers).await;
    snapshot.monitor = build_monitor_snapshot(monitor);
    let monitor_faction_counts = monitor_faction_online(
        snapshot.monitor.as_ref(),
        snapshot.wars.first().map(|war| war.name.as_str()),
    );

    let mut war_channel_pairs: Vec<(String, i64, String)> = Vec::new();
    let mut channels: Vec<String> = Vec::new();
    for war in &snapshot.wars {
        for (template_id, channel) in irc_channels_for_war(&war.id) {
            channels.push(channel.clone());
            war_channel_pairs.push((war.id.clone(), template_id, channel));
        }
    }

    let irc_password = derive_irc_password(session.session_id, &session.session_key);
    let nick = format!("u{}", session.player_id);
    let user = session.player_id.to_string();
    let self_nicks = vec![
        nick.clone(),
        session.gamertag.clone(),
        session.gamertag.replace(' ', "_"),
    ];
    let join_channels = !channels.is_empty();

    let irc_futures = opts.discovery.irc_servers.iter().map(|addr| {
        let irc_password = irc_password.clone();
        let nick = nick.clone();
        let user = user.clone();
        let self_nicks = self_nicks.clone();
        let channels = channels.clone();
        async move {
            probe_irc_server(
                addr,
                &irc_password,
                &nick,
                &user,
                &self_nicks,
                &channels,
                join_channels,
            )
            .await
        }
    });
    let irc_results: Vec<IrcProbeResult> = join_all(irc_futures).await;

    let mut got_counts = false;
    let mut irc_first_error: Option<String> = None;
    for result in &irc_results {
        if result.sample.status == "up" {
            if join_channels && !got_counts {
                snapshot.irc.total_users = result.stats.total_users;
                snapshot.irc.channels_formed = result.stats.channels_formed;
                snapshot.irc.channel_counts = result.stats.channel_counts.clone();
                for (war_id, template_id, channel) in &war_channel_pairs {
                    if let Some(war) = snapshot.wars.iter_mut().find(|w| &w.id == war_id) {
                        if let Some(faction) = war
                            .factions
                            .iter_mut()
                            .find(|f| f.faction_template_id == *template_id)
                        {
                            faction.irc_online = result.stats.channel_counts.get(channel).copied();
                        }
                    }
                }
                got_counts = true;
            }
        } else if irc_first_error.is_none() {
            irc_first_error = Some(
                result
                    .sample
                    .error
                    .clone()
                    .unwrap_or_else(|| "Chat probe failed".to_string()),
            );
        }
    }
    for result in irc_results {
        servers.push(result.sample);
    }

    // The game monitor is the authoritative source for per-faction online
    // counts; IRC channel membership is only a fallback when monitor data is
    // unavailable (channels can under-report, e.g. when players leave chat).
    if !monitor_faction_counts.is_empty() {
        for war in &mut snapshot.wars {
            for faction in &mut war.factions {
                if let Some(count) = monitor_faction_counts.get(&faction.faction_template_id) {
                    faction.irc_online = Some(*count);
                }
            }
        }
    }

    let faction_war_counts: Vec<i64> = snapshot
        .wars
        .iter()
        .flat_map(|w| w.factions.iter().filter_map(|f| f.irc_online))
        .collect();
    if !faction_war_counts.is_empty() {
        snapshot.players_in_war = Some(faction_war_counts.iter().sum());
    }

    if !channels.is_empty() && !got_counts {
        snapshot.irc.error =
            Some(irc_first_error.unwrap_or_else(|| "No chat server reachable".to_string()));
    } else if channels.is_empty() {
        snapshot.irc.error =
            Some("No active war catalogue; chat faction channels unknown".to_string());
    }

    if let Some(slot) = opts.session.as_ref() {
        *slot.lock().await = Some(session);
    } else {
        session.client.close();
    }
    enrich_server_samples(
        &mut servers,
        opts.cache.clone(),
        opts.http_client.clone(),
        opts.cloudflare_api_token.as_deref(),
    )
    .await;
    snapshot.servers = servers;
    snapshot
}

const MISSION_STATUS_RUNNING: i32 = 2;
const MISSION_STATUS_ENDING: i32 = 3;

pub(crate) fn qualify_action_game(
    battlefield_id: &str,
    details: &crate::hng::proto::wire::GetMissionDetailsResponse,
) -> Option<WarMapActionGame> {
    let info = details.info.as_ref()?;
    if !matches!(info.status, MISSION_STATUS_RUNNING | MISSION_STATUS_ENDING) {
        return None;
    }
    if info.hosting_center_id == 0 {
        return None;
    }
    let players: i64 = details
        .factions
        .iter()
        .map(|faction| faction.players.len() as i64)
        .sum();
    if players <= 0 {
        return None;
    }
    Some(WarMapActionGame {
        battlefield_id: battlefield_id.to_string(),
        players,
        ending: info.status == MISSION_STATUS_ENDING,
    })
}

type FactionTeamCounts = BTreeMap<i64, BTreeMap<i64, i64>>;
type FactionResourceCounts = BTreeMap<i64, BTreeMap<i64, i64>>;

fn build_faction_resources(
    team_counts: &FactionTeamCounts,
    resource_counts: &FactionResourceCounts,
) -> Vec<WarMapFactionResources> {
    let mut faction_template_ids: Vec<i64> = team_counts
        .keys()
        .chain(resource_counts.keys())
        .copied()
        .collect();
    faction_template_ids.sort();
    faction_template_ids.dedup();
    faction_template_ids
        .into_iter()
        .map(|faction_template_id| {
            let assault_teams: Vec<WarMapAssaultTeamCount> = team_counts
                .get(&faction_template_id)
                .map(|teams| {
                    teams
                        .iter()
                        .map(|(template_id, count)| WarMapAssaultTeamCount {
                            command_node_template_id: *template_id,
                            count: *count,
                        })
                        .collect()
                })
                .unwrap_or_default();
            let resources: Vec<WarMapResourceCount> = resource_counts
                .get(&faction_template_id)
                .map(|counts| {
                    counts
                        .iter()
                        .map(|(category_id, count)| WarMapResourceCount {
                            army_resource_category_id: category_id.to_string(),
                            count: *count,
                        })
                        .collect()
                })
                .unwrap_or_default();
            WarMapFactionResources {
                faction_template_id,
                assault_team_count: assault_teams.iter().map(|team| team.count).sum(),
                assault_teams,
                resources,
            }
        })
        .filter(|resources| !resources.assault_teams.is_empty() || !resources.resources.is_empty())
        .collect()
}

pub(crate) fn convert_mission_resources_with_lines(
    details: &crate::hng::proto::wire::GetMissionDetailsResponse,
    war: &WarStats,
) -> (Vec<WarMapFactionResources>, Vec<WarMapBattleLine>) {
    let faction_templates: HashMap<&str, i64> = war
        .factions
        .iter()
        .map(|f| (f.faction_id.as_str(), f.faction_template_id))
        .collect();
    let mut team_counts: FactionTeamCounts = BTreeMap::new();
    let mut line_team_counts: BTreeMap<String, FactionTeamCounts> = BTreeMap::new();
    for team in &details.assaultteams {
        let faction_id = team.factionid.to_string();
        let faction_template_id = faction_templates
            .get(faction_id.as_str())
            .copied()
            .unwrap_or(0);
        if faction_template_id == 0 {
            continue;
        }
        *team_counts
            .entry(faction_template_id)
            .or_default()
            .entry(team.commandnodetemplateid)
            .or_insert(0) += 1;
        let line_key = team.accesspointtemplateid.to_string();
        *line_team_counts
            .entry(line_key)
            .or_default()
            .entry(faction_template_id)
            .or_default()
            .entry(team.commandnodetemplateid)
            .or_insert(0) += 1;
    }
    let mut resource_counts: FactionResourceCounts = BTreeMap::new();
    let mut line_resource_counts: BTreeMap<String, FactionResourceCounts> = BTreeMap::new();
    for resource in &details.armyresources {
        if resource.count <= 0 {
            continue;
        }
        let faction_id = resource.factionid.to_string();
        let faction_template_id = faction_templates
            .get(faction_id.as_str())
            .copied()
            .unwrap_or(0);
        if faction_template_id == 0 {
            continue;
        }
        *resource_counts
            .entry(faction_template_id)
            .or_default()
            .entry(resource.armyresourcecategoryid)
            .or_insert(0) += resource.count;
        let line_key = resource.accesspointtemplateid.to_string();
        *line_resource_counts
            .entry(line_key)
            .or_default()
            .entry(faction_template_id)
            .or_default()
            .entry(resource.armyresourcecategoryid)
            .or_insert(0) += resource.count;
    }
    let aggregate = build_faction_resources(&team_counts, &resource_counts);
    let line_keys: BTreeSet<String> = line_team_counts
        .keys()
        .chain(line_resource_counts.keys())
        .cloned()
        .collect();
    let empty_teams = FactionTeamCounts::new();
    let empty_resources = FactionResourceCounts::new();
    let lines = line_keys
        .into_iter()
        .map(|access_point_template_id| {
            let teams = line_team_counts
                .get(&access_point_template_id)
                .unwrap_or(&empty_teams);
            let resources = line_resource_counts
                .get(&access_point_template_id)
                .unwrap_or(&empty_resources);
            WarMapBattleLine {
                access_point_template_id,
                resources: build_faction_resources(teams, resources),
            }
        })
        .filter(|line| !line.resources.is_empty())
        .collect();
    (aggregate, lines)
}

pub(crate) fn convert_mission_resources(
    details: &crate::hng::proto::wire::GetMissionDetailsResponse,
    war: &WarStats,
) -> Vec<WarMapFactionResources> {
    convert_mission_resources_with_lines(details, war).0
}

fn convert_war_map(
    map: WarMapData,
    war: &WarStats,
    action_games: Vec<WarMapActionGame>,
    battle_resources_by_battlefield: &HashMap<String, Vec<WarMapFactionResources>>,
    battle_lines_by_battlefield: &HashMap<String, Vec<WarMapBattleLine>>,
    skirmish_resources_by_battle: &HashMap<String, Vec<WarMapFactionResources>>,
    skirmish_action_games_by_battle: &BTreeMap<String, WarMapActionGame>,
) -> WarMapSnapshot {
    let faction_templates: HashMap<&str, i64> = war
        .factions
        .iter()
        .map(|f| (f.faction_id.as_str(), f.faction_template_id))
        .collect();
    let mut battle_resources: Vec<WarMapBattleResources> = map
        .active_battles
        .iter()
        .filter_map(|battle| {
            let resources = battle_resources_by_battlefield
                .get(&battle.battlefield_id)?
                .clone();
            let lines = battle_lines_by_battlefield
                .get(&battle.battlefield_id)
                .cloned()
                .unwrap_or_default();
            Some(WarMapBattleResources {
                battlefield_id: battle.battlefield_id.clone(),
                resources,
                lines,
                start: battle.start.clone(),
                activation_time_stamp: battle.activation_time_stamp.clone(),
                start_time_ms: parse_zulu_ms(&battle.start),
                activation_time_ms: parse_zulu_ms(&battle.activation_time_stamp),
            })
        })
        .collect();
    battle_resources.sort_by(|a, b| a.battlefield_id.cmp(&b.battlefield_id));
    let battlefields = map
        .battlefield_statuses
        .into_iter()
        .map(|status| {
            let faction_template_id = if status.faction_id == "0" {
                0
            } else {
                faction_templates
                    .get(status.faction_id.as_str())
                    .copied()
                    .unwrap_or(0)
            };
            WarMapBattlefield {
                battlefield_id: status.battlefield_id,
                faction_template_id,
            }
        })
        .collect();
    let supply_lines = map
        .supply_line_statuses
        .into_iter()
        .map(|status| {
            let faction_template_id = if status.faction_id == "0" {
                0
            } else {
                faction_templates
                    .get(status.faction_id.as_str())
                    .copied()
                    .unwrap_or(0)
            };
            WarMapSupplyLine {
                supply_line_id: status.supply_line_id,
                faction_template_id,
            }
        })
        .collect();
    let mut active_battles: Vec<String> = map
        .active_battles
        .into_iter()
        .map(|battle| battle.battlefield_id)
        .collect();
    active_battles.sort();
    active_battles.dedup();
    let skirmishes = map
        .skirmishes
        .into_iter()
        .map(|skirmish| {
            let excluded_faction_template_id = if skirmish.excluded_faction_id == "0" {
                0
            } else {
                faction_templates
                    .get(skirmish.excluded_faction_id.as_str())
                    .copied()
                    .unwrap_or(0)
            };
            let resources = skirmish_resources_by_battle
                .get(&skirmish.battle_id)
                .cloned()
                .unwrap_or_default();
            let action_game = skirmish_action_games_by_battle.get(&skirmish.battle_id);
            WarMapSkirmish {
                battle_id: skirmish.battle_id,
                supply_line_id: skirmish.supply_line_id,
                position: skirmish.position as f64,
                excluded_faction_template_id,
                resources,
                players: action_game.map(|game| game.players).unwrap_or(0),
                ending: action_game.map(|game| game.ending).unwrap_or(false),
                start_time_ms: parse_zulu_ms(&skirmish.start),
                activation_time_ms: parse_zulu_ms(&skirmish.activation_time_stamp),
                start: skirmish.start,
                activation_time_stamp: skirmish.activation_time_stamp,
            }
        })
        .collect();
    WarMapSnapshot {
        battlefields,
        supply_lines,
        active_battles,
        battle_resources,
        skirmishes,
        action_games,
    }
}

pub fn create_error_snapshot(
    discovery: &SettingsDiscovery,
    error: &anyhow::Error,
    captured_at: i64,
) -> Snapshot {
    let message = error.to_string();
    Snapshot {
        captured_at,
        ok: false,
        error: Some(message.clone()),
        discovered: DiscoveredServers {
            game_servers: discovery
                .game_servers
                .iter()
                .map(address_to_string)
                .collect(),
            irc_servers: discovery
                .irc_servers
                .iter()
                .map(address_to_string)
                .collect(),
            file_servers: discovery
                .file_servers
                .iter()
                .map(|f| f.host.clone())
                .collect(),
            web_servers: discovery
                .web_servers
                .iter()
                .map(|w| w.url.clone())
                .collect(),
        },
        server: None,
        total_online: None,
        players_in_war: None,
        irc: IrcStats {
            error: Some(message),
            ..Default::default()
        },
        wars: Vec::new(),
        monitor: None,
        war_map: None,
        servers: vec![discovery.sample.clone()],
    }
}

// Re-exported for scheduler poll timeout handling.
pub fn poll_error(discovery: &SettingsDiscovery, message: &str, captured_at: i64) -> Snapshot {
    let err = anyhow::anyhow!(message.to_string());
    create_error_snapshot(discovery, &err, captured_at)
}

// Keep REQUEST_TIMEOUT referenced for parity documentation/tests.
pub const _REQUEST_TIMEOUT: Duration = REQUEST_TIMEOUT;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use crate::hng::client::MonitorWaitingTime;
    use std::sync::Arc;

    #[test]
    fn action_game_requires_running_mission_with_players_on_server() {
        use crate::hng::proto::wire::{
            GetMissionDetailsResponse, MissionDetailsFaction, MissionInfo,
        };

        let details = |status, hosting_center_id, players: usize| GetMissionDetailsResponse {
            response: 0,
            info: Some(MissionInfo {
                status,
                hosting_center_id,
                ..Default::default()
            }),
            factions: vec![MissionDetailsFaction {
                faction_id: 1,
                players: vec![Vec::new(); players],
            }],
            ..Default::default()
        };

        assert!(qualify_action_game("1", &details(1, 0, 1)).is_none());
        assert!(qualify_action_game("1", &details(2, 0, 4)).is_none());
        assert!(qualify_action_game("1", &details(2, 42, 0)).is_none());
        assert_eq!(
            qualify_action_game("1", &details(2, 42, 2)),
            Some(WarMapActionGame {
                battlefield_id: "1".to_string(),
                players: 2,
                ending: false,
            })
        );
        assert_eq!(
            qualify_action_game("2", &details(3, 42, 1)),
            Some(WarMapActionGame {
                battlefield_id: "2".to_string(),
                players: 1,
                ending: true,
            })
        );
    }

    #[test]
    fn monitor_faction_online_overrides_irc_fallback() {
        use crate::models::{MonitorWarFaction, MonitorWarSummary};

        let monitor = MonitorSnapshot {
            wars: vec![MonitorWarSummary {
                name: "active war".to_string(),
                factions: vec![
                    MonitorWarFaction {
                        faction_template_id: 0,
                        players_online: 90,
                    },
                    MonitorWarFaction {
                        faction_template_id: 1,
                        players_online: 100,
                    },
                    MonitorWarFaction {
                        faction_template_id: 2,
                        players_online: 180,
                    },
                    MonitorWarFaction {
                        faction_template_id: 3,
                        players_online: 120,
                    },
                ],
                ..Default::default()
            }],
            ..Default::default()
        };
        let counts = monitor_faction_online(Some(&monitor), Some("active war"));
        assert_eq!(counts.get(&1), Some(&100));
        assert_eq!(counts.get(&2), Some(&180));
        assert_eq!(counts.get(&3), Some(&120));
        assert!(!counts.contains_key(&0));

        let mut snapshot = Snapshot {
            wars: vec![WarStats {
                name: "active war".to_string(),
                factions: (1..=3)
                    .map(|template| crate::models::FactionStats {
                        faction_template_id: template,
                        irc_online: Some(10),
                        ..Default::default()
                    })
                    .collect(),
                ..Default::default()
            }],
            players_in_war: Some(30),
            ..Default::default()
        };
        assert!(apply_monitor_faction_online(&mut snapshot, &monitor));
        assert_eq!(snapshot.players_in_war, Some(400));
        assert_eq!(snapshot.wars[0].factions[1].irc_online, Some(180));
        assert!(!apply_monitor_faction_online(&mut snapshot, &monitor));
    }

    #[test]
    fn monitor_snapshot_ignores_non_finite_wait_times() {
        let monitor = MonitorLoad {
            waiting_times: vec![MonitorWaitingTime {
                average_waiting_time: f32::NAN,
                count: 3,
                ..Default::default()
            }],
            ..Default::default()
        };
        let snapshot = build_monitor_snapshot(Some(monitor)).expect("monitor snapshot");
        assert!(snapshot.waiting.avg_wait.is_none());
    }

    #[test]
    fn waiting_dedupe_takes_max_count() {
        let base = MonitorWaitingTime {
            character_template_id: "100".to_string(),
            faction_template_id: 2,
            command_template_id: "200".to_string(),
            mission_type_mask: 16,
            mission_preset_id: "300".to_string(),
            player_tier: 2,
            average_waiting_time: 12.5,
            peak_waiting_time: 0.0,
            count: 8,
            only_war_missions: true,
            hosting_center_name: "center-a".to_string(),
        };
        let other_center = MonitorWaitingTime {
            hosting_center_name: "center-b".to_string(),
            count: 5,
            ..base.clone()
        };
        let other_faction = MonitorWaitingTime {
            faction_template_id: 3,
            ..base.clone()
        };
        let deduped = dedupe_waiting_times(&[base, other_center, other_faction]);
        assert_eq!(deduped.len(), 2);
        assert_eq!(deduped.iter().map(|w| w.count).sum::<i64>(), 16);
    }

    #[test]
    fn builds_and_parses_icmp_echo_packets() {
        let request = icmp_echo_request(0x1234, 7, 32);
        assert_eq!(request.len(), 40);
        assert_eq!(request[0], 8);
        assert_eq!(icmp_checksum(&request), 0);
        let mut reply = request.clone();
        reply[0] = 0;
        reply[2] = 0;
        reply[3] = 0;
        let checksum = icmp_checksum(&reply);
        reply[2..4].copy_from_slice(&checksum.to_be_bytes());
        assert!(is_icmp_echo_reply(&reply, 7));
        assert!(!is_icmp_echo_reply(&reply, 8));
        let mut with_ip_header = vec![0x45, 0, 0, 20];
        with_ip_header.resize(20, 0);
        with_ip_header.extend_from_slice(&reply);
        assert!(is_icmp_echo_reply(&with_ip_header, 7));
        assert!(!is_icmp_echo_reply(&request, 7));
    }

    #[tokio::test]
    #[ignore = "requires live HNG_USER/HNG_PASS credentials"]
    async fn live_collect_smoke() {
        let _ = dotenvy::dotenv_override();
        let config = Config::from_env().expect("config from env");
        let client = reqwest::Client::builder()
            .user_agent("hng-stats/0.1")
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::limited(5))
            .build()
            .expect("http client");
        let discovery = crate::settings::discover_settings(&client, &config, None).await;
        assert!(
            discovery.ok,
            "settings discovery failed: {:?}",
            discovery.error
        );
        let snapshot = collect_snapshot(CollectOptions {
            username: config.hng_user.clone(),
            password: config.hng_pass.clone(),
            discovery,
            cache: Arc::new(Cache::disabled()),
            http_client: Arc::new(client),
            cloudflare_api_token: config.cloudflare_api_token.clone(),
            captured_at: chrono::Utc::now().timestamp_millis(),
            session: None,
        })
        .await;
        println!(
            "live snapshot ok={} totalOnline={:?} playersInWar={:?} wars={} servers={} monitor={} warMapBattlefields={} activeBattles={} actionGames={:?}",
            snapshot.ok,
            snapshot.total_online,
            snapshot.players_in_war,
            snapshot.wars.len(),
            snapshot.servers.len(),
            snapshot.monitor.is_some(),
            snapshot
                .war_map
                .as_ref()
                .map(|m| m.battlefields.len())
                .unwrap_or(0),
            snapshot
                .war_map
                .as_ref()
                .map(|m| m.active_battles.len())
                .unwrap_or(0),
            snapshot
                .war_map
                .as_ref()
                .map(|m| m.action_games.clone())
                .unwrap_or_default(),
        );
        assert!(snapshot.ok, "snapshot failed: {:?}", snapshot.error);
        assert!(snapshot.total_online.unwrap_or(0) > 0);
        assert!(snapshot.players_in_war.unwrap_or(0) > 0);
        assert!(!snapshot.wars.is_empty());
        assert!(snapshot.monitor.is_some());
        assert!(
            snapshot
                .war_map
                .as_ref()
                .map(|map| !map.battlefields.is_empty())
                .unwrap_or(false),
            "war map statuses missing: {:?}",
            snapshot.war_map
        );
        assert!(snapshot.servers.len() > 20);
    }
}
