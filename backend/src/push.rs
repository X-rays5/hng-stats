use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use anyhow::{Context, Result, anyhow, bail};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use diesel::sql_types::{Array, BigInt, Nullable, Text};
use diesel_async::RunQueryDsl;
use hkdf::Hkdf;
use p256::PublicKey;
use p256::ecdh::EphemeralSecret;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::Generate;
use p256::elliptic_curve::sec1::ToSec1Point;
use rand::TryRng;
use rand::rngs::SysRng;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::Sha256;
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::broadcast;
use tracing::{info, warn};

use crate::cache::LATEST_CACHE_KEY;
use crate::db::{DbPool, get_latest_snapshot};
use crate::models::{Snapshot, WarMapSnapshot};
use crate::state::AppState;

const PUSH_PAGE_SIZE: i64 = 1_000;
const PUSH_MAX_PER_ENDPOINT: i64 = 64;
const PUSH_MAX_PER_KEY_BATTLEFIELD: i64 = 4;
const PUSH_MAX_PER_KEY_TOTAL: i64 = 64;
const PUSH_MAX_TOTAL: i64 = 50_000;
const PUSH_RECORD_SIZE: u32 = 4096;
const PUSH_ENDPOINT_MAX_LEN: usize = 2048;
const PUSH_SEND_CONCURRENCY: usize = 16;

