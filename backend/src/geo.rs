use anyhow::{Result, anyhow};
use cloudflare::framework::Environment;
use cloudflare::framework::auth::Credentials;
use cloudflare::framework::client::ClientConfig;
use cloudflare::framework::client::async_api::Client as CloudflareClient;
use cloudflare::framework::endpoint::Method;
use cloudflare::framework::endpoint::spec::EndpointSpec;
use cloudflare::framework::response::{ApiResult, ApiSuccess};
use futures::future::join_all;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tracing::warn;

use crate::cache::Cache;
use crate::models::ServerStatusSample;

const DNS_TTL_SECONDS: u64 = 86_400;
const GEO_TTL_SECONDS: u64 = 30 * 24 * 3600;
const DNS_TIMEOUT: Duration = Duration::from_secs(4);
const GEO_TIMEOUT: Duration = Duration::from_secs(6);

pub fn is_ipv4(value: &str) -> bool {
    let parts: Vec<&str> = value.split('.').collect();
    parts.len() == 4 && parts.iter().all(|p| p.parse::<u8>().is_ok())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GeoInfo {
    pub country: Option<String>,
    pub country_code: Option<String>,
    pub city: Option<String>,
    pub isp: Option<String>,
}

pub async fn resolve_host_to_ip(
    host: &str,
    cache: Arc<Cache>,
    client: &reqwest::Client,
) -> Option<String> {
    let normalized = host.trim().to_lowercase();
    if normalized.is_empty() {
        return None;
    }
    if is_ipv4(&normalized) {
        return Some(normalized);
    }
    let key = format!("hng:dns:v1:{normalized}");
    if let Some(cached) = cache.get_json::<String>(&key).await {
        if is_ipv4(&cached) {
            return Some(cached);
        }
    }
    let url = format!(
        "https://cloudflare-dns.com/dns-query?name={}&type=A",
        urlencoding_encode(&normalized)
    );
    let result = tokio::time::timeout(DNS_TIMEOUT, async {
        let res = client
            .get(&url)
            .header("accept", "application/dns-json")
            .header("user-agent", "hng-stats/0.1")
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            return None;
        }
        let data: DohResponse = res.json().await.ok()?;
        data.answer.and_then(|answers| {
            answers
                .into_iter()
                .find(|a| a.record_type == 1 && a.data.as_deref().map(is_ipv4).unwrap_or(false))
                .and_then(|a| a.data)
        })
    })
    .await
    .ok()
    .flatten();
    if let Some(ip) = &result {
        cache.put_json(&key, ip, DNS_TTL_SECONDS).await;
    }
    result
}

fn urlencoding_encode(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[derive(Deserialize)]
struct DohResponse {
    #[serde(rename = "Answer")]
    answer: Option<Vec<DohAnswer>>,
}

#[derive(Deserialize)]
struct DohAnswer {
    #[serde(rename = "type")]
    record_type: u32,
    data: Option<String>,
}

#[derive(Deserialize)]
struct IpApiResult {
    status: Option<String>,
    country: Option<String>,
    #[serde(rename = "countryCode")]
    country_code: Option<String>,
    city: Option<String>,
    isp: Option<String>,
    query: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CloudflareRadarResult {
    ip: Option<CloudflareRadarIp>,
}

impl ApiResult for CloudflareRadarResult {}

#[derive(Debug, Deserialize)]
struct CloudflareRadarIp {
    #[serde(rename = "asnOrgName")]
    asn_org_name: Option<String>,
    location: Option<String>,
    #[serde(rename = "locationName")]
    location_name: Option<String>,
}

struct CloudflareRadarIpEndpoint<'a> {
    ip: &'a str,
}

impl EndpointSpec for CloudflareRadarIpEndpoint<'_> {
    type JsonResponse = CloudflareRadarResult;
    type ResponseType = ApiSuccess<Self::JsonResponse>;

    fn method(&self) -> Method {
        Method::GET
    }

    fn path(&self) -> String {
        "radar/entities/ip".to_string()
    }

    fn query(&self) -> Option<String> {
        Some(format!("ip={}", urlencoding_encode(self.ip)))
    }
}