#[derive(Clone)]
pub struct PushClient {
    public_key_b64: String,
    public_key_bytes: Vec<u8>,
    private_key_bytes: Vec<u8>,
    subject: String,
    http: reqwest::Client,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushKeys {
    pub p256dh: String,
    pub auth: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushSubscribeRequest {
    pub endpoint: String,
    pub keys: PushKeys,
    pub battlefield_id: String,
    pub battlefield_name: String,
    #[serde(default)]
    pub war_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushUnsubscribeRequest {
    pub endpoint: String,
    #[serde(default)]
    pub battlefield_id: Option<String>,
}

#[derive(Debug, Clone, diesel::QueryableByName)]
pub struct PushSubscriptionRow {
    #[diesel(sql_type = BigInt)]
    pub id: i64,
    #[diesel(sql_type = Text)]
    pub endpoint: String,
    #[diesel(sql_type = Text)]
    pub p256dh: String,
    #[diesel(sql_type = Text)]
    pub auth: String,
    #[diesel(sql_type = Text)]
    pub battlefield_id: String,
    #[diesel(sql_type = Text)]
    pub battlefield_name: String,
    #[diesel(sql_type = Nullable<Text>)]
    pub war_id: Option<String>,
    #[diesel(sql_type = Text)]
    pub state: String,
}

impl PushClient {
    pub fn new(
        public_key: Option<&str>,
        private_key: Option<&str>,
        subject: Option<&str>,
    ) -> Option<Self> {
        let public_key = public_key?.trim();
        let private_key = private_key?.trim();
        if public_key.is_empty() || private_key.is_empty() {
            return None;
        }
        let public_key_bytes = match URL_SAFE_NO_PAD.decode(public_key) {
            Ok(bytes) => bytes,
            Err(err) => {
                warn!(error = %err, "Invalid VAPID_PUBLIC_KEY; background push disabled");
                return None;
            }
        };
        let private_key_bytes = match URL_SAFE_NO_PAD.decode(private_key) {
            Ok(bytes) => bytes,
            Err(err) => {
                warn!(error = %err, "Invalid VAPID_PRIVATE_KEY; background push disabled");
                return None;
            }
        };
        if public_key_bytes.len() != 65 || public_key_bytes[0] != 4 {
            warn!(
                len = public_key_bytes.len(),
                "VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 public key; background push disabled"
            );
            return None;
        }
        if private_key_bytes.len() != 32 {
            warn!(
                len = private_key_bytes.len(),
                "VAPID_PRIVATE_KEY must be a 32-byte P-256 private scalar; background push disabled"
            );
            return None;
        }
        if SigningKey::from_slice(&private_key_bytes).is_err() {
            warn!("VAPID_PRIVATE_KEY is not a valid P-256 key; background push disabled");
            return None;
        }
        let subject = subject
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("mailto:admin@sunrise.scheenen.dev")
            .to_string();
        // Re-validate the stored endpoint at send time as defense in depth.
        let http = match reqwest::Client::builder()
            .user_agent("hng-stats/0.1")
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .build()
        {
            Ok(client) => client,
            Err(err) => {
                warn!(error = %err, "Failed to build push HTTP client; background push disabled");
                return None;
            }
        };
        Some(Self {
            public_key_b64: public_key.to_string(),
            public_key_bytes,
            private_key_bytes,
            subject,
            http,
        })
    }

    pub fn public_key(&self) -> &str {
        &self.public_key_b64
    }

    pub async fn send(&self, row: &PushSubscriptionRow, payload: &Value) -> Result<u16> {
        validate_push_endpoint(&row.endpoint)?;
        let message = serde_json::to_vec(payload)?;
        let (body, authorization) = build_encrypted_push(self, row, &message)?;
        let response = self
            .http
            .post(&row.endpoint)
            .header("Authorization", authorization)
            .header("Content-Encoding", "aes128gcm")
            .header("TTL", "3600")
            .header("Urgency", "high")
            .header("Content-Type", "application/octet-stream")
            .body(body)
            .send()
            .await
            .context("push request failed")?;
        Ok(response.status().as_u16())
    }
}

fn is_allowed_push_host(host: &str) -> bool {
    host == "fcm.googleapis.com"
        || host == "web.push.apple.com"
        || host.ends_with(".push.apple.com")
        || host == "push.services.mozilla.com"
        || host.ends_with(".push.services.mozilla.com")
        || host.ends_with(".notify.windows.com")
}

fn validate_push_endpoint(endpoint: &str) -> Result<()> {
    if endpoint.len() < 12 || endpoint.len() > PUSH_ENDPOINT_MAX_LEN {
        bail!("Invalid push endpoint");
    }
    let url = reqwest::Url::parse(endpoint).map_err(|_| anyhow!("Invalid push endpoint"))?;
    if url.scheme() != "https" {
        bail!("Invalid push endpoint");
    }
    if !url.username().is_empty() || url.password().is_some() {
        bail!("Invalid push endpoint");
    }
    if url.port().is_some_and(|port| port != 443) {
        bail!("Invalid push endpoint");
    }
    if url.fragment().is_some() {
        bail!("Invalid push endpoint");
    }
    let host = url
        .host_str()
        .ok_or_else(|| anyhow!("Invalid push endpoint"))?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if host.is_empty() || !is_allowed_push_host(&host) {
        bail!("Invalid push endpoint");
    }
    Ok(())
}

fn valid_safe_id(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_len
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

pub fn validate_subscribe_request(req: &PushSubscribeRequest) -> Result<()> {
    validate_push_endpoint(req.endpoint.trim())?;
    let p256dh = URL_SAFE_NO_PAD
        .decode(req.keys.p256dh.trim())
        .map_err(|_| anyhow!("Invalid p256dh key"))?;
    if p256dh.len() != 65 || p256dh[0] != 4 || PublicKey::from_sec1_bytes(&p256dh).is_err() {
        bail!("Invalid p256dh key");
    }
    let auth = URL_SAFE_NO_PAD
        .decode(req.keys.auth.trim())
        .map_err(|_| anyhow!("Invalid auth secret"))?;
    if auth.len() != 16 {
        bail!("Invalid auth secret");
    }
    let battlefield_id = req.battlefield_id.trim();
    if !valid_safe_id(battlefield_id, 128) {
        bail!("Invalid battlefieldId");
    }
    let name = req.battlefield_name.trim();
    if name.is_empty() || name.len() > 200 || name.chars().any(|c| c.is_control()) {
        bail!("Invalid battlefieldName");
    }
    if let Some(war_id) = req.war_id.as_deref().map(str::trim) {
        if !war_id.is_empty() && !valid_safe_id(war_id, 200) {
            bail!("Invalid warId");
        }
    }
    Ok(())
}

pub fn validate_unsubscribe_request(req: &PushUnsubscribeRequest) -> Result<()> {
    validate_push_endpoint(req.endpoint.trim())?;
    if let Some(id) = req.battlefield_id.as_deref().map(str::trim) {
        if !id.is_empty() && !valid_safe_id(id, 128) {
            bail!("Invalid battlefieldId");
        }
    }
    Ok(())
}

pub fn resolve_battle_state(
    war_map: &WarMapSnapshot,
    battlefield_id: &str,
) -> Option<&'static str> {
    if let Some(game) = war_map
        .action_games
        .iter()
        .find(|game| game.battlefield_id == battlefield_id)
    {
        return Some(if game.ending { "ending" } else { "running" });
    }
    if war_map.active_battles.iter().any(|id| id == battlefield_id) {
        return Some("starting");
    }
    Some("ended")
}

pub async fn latest_snapshot_for_push(state: &AppState) -> Option<Snapshot> {
    if let Some(snapshot) = state.cache.get_json::<Snapshot>(LATEST_CACHE_KEY).await {
        return Some(snapshot);
    }
    get_latest_snapshot(&state.pool).await.ok().flatten()
}

#[derive(diesel::QueryableByName)]
struct CountRow {
    #[diesel(sql_type = BigInt)]
    count: i64,
}

async fn load_subscriptions_page(
    pool: &DbPool,
    after_id: i64,
    limit: i64,
) -> Result<Vec<PushSubscriptionRow>> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let rows = diesel::sql_query(
        "SELECT id, endpoint, p256dh, auth, battlefield_id, battlefield_name, war_id, state
         FROM push_subscriptions WHERE id > $1 ORDER BY id ASC LIMIT $2",
    )
    .bind::<BigInt, _>(after_id)
    .bind::<BigInt, _>(limit)
    .load::<PushSubscriptionRow>(&mut conn)
    .await
    .map_err(|e| anyhow!("load push subscriptions failed: {e}"))?;
    Ok(rows)
}

pub async fn upsert_subscription(
    pool: &DbPool,
    endpoint: &str,
    p256dh: &str,
    auth: &str,
    battlefield_id: &str,
    battlefield_name: &str,
    war_id: Option<&str>,
    state: &str,
) -> Result<PushSubscriptionRow> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let existing: CountRow = diesel::sql_query(
        "SELECT COUNT(*)::bigint AS count FROM push_subscriptions
         WHERE endpoint = $1 AND battlefield_id = $2",
    )
    .bind::<Text, _>(endpoint)
    .bind::<Text, _>(battlefield_id)
    .get_result(&mut conn)
    .await
    .map_err(|e| anyhow!("push subscription lookup failed: {e}"))?;
    if existing.count == 0 {
        let same_key: CountRow = diesel::sql_query(
            "SELECT COUNT(*)::bigint AS count FROM push_subscriptions
             WHERE p256dh = $1 AND auth = $2 AND battlefield_id = $3",
        )
        .bind::<Text, _>(p256dh)
        .bind::<Text, _>(auth)
        .bind::<Text, _>(battlefield_id)
        .get_result(&mut conn)
        .await
        .map_err(|e| anyhow!("push subscription key lookup failed: {e}"))?;
        if same_key.count >= PUSH_MAX_PER_KEY_BATTLEFIELD {
            bail!("Too many subscriptions for this push key");
        }
        let same_key_total: CountRow = diesel::sql_query(
            "SELECT COUNT(*)::bigint AS count FROM push_subscriptions
             WHERE p256dh = $1 AND auth = $2",
        )
        .bind::<Text, _>(p256dh)
        .bind::<Text, _>(auth)
        .get_result(&mut conn)
        .await
        .map_err(|e| anyhow!("push subscription total key lookup failed: {e}"))?;
        if same_key_total.count >= PUSH_MAX_PER_KEY_TOTAL {
            bail!("Too many subscriptions for this push key");
        }
        let total: CountRow =
            diesel::sql_query("SELECT COUNT(*)::bigint AS count FROM push_subscriptions")
                .get_result(&mut conn)
                .await
                .map_err(|e| anyhow!("push subscription count failed: {e}"))?;
        if total.count >= PUSH_MAX_TOTAL {
            bail!("Push subscription capacity reached");
        }
    }
    let row = diesel::sql_query(
        "INSERT INTO push_subscriptions
            (endpoint, p256dh, auth, battlefield_id, battlefield_name, war_id, state, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
         ON CONFLICT (endpoint, battlefield_id) DO UPDATE SET
            p256dh = EXCLUDED.p256dh,
            auth = EXCLUDED.auth,
            battlefield_name = EXCLUDED.battlefield_name,
            war_id = EXCLUDED.war_id,
            state = EXCLUDED.state,
            updated_at = EXCLUDED.updated_at
         RETURNING id, endpoint, p256dh, auth, battlefield_id, battlefield_name, war_id, state",
    )
    .bind::<Text, _>(endpoint)
    .bind::<Text, _>(p256dh)
    .bind::<Text, _>(auth)
    .bind::<Text, _>(battlefield_id)
    .bind::<Text, _>(battlefield_name)
    .bind::<Nullable<Text>, _>(war_id)
    .bind::<Text, _>(state)
    .bind::<BigInt, _>(now)
    .get_result::<PushSubscriptionRow>(&mut conn)
    .await
    .map_err(|e| anyhow!("upsert push subscription failed: {e}"))?;
    // Keep a single browser endpoint bounded across battlefield churn.
    diesel::sql_query(
        "DELETE FROM push_subscriptions
         WHERE endpoint = $1
           AND id NOT IN (
               SELECT id FROM push_subscriptions
               WHERE endpoint = $1
               ORDER BY updated_at DESC, id DESC
               LIMIT $2
           )",
    )
    .bind::<Text, _>(endpoint)
    .bind::<BigInt, _>(PUSH_MAX_PER_ENDPOINT)
    .execute(&mut conn)
    .await
    .map_err(|e| anyhow!("push subscription trim failed: {e}"))?;
    Ok(row)
}

pub async fn delete_subscription(
    pool: &DbPool,
    endpoint: &str,
    battlefield_id: Option<&str>,
) -> Result<usize> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let deleted = if let Some(battlefield_id) = battlefield_id {
        diesel::sql_query(
            "DELETE FROM push_subscriptions WHERE endpoint = $1 AND battlefield_id = $2",
        )
        .bind::<Text, _>(endpoint)
        .bind::<Text, _>(battlefield_id)
        .execute(&mut conn)
        .await
    } else {
        diesel::sql_query("DELETE FROM push_subscriptions WHERE endpoint = $1")
            .bind::<Text, _>(endpoint)
            .execute(&mut conn)
            .await
    }
    .map_err(|e| anyhow!("delete push subscription failed: {e}"))?;
    Ok(deleted)
}

async fn update_subscription_states(pool: &DbPool, ids: &[i64], state: &str) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let now = chrono::Utc::now().timestamp_millis();
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    diesel::sql_query(
        "UPDATE push_subscriptions SET state = $1, updated_at = $2 WHERE id = ANY($3)",
    )
    .bind::<Text, _>(state)
    .bind::<BigInt, _>(now)
    .bind::<Array<BigInt>, _>(ids.to_vec())
    .execute(&mut conn)
    .await
    .map_err(|e| anyhow!("update push subscription states failed: {e}"))?;
    Ok(())
}

async fn delete_subscription_ids(pool: &DbPool, ids: &[i64]) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    diesel::sql_query("DELETE FROM push_subscriptions WHERE id = ANY($1)")
        .bind::<Array<BigInt>, _>(ids.to_vec())
        .execute(&mut conn)
        .await
        .map_err(|e| anyhow!("delete push subscriptions failed: {e}"))?;
    Ok(())
}

async fn delete_subscriptions_by_endpoint(pool: &DbPool, endpoint: &str) -> Result<()> {
    let _ = delete_subscription(pool, endpoint, None).await?;
    Ok(())
}

fn generate_ephemeral_secret() -> Result<EphemeralSecret> {
    let mut rng = SysRng;
    EphemeralSecret::try_generate_from_rng(&mut rng).map_err(|err| anyhow!("OS RNG failed: {err}"))
}

fn fill_random(bytes: &mut [u8]) -> Result<()> {
    let mut rng = SysRng;
    rng.try_fill_bytes(bytes)
        .map_err(|err| anyhow!("OS RNG failed: {err}"))
}

fn build_encrypted_push(
    client: &PushClient,
    row: &PushSubscriptionRow,
    message: &[u8],
) -> Result<(Vec<u8>, String)> {
    if message.len() > 3000 {
        bail!("Push payload is too large");
    }
    let receiver_public_bytes = URL_SAFE_NO_PAD
        .decode(row.p256dh.trim())
        .context("invalid p256dh key")?;
    let receiver_public =
        PublicKey::from_sec1_bytes(&receiver_public_bytes).context("invalid p256dh key")?;
    let auth_secret = URL_SAFE_NO_PAD
        .decode(row.auth.trim())
        .context("invalid auth secret")?;
    if auth_secret.len() != 16 {
        bail!("Invalid auth secret");
    }

    let ephemeral_secret = generate_ephemeral_secret()?;
    let ephemeral_public = ephemeral_secret.public_key().to_sec1_point(false);
    let ephemeral_public_bytes = ephemeral_public.as_bytes();
    if ephemeral_public_bytes.len() != 65 {
        bail!("Invalid ephemeral public key");
    }
    let shared = ephemeral_secret.diffie_hellman(&receiver_public);
    let shared_bytes = shared.raw_secret_bytes();

    let mut auth_info =
        Vec::with_capacity(14 + receiver_public_bytes.len() + ephemeral_public_bytes.len());
    auth_info.extend_from_slice(b"WebPush: info\0");
    auth_info.extend_from_slice(&receiver_public_bytes);
    auth_info.extend_from_slice(ephemeral_public_bytes);

    let hkdf_auth = Hkdf::<Sha256>::new(Some(&auth_secret), &shared_bytes[..]);
    let mut ikm: [u8; 32] = Default::default();
    hkdf_auth
        .expand(&auth_info, &mut ikm)
        .map_err(|_| anyhow!("HKDF expand failed"))?;

    let mut salt: [u8; 16] = Default::default();
    fill_random(&mut salt)?;
    let hkdf_salt = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let mut content_key: [u8; 16] = Default::default();
    hkdf_salt
        .expand(b"Content-Encoding: aes128gcm\0", &mut content_key)
        .map_err(|_| anyhow!("HKDF expand failed"))?;
    let mut nonce: [u8; 12] = Default::default();
    hkdf_salt
        .expand(b"Content-Encoding: nonce\0", &mut nonce)
        .map_err(|_| anyhow!("HKDF expand failed"))?;

    let mut plaintext = Vec::with_capacity(message.len() + 1);
    plaintext.extend_from_slice(message);
    plaintext.push(0x02);

    let cipher =
        Aes128Gcm::new_from_slice(&content_key).map_err(|_| anyhow!("invalid AES key length"))?;
    let ciphertext = cipher
        .encrypt(&Nonce::from(nonce), plaintext.as_slice())
        .map_err(|_| anyhow!("AES-GCM encrypt failed"))?;

    let mut body = Vec::with_capacity(16 + 4 + 1 + ephemeral_public_bytes.len() + ciphertext.len());
    body.extend_from_slice(&salt);
    body.extend_from_slice(&PUSH_RECORD_SIZE.to_be_bytes());
    body.push(ephemeral_public_bytes.len() as u8);
    body.extend_from_slice(ephemeral_public_bytes);
    body.extend_from_slice(&ciphertext);

    let authorization = vapid_authorization(client, &row.endpoint)?;
    Ok((body, authorization))
}