pub async fn enrich_server_samples(
    samples: &mut [ServerStatusSample],
    cache: Arc<Cache>,
    client: Arc<reqwest::Client>,
    cloudflare_api_token: Option<&str>,
) {
    let hosts: Vec<String> = samples
        .iter()
        .map(|s| s.host.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let resolved = join_all(hosts.iter().map(|host| {
        let cache = cache.clone();
        let client = client.clone();
        let host = host.clone();
        async move {
            let ip = resolve_host_to_ip(&host, cache, &client).await;
            (host, ip)
        }
    }))
    .await;
    let host_to_ip: HashMap<String, Option<String>> = resolved.into_iter().collect();
    for sample in samples.iter_mut() {
        sample.ip = host_to_ip.get(&sample.host).cloned().flatten();
    }
    let unique_ips: Vec<String> = samples
        .iter()
        .filter_map(|s| s.ip.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if unique_ips.is_empty() {
        return;
    }
    let geo = lookup_geo_batch(&unique_ips, cache, &client, cloudflare_api_token).await;
    for sample in samples.iter_mut() {
        if let Some(ip) = &sample.ip {
            if let Some(info) = geo.get(ip) {
                sample.country = info.country.clone();
                sample.country_code = info.country_code.clone();
                sample.isp = info.isp.clone();
            }
        }
    }
}

async fn lookup_geo_cloudflare(
    ip: String,
    cache: Arc<Cache>,
    client: &CloudflareClient,
) -> (String, Option<GeoInfo>) {
    let info = client
        .request(&CloudflareRadarIpEndpoint { ip: &ip })
        .await
        .ok()
        .and_then(|success| {
            success.result.ip.map(|ip_info| GeoInfo {
                country: ip_info.location_name,
                country_code: ip_info.location,
                city: None,
                isp: ip_info.asn_org_name,
            })
        });
    if let Some(info) = &info {
        cache
            .put_json(&format!("hng:geo:v1:{ip}"), info, GEO_TTL_SECONDS)
            .await;
    }
    (ip, info)
}

async fn lookup_geo_ipwhois(
    ip: String,
    cache: Arc<Cache>,
    client: reqwest::Client,
) -> (String, Option<GeoInfo>) {
    let info = tokio::time::timeout(Duration::from_secs(4), async {
        let res = client
            .get(format!("https://ipwho.is/{}", urlencoding_encode(&ip)))
            .header("user-agent", "hng-stats/0.1")
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            return None;
        }
        let data: serde_json::Value = res.json().await.ok()?;
        if data.get("success").and_then(|v| v.as_bool()) != Some(true) {
            return None;
        }
        Some(GeoInfo {
            country: data
                .get("country")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            country_code: data
                .get("country_code")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            city: data
                .get("city")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            isp: data
                .get("connection")
                .and_then(|c| c.get("isp"))
                .and_then(|v| v.as_str())
                .map(str::to_string),
        })
    })
    .await
    .ok()
    .flatten();
    if let Some(info) = &info {
        cache
            .put_json(&format!("hng:geo:v1:{ip}"), info, GEO_TTL_SECONDS)
            .await;
    }
    (ip, info)
}

async fn lookup_geo_batch(
    ips: &[String],
    cache: Arc<Cache>,
    client: &reqwest::Client,
    cloudflare_api_token: Option<&str>,
) -> HashMap<String, GeoInfo> {
    let mut result = HashMap::new();
    let mut uncached = Vec::new();
    for ip in ips {
        if let Some(info) = cache.get_json::<GeoInfo>(&format!("hng:geo:v1:{ip}")).await {
            result.insert(ip.clone(), info);
        } else {
            uncached.push(ip.clone());
        }
    }
    if uncached.is_empty() {
        return result;
    }
    let to_fetch: Vec<String> = uncached.into_iter().take(100).collect();
    let mut missed = Vec::new();
    if let Some(token) = cloudflare_api_token.filter(|token| !token.trim().is_empty()) {
        let cloudflare_client = CloudflareClient::new(
            Credentials::UserAuthToken {
                token: token.to_string(),
            },
            ClientConfig {
                http_timeout: Duration::from_secs(4),
                ..Default::default()
            },
            Environment::Production,
        );
        match cloudflare_client {
            Ok(client) => {
                let lookups = join_all(
                    to_fetch
                        .into_iter()
                        .map(|ip| lookup_geo_cloudflare(ip, cache.clone(), &client)),
                )
                .await;
                for (ip, info) in lookups {
                    match info {
                        Some(info) => {
                            result.insert(ip, info);
                        }
                        None => missed.push(ip),
                    }
                }
            }
            Err(err) => {
                warn!(error = %err, "failed to initialize Cloudflare API client");
                missed = to_fetch;
            }
        }
    } else {
        missed = to_fetch;
    }
    if missed.is_empty() {
        return result;
    }
    let lookups = join_all(
        missed
            .into_iter()
            .map(|ip| lookup_geo_ipwhois(ip, cache.clone(), client.clone())),
    )
    .await;
    let mut missed = Vec::new();
    for (ip, info) in lookups {
        match info {
            Some(info) => {
                result.insert(ip, info);
            }
            None => missed.push(ip),
        }
    }
    if missed.is_empty() {
        return result;
    }

    let fetched = tokio::time::timeout(GEO_TIMEOUT, async {
        // ip-api.com's free batch endpoint is HTTP-only (HTTPS requires a paid plan).
        // This is only a last-resort fallback for public server IPs that Cloudflare Radar
        // and ipwho.is could not resolve; results are cached in Valkey.
        let res = client
            .post("http://ip-api.com/batch?fields=status,country,countryCode,city,isp,query")
            .header("content-type", "application/json")
            .header("user-agent", "hng-stats/0.1")
            .json(&missed)
            .send()
            .await
            .map_err(|e| anyhow!("geo request failed: {e}"))?;
        if !res.status().is_success() {
            return Err(anyhow!("geo HTTP {}", res.status()));
        }
        let items: Vec<IpApiResult> = res
            .json()
            .await
            .map_err(|e| anyhow!("geo decode failed: {e}"))?;
        Ok::<_, anyhow::Error>(items)
    })
    .await;

    match fetched {
        Ok(Ok(items)) => {
            for item in items {
                if item.status.as_deref() == Some("success") {
                    if let Some(query) = item.query {
                        let info = GeoInfo {
                            country: item.country,
                            country_code: item.country_code,
                            city: item.city,
                            isp: item.isp,
                        };
                        cache
                            .put_json(&format!("hng:geo:v1:{query}"), &info, GEO_TTL_SECONDS)
                            .await;
                        result.insert(query, info);
                    }
                }
            }
        }
        Ok(Err(err)) => warn!(error = %err, "ip-api fallback lookup failed"),
        Err(_) => warn!("ip-api fallback lookup timed out"),
    }
    result
}