fn vapid_authorization(client: &PushClient, endpoint: &str) -> Result<String> {
    let url = reqwest::Url::parse(endpoint).context("invalid push endpoint URL")?;
    let mut audience = format!("{}://{}", url.scheme(), url.host_str().unwrap_or_default());
    if let Some(port) = url.port() {
        audience.push_str(&format!(":{port}"));
    }
    let header = json!({"typ": "JWT", "alg": "ES256"});
    let claims = json!({
        "aud": audience,
        "exp": chrono::Utc::now().timestamp() + 12 * 3600,
        "sub": client.subject,
    });
    let header_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header)?);
    let claims_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims)?);
    let signing_input = format!("{header_b64}.{claims_b64}");
    let signing_key =
        SigningKey::from_slice(&client.private_key_bytes).context("invalid VAPID private key")?;
    let signature: Signature = signing_key.sign(signing_input.as_bytes());
    let signature_b64 = URL_SAFE_NO_PAD.encode(signature.to_bytes());
    let jwt = format!("{signing_input}.{signature_b64}");
    Ok(format!(
        "vapid t={jwt}, k={}",
        URL_SAFE_NO_PAD.encode(&client.public_key_bytes)
    ))
}

pub fn spawn_worker(state: AppState) {
    if state.push.is_none() {
        return;
    }
    tokio::spawn(async move {
        let mut events = state.events.subscribe();
        let mut last_signature: Option<String> = None;
        last_signature = run_transition_check(state.clone(), last_signature).await;
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        interval.tick().await;
        loop {
            tokio::select! {
                _ = state.shutdown.cancelled() => break,
                event = events.recv() => {
                    match event {
                        Ok(event) => {
                            if event.kind == "live" || event.kind == "snapshot" {
                                last_signature = run_transition_check(state.clone(), last_signature).await;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            last_signature = run_transition_check(state.clone(), last_signature).await;
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
                _ = interval.tick() => {
                    last_signature = run_transition_check(state.clone(), last_signature).await;
                }
            }
        }
    });
}

async fn run_transition_check(state: AppState, last_signature: Option<String>) -> Option<String> {
    let snapshot = latest_snapshot_for_push(&state).await?;
    let war_map = snapshot.war_map.as_ref()?;
    let active_war_id = snapshot
        .wars
        .first()
        .map(|war| war.id.as_str())
        .unwrap_or("");
    let signature = format!(
        "{active_war_id}:{}",
        serde_json::to_string(war_map).unwrap_or_default()
    );
    if last_signature.as_deref() == Some(signature.as_str()) {
        return last_signature;
    }
    match process_transitions(&state, &snapshot, war_map).await {
        Ok(()) => Some(signature),
        Err(err) => {
            warn!(error = %err, "Battle push transition check failed");
            last_signature
        }
    }
}

async fn process_transitions(
    state: &AppState,
    snapshot: &Snapshot,
    war_map: &WarMapSnapshot,
) -> Result<()> {
    let active_war_id = snapshot.wars.first().map(|war| war.id.as_str());
    let mut last_id = 0i64;
    let mut state_updates: HashMap<&'static str, Vec<i64>> = HashMap::new();
    let mut delete_ids: Vec<i64> = Vec::new();
    let mut notifications: Vec<(PushSubscriptionRow, &'static str)> = Vec::new();
    loop {
        let page = load_subscriptions_page(&state.pool, last_id, PUSH_PAGE_SIZE).await?;
        if page.is_empty() {
            break;
        }
        last_id = page.last().map(|row| row.id).unwrap_or(last_id);
        for row in page {
            let next_state = if row
                .war_id
                .as_deref()
                .is_some_and(|war_id| active_war_id.is_some_and(|active| war_id != active))
            {
                "ended"
            } else {
                let Some(resolved) = resolve_battle_state(war_map, &row.battlefield_id) else {
                    continue;
                };
                resolved
            };
            if next_state == row.state {
                continue;
            }
            match next_state {
                "ending" if row.state != "ending" && row.state != "ended" => {
                    state_updates.entry("ending").or_default().push(row.id);
                    notifications.push((row, "ending"));
                }
                "ended" => {
                    delete_ids.push(row.id);
                    notifications.push((row, "ended"));
                }
                other => {
                    state_updates.entry(other).or_default().push(row.id);
                }
            }
        }
    }
    let mut db_error: Option<anyhow::Error> = None;
    for (next_state, ids) in &state_updates {
        if let Err(err) = update_subscription_states(&state.pool, ids, next_state).await {
            db_error.get_or_insert(err);
        }
    }
    if let Err(err) = delete_subscription_ids(&state.pool, &delete_ids).await {
        db_error.get_or_insert(err);
    }
    if !notifications.is_empty() {
        let state = AppState::clone(state);
        let permits = std::sync::Arc::new(tokio::sync::Semaphore::new(PUSH_SEND_CONCURRENCY));
        let mut tasks = tokio::task::JoinSet::new();
        for (row, next_state) in notifications {
            let state = AppState::clone(&state);
            let permits = permits.clone();
            tasks.spawn(async move {
                let Ok(_permit) = permits.acquire_owned().await else {
                    return;
                };
                notify_battle(&state, &row, next_state).await;
            });
        }
        while tasks.join_next().await.is_some() {}
    }
    if let Some(err) = db_error {
        return Err(err);
    }
    Ok(())
}

async fn notify_battle(state: &AppState, row: &PushSubscriptionRow, next_state: &str) {
    let Some(push) = state.push.as_ref() else {
        return;
    };
    let ending = next_state == "ending";
    let title = if ending {
        format!("Battle ending: {}", row.battlefield_name)
    } else {
        format!("Battle ended: {}", row.battlefield_name)
    };
    let body = if ending {
        format!("{} has entered the ending phase.", row.battlefield_name)
    } else {
        format!("{} is no longer active.", row.battlefield_name)
    };
    let payload = json!({
        "title": title,
        "body": body,
        "tag": format!("hng-battle-{}-{}", row.battlefield_id, next_state),
        "url": "/war/map",
        "battlefieldId": row.battlefield_id,
        "state": next_state,
    });
    match push.send(row, &payload).await {
        Ok(status) if (200..300).contains(&status) => {
            info!(
                battlefield_id = %row.battlefield_id,
                state = next_state,
                status,
                "Battle push sent"
            );
        }
        Ok(404 | 410) => {
            warn!(
                battlefield_id = %row.battlefield_id,
                state = next_state,
                "Push subscription is gone; removing endpoint"
            );
            if let Err(err) = delete_subscriptions_by_endpoint(&state.pool, &row.endpoint).await {
                warn!(error = %err, "Failed to remove expired push subscriptions");
            }
        }
        Ok(status) => {
            warn!(
                battlefield_id = %row.battlefield_id,
                state = next_state,
                status,
                "Battle push rejected by push service"
            );
        }
        Err(err) => {
            warn!(
                battlefield_id = %row.battlefield_id,
                state = next_state,
                error = %err,
                "Battle push send failed"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_vapid_key_shapes() {
        let public_key = "BH_c5xED25CntlOm5Q5KhsLelrWB5eU8PZNrKZ_x0GnGTosZF07uJYbibO-syaF4B1L-Ll_sky9iat6QB7_8-z8";
        let private_key = "WMkO-EGWZFKgtAv4hJOYncz6WI84XMLtGFCtewHepHY";
        assert!(PushClient::new(Some(public_key), Some(private_key), None).is_some());
        assert!(PushClient::new(Some("bad"), Some(private_key), None).is_none());
    }

    #[test]
    fn encrypts_push_payload_and_signs_vapid() {
        use aes_gcm::aead::Aead;
        use p256::ecdsa::VerifyingKey;
        use p256::ecdsa::signature::Verifier;

        let public_key = "BH_c5xED25CntlOm5Q5KhsLelrWB5eU8PZNrKZ_x0GnGTosZF07uJYbibO-syaF4B1L-Ll_sky9iat6QB7_8-z8";
        let private_key = "WMkO-EGWZFKgtAv4hJOYncz6WI84XMLtGFCtewHepHY";
        let client = PushClient::new(Some(public_key), Some(private_key), None).unwrap();

        let receiver_secret = generate_ephemeral_secret().unwrap();
        let receiver_public = receiver_secret.public_key().to_sec1_point(false);
        let receiver_bytes = receiver_public.as_bytes();
        let mut auth_secret = [0u8; 16];
        fill_random(&mut auth_secret).unwrap();
        let row = PushSubscriptionRow {
            id: 1,
            endpoint: "https://push.example.test/sub".to_string(),
            p256dh: URL_SAFE_NO_PAD.encode(receiver_bytes),
            auth: URL_SAFE_NO_PAD.encode(auth_secret),
            battlefield_id: "123".to_string(),
            battlefield_name: "Test City".to_string(),
            war_id: None,
            state: "running".to_string(),
        };
        let message = br#"{"title":"Battle ending: Test City","body":"Test City has entered the ending phase."}"#;
        let (body, authorization) = build_encrypted_push(&client, &row, message).unwrap();

        let salt = &body[..16];
        let record_size = u32::from_be_bytes(body[16..20].try_into().unwrap());
        assert_eq!(record_size, PUSH_RECORD_SIZE);
        let id_len = body[20] as usize;
        let sender_public_bytes = &body[21..21 + id_len];
        let ciphertext = &body[21 + id_len..];
        let sender_public = PublicKey::from_sec1_bytes(sender_public_bytes).unwrap();
        let shared = receiver_secret.diffie_hellman(&sender_public);

        let mut auth_info = Vec::new();
        auth_info.extend_from_slice(b"WebPush: info\0");
        auth_info.extend_from_slice(receiver_bytes);
        auth_info.extend_from_slice(sender_public_bytes);
        let hkdf_auth = Hkdf::<Sha256>::new(Some(&auth_secret), &shared.raw_secret_bytes()[..]);
        let mut ikm: [u8; 32] = Default::default();
        hkdf_auth.expand(&auth_info, &mut ikm).unwrap();
        let hkdf_salt = Hkdf::<Sha256>::new(Some(salt), &ikm);
        let mut content_key: [u8; 16] = Default::default();
        hkdf_salt
            .expand(b"Content-Encoding: aes128gcm\0", &mut content_key)
            .unwrap();
        let mut nonce: [u8; 12] = Default::default();
        hkdf_salt
            .expand(b"Content-Encoding: nonce\0", &mut nonce)
            .unwrap();
        let cipher = Aes128Gcm::new_from_slice(&content_key).unwrap();
        let plaintext = cipher.decrypt(&Nonce::from(nonce), ciphertext).unwrap();
        let mut expected = message.to_vec();
        expected.push(0x02);
        assert_eq!(plaintext, expected);

        assert!(authorization.starts_with("vapid t="));
        let token = authorization
            .split("t=")
            .nth(1)
            .and_then(|value| value.split(',').next())
            .unwrap();
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);
        let signing_input = format!("{}.{}", parts[0], parts[1]);
        let signature_bytes = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
        let signature = Signature::from_slice(&signature_bytes).unwrap();
        let verifying_key = VerifyingKey::from_sec1_bytes(&client.public_key_bytes).unwrap();
        verifying_key
            .verify(signing_input.as_bytes(), &signature)
            .unwrap();
    }

    #[test]
    fn resolves_active_battle_states() {
        let war_map = WarMapSnapshot {
            active_battles: vec!["1".to_string(), "2".to_string(), "3".to_string()],
            action_games: vec![
                crate::models::WarMapActionGame {
                    battlefield_id: "2".to_string(),
                    players: 4,
                    ending: false,
                },
                crate::models::WarMapActionGame {
                    battlefield_id: "3".to_string(),
                    players: 4,
                    ending: true,
                },
            ],
            ..Default::default()
        };
        assert_eq!(resolve_battle_state(&war_map, "1"), Some("starting"));
        assert_eq!(resolve_battle_state(&war_map, "2"), Some("running"));
        assert_eq!(resolve_battle_state(&war_map, "3"), Some("ending"));
        assert_eq!(resolve_battle_state(&war_map, "4"), Some("ended"));
    }

    #[test]
    fn validates_subscribe_keys_and_ids() {
        let receiver_secret = generate_ephemeral_secret().unwrap();
        let receiver_public = receiver_secret.public_key().to_sec1_point(false);
        let mut auth_secret = [0u8; 16];
        fill_random(&mut auth_secret).unwrap();
        let valid = PushSubscribeRequest {
            endpoint: "https://fcm.googleapis.com/fcm/send/abc".to_string(),
            keys: PushKeys {
                p256dh: URL_SAFE_NO_PAD.encode(receiver_public.as_bytes()),
                auth: URL_SAFE_NO_PAD.encode(auth_secret),
            },
            battlefield_id: "123".to_string(),
            battlefield_name: "Test City".to_string(),
            war_id: Some("war-1".to_string()),
        };
        assert!(validate_subscribe_request(&valid).is_ok());

        let mut bad_curve = PushSubscribeRequest {
            endpoint: valid.endpoint.clone(),
            keys: PushKeys {
                p256dh: URL_SAFE_NO_PAD.encode([&[4u8][..], &[0u8; 64][..]].concat()),
                auth: valid.keys.auth.clone(),
            },
            battlefield_id: valid.battlefield_id.clone(),
            battlefield_name: valid.battlefield_name.clone(),
            war_id: valid.war_id.clone(),
        };
        assert!(validate_subscribe_request(&bad_curve).is_err());

        bad_curve.keys = valid.keys.clone();
        bad_curve.battlefield_id = "bad/id".to_string();
        assert!(validate_subscribe_request(&bad_curve).is_err());

        bad_curve.battlefield_id = valid.battlefield_id.clone();
        bad_curve.battlefield_name = "bad\nname".to_string();
        assert!(validate_subscribe_request(&bad_curve).is_err());
    }

    #[test]
    fn validates_push_endpoint_targets() {
        for bad in [
            "http://fcm.googleapis.com/fcm/send/abc",
            "https://localhost/push",
            "https://127.0.0.1/push",
            "https://[::1]/push",
            "https://push.example.com/send",
            "https://push.example.com:8443/send",
            "https://user:pass@fcm.googleapis.com/send",
            "https://printer.local/push",
            "https://service.internal/push",
            "https://fcm.googleapis.com.evil.example/send",
            "https://fcm.googleapis.com/fcm/send/abc#frag",
        ] {
            assert!(
                validate_push_endpoint(bad).is_err(),
                "endpoint should be rejected: {bad}"
            );
        }
        for good in [
            "https://fcm.googleapis.com/fcm/send/abc",
            "https://updates.push.services.mozilla.com/wpush/v2/abc",
            "https://wns2-par02p.notify.windows.com/w/?token=abc",
            "https://web.push.apple.com/abc",
        ] {
            assert!(
                validate_push_endpoint(good).is_ok(),
                "endpoint should be accepted: {good}"
            );
        }
    }
}
