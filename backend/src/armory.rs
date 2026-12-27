use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, LazyLock, RwLock};
use std::time::Duration;

use anyhow::{Context, Result};
use axum::body::Bytes;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tracing::{info, warn};

use crate::state::AppState;
use crate::wardata::{
    Fields, Localization, PricingRaw, discover_game_files, fetch_game_localization,
    fetch_game_tables, format_internal_name, localized_text, read_faction_templates, read_pricing,
    read_table,
};

const ARMORY_REFRESH_SECONDS: u64 = 3600;
const ARMORY_RETRY_SECONDS: u64 = 300;
const ARMORY_INITIAL_TIMEOUT_SECONDS: u64 = 30;
const ARMORY_CACHE_KEY: &str = "hng-stats:armory:v3";
const ARMORY_CACHE_TTL_SECONDS: u64 = 7 * 24 * 3600;

const ARMORY_TABLES: [&str; 15] = [
    "weapontemplate",
    "ammotemplate",
    "weaponAmmoMapping",
    "WeaponModifierTemplate",
    "WeaponModMapping",
    "WeaponModCategory",
    "weaponslotcategory",
    "vehicletemplate",
    "VehicleWeaponSlot",
    "vehicleupgradetemplate",
    "VehicleUpgradeSlot",
    "factiontemplate",
    "Pricing",
    "combatbadgetemplate",
    "combatbadgetype",
];

pub struct ArmoryAsset {
    pub body: Bytes,
    pub etag: String,
}

impl std::fmt::Debug for ArmoryAsset {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ArmoryAsset")
            .field("body_len", &self.body.len())
            .field("etag", &self.etag)
            .finish()
    }
}

static CURRENT: LazyLock<RwLock<Option<Arc<ArmoryAsset>>>> = LazyLock::new(|| RwLock::new(None));
static LAST_SIGNATURE: LazyLock<RwLock<Option<String>>> = LazyLock::new(|| RwLock::new(None));

fn build_asset(body: &str) -> ArmoryAsset {
    let digest = Sha256::digest(body.as_bytes());
    let etag = format!("\"{}\"", URL_SAFE_NO_PAD.encode(digest));
    ArmoryAsset {
        body: Bytes::copy_from_slice(body.as_bytes()),
        etag,
    }
}

pub fn current() -> Option<Arc<ArmoryAsset>> {
    CURRENT
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Loads cached armory data from Valkey if available, performs an initial
/// refresh when necessary, and starts the periodic file-server refresher.
pub async fn initialize(state: &AppState) {
    let cached = load_cached(state).await;
    if cached {
        info!("Loaded armory data from Valkey cache");
    }
    if current().is_none() {
        match tokio::time::timeout(
            Duration::from_secs(ARMORY_INITIAL_TIMEOUT_SECONDS),
            refresh_once(state),
        )
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                warn!(error = %err, "Initial armory refresh failed; endpoint unavailable until retry")
            }
            Err(_) => {
                warn!("Initial armory refresh timed out; endpoint unavailable until retry")
            }
        }
    }
    let initial_delay = if cached && current().is_some() {
        Duration::from_secs(5)
    } else if current().is_some() {
        Duration::from_secs(ARMORY_REFRESH_SECONDS)
    } else {
        Duration::from_secs(ARMORY_RETRY_SECONDS)
    };
    spawn_refresher(state.clone(), initial_delay);
}

async fn load_cached(state: &AppState) -> bool {
    let Some(body) = state.cache.get_string(ARMORY_CACHE_KEY).await else {
        return false;
    };
    match serde_json::from_str::<serde_json::Value>(&body) {
        Ok(value)
            if value.get("weapons").is_some()
                && value.get("vehicles").is_some()
                && value.get("badges").is_some() =>
        {
            let asset = Arc::new(build_asset(&body));
            let mut guard = CURRENT
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = Some(asset);
            true
        }
        Ok(_) => {
            warn!("Cached armory data is missing expected fields");
            false
        }
        Err(err) => {
            warn!(error = %err, "Cached armory data is not valid JSON");
            false
        }
    }
}

pub fn spawn_refresher(state: AppState, initial_delay: Duration) {
    tokio::spawn(async move {
        let shutdown = state.shutdown.clone();
        let mut delay = initial_delay;
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => break,
                _ = tokio::time::sleep(delay) => {}
            }
            delay = match refresh_once(&state).await {
                Ok(()) => Duration::from_secs(ARMORY_REFRESH_SECONDS),
                Err(err) => {
                    warn!(error = %err, "Armory refresh failed; keeping current data");
                    Duration::from_secs(ARMORY_RETRY_SECONDS)
                }
            };
        }
    });
}

async fn refresh_once(state: &AppState) -> Result<()> {
    let discovery = discover_game_files(state).await?;
    let signature = format!("armory:{}", discovery.signature);
    let already_applied = {
        let guard = LAST_SIGNATURE
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.as_deref() == Some(signature.as_str())
    };
    if already_applied {
        if let Some(asset) = current() {
            if let Ok(text) = std::str::from_utf8(&asset.body) {
                state
                    .cache
                    .put_string(ARMORY_CACHE_KEY, text, ARMORY_CACHE_TTL_SECONDS)
                    .await;
            }
        }
        return Ok(());
    }

    let table_data = fetch_game_tables(state, &discovery, &ARMORY_TABLES).await?;
    let localization = match fetch_game_localization(state, &discovery).await {
        Ok(localization) => localization,
        Err(err) => {
            warn!(error = %err, "Failed to load armory localization; using internal names");
            Localization::default()
        }
    };
    let build = build_armory(&table_data, &localization)?;
    let payload = ArmoryPayload {
        weapons: build.weapons,
        vehicles: build.vehicles,
        badges: build.badges,
    };
    let body = serde_json::to_string(&payload).context("serialize armory payload")?;
    let new_asset = Arc::new(build_asset(&body));
    let changed = current().is_none_or(|current_asset| current_asset.etag != new_asset.etag);
    let weapon_count = payload.weapons.weapons.len();
    let ammo_count = payload.weapons.ammo.len();
    let modifier_count = payload.weapons.modifiers.len();
    let vehicle_count = payload.vehicles.vehicles.len();
    let mounted_weapon_count = payload.vehicles.mounted_weapons.len();
    if changed {
        let mut guard = CURRENT
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(new_asset);
        info!(
            version = ?discovery.version,
            weapon_count,
            ammo_count,
            modifier_count,
            vehicle_count,
            mounted_weapon_count,
            "Updated armory data from game file servers"
        );
    } else {
        info!(
            version = ?discovery.version,
            weapon_count,
            ammo_count,
            modifier_count,
            vehicle_count,
            mounted_weapon_count,
            "Armory data is up to date with game file servers"
        );
    }
    state
        .cache
        .put_string(ARMORY_CACHE_KEY, &body, ARMORY_CACHE_TTL_SECONDS)
        .await;
    let mut guard = LAST_SIGNATURE
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard = Some(signature);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArmoryPayload {
    weapons: WeaponsJson,
    vehicles: VehiclesJson,
    badges: ArmoryBadgesJson,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArmoryBadgesJson {
    types: Vec<ArmoryBadgeTypeJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArmoryBadgeTypeJson {
    id: i64,
    name: String,
    tiers: Vec<ArmoryBadgeTierJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArmoryBadgeTierJson {
    tier: String,
    value: f64,
}

// ---------------------------------------------------------------------------
// Armory: weapons, ammunition, modifiers, and vehicles
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct PriceJson {
    gold: f64,
    warfunds: f64,
    credits: f64,
}

impl PriceJson {
    fn from_raw(raw: &PricingRaw) -> Self {
        Self {
            gold: raw.gold,
            warfunds: raw.warfunds,
            credits: raw.credits,
        }
    }
}

#[derive(Default)]
struct PricingIndex {
    weapon_buy: HashMap<i64, PriceJson>,
    weapon_repair: HashMap<i64, PriceJson>,
    ammo_buy: HashMap<i64, PriceJson>,
    ammo_repair: HashMap<i64, PriceJson>,
    modifier_buy: HashMap<i64, PriceJson>,
    modifier_repair: HashMap<i64, PriceJson>,
    vehicle_buy: HashMap<i64, PriceJson>,
    vehicle_repair: HashMap<i64, PriceJson>,
    upgrade_buy: HashMap<i64, PriceJson>,
    upgrade_repair: HashMap<i64, PriceJson>,
}

impl PricingIndex {
    fn from_rows(rows: Vec<PricingRaw>) -> Self {
        let mut index = Self::default();
        for row in rows {
            let price = PriceJson::from_raw(&row);
            match row.kind.as_str() {
                "weapontemplate" => {
                    index.weapon_buy.insert(row.object_id, price);
                }
                "WeaponMaxConditionRepair" => {
                    index.weapon_repair.insert(row.object_id, price);
                }
                "ammotemplate" => {
                    index.ammo_buy.insert(row.object_id, price);
                }
                "AmmoMaxConditionRepair" => {
                    index.ammo_repair.insert(row.object_id, price);
                }
                "WeaponModifierTemplate" => {
                    index.modifier_buy.insert(row.object_id, price);
                }
                "WeaponModifierMaxConditionRepair" => {
                    index.modifier_repair.insert(row.object_id, price);
                }
                "vehicletemplate" => {
                    index.vehicle_buy.insert(row.object_id, price);
                }
                "VehicleMaxConditionRepair" => {
                    index.vehicle_repair.insert(row.object_id, price);
                }
                "vehicleupgradetemplate" => {
                    index.upgrade_buy.insert(row.object_id, price);
                }
                "VehicleUpgradeMaxConditionRepair" => {
                    index.upgrade_repair.insert(row.object_id, price);
                }
                _ => {}
            }
        }
        index
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArmoryCategoryJson {
    id: i64,
    name: String,
    count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WeaponsJson {
    weapons: Vec<WeaponJson>,
    ammo: Vec<AmmoJson>,
    modifiers: Vec<WeaponModifierJson>,
    categories: Vec<ArmoryCategoryJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VehiclesJson {
    vehicles: Vec<VehicleJson>,
    mounted_weapons: Vec<WeaponJson>,
    upgrades: Vec<VehicleUpgradeJson>,
    categories: Vec<ArmoryCategoryJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WeaponJson {
    id: i64,
    name: String,
    display_name: String,
    short_name: String,
    description: String,
    category_id: i64,
    category: String,
    slot_id: i64,
    slot: String,
    faction_template_id: i64,
    faction_name: String,
    faction_tag: String,
    master_id: i64,
    stats: WeaponStatsJson,
    default_ammo_id: Option<i64>,
    ammo_ids: Vec<i64>,
    modifier_ids: Vec<i64>,
    buy_price: Option<PriceJson>,
    repair_price: Option<PriceJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WeaponStatsJson {
    fire_force: f64,
    camera_recoil_right: f64,
    camera_recoil_up: f64,
    camera_recoil_variance: f64,
    sway_stand_mode: f64,
    sway_crouch_mode: f64,
    sway_prone_mode: f64,
    sway_precision_modifier: f64,
    sway_fatigue: f64,
    sway_speed: f64,
    aim_penalty_precision_modifier: f64,
    aim_penalty_per_bullet: f64,
    aim_penalty_turn: f64,
    aim_penalty_contraction_per_sec: f64,
    base_cone_fire: f64,
    recoil_time: f64,
    fire_at: f64,
    chamber_time: f64,
    reload_time: f64,
    clip_size: i64,
    mag_low_limit: i64,
    respawn_time: f64,
    charge_time: f64,
    equip_time: f64,
    effect_shell_speed: f64,
    aim_fov1: f64,
    aim_fov2: f64,
    aim_fov3: f64,
    ammo_speed_mod: f64,
    ammo_range_max_mod: f64,
    ammo_damage_mod: f64,
    ammo_damage_far_mod: f64,
    ammo_range_near_mod: f64,
    ammo_range_far_mod: f64,
    ammo_armor_penetration_angle_mod: f64,
    ammo_armor_penetration_angle_falloff_mod: f64,
    ammo_armor_min_damage_mod: f64,
    ammo_armor_max_damage_mod: f64,
    ammo_armor_min_penetration_mod: f64,
    ammo_armor_max_penetration_mod: f64,
    equipment_points_cost: i64,
    max_condition: f64,
    wear_per_shot: f64,
    wear_per_battle: f64,
    can_adjust_clip_count: bool,
    fire_mode_auto: bool,
    fire_mode_single: bool,
    deploy_pool_cost: i64,
    precision_mode_acceleration: f64,
    item_type: i64,
    two_handed: bool,
    cartridge_type_id: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AmmoJson {
    id: i64,
    name: String,
    display_name: String,
    ammo_type: i64,
    speed: f64,
    range_max: f64,
    propulsion_time: f64,
    damage: f64,
    damage_far: f64,
    range_near: f64,
    range_far: f64,
    explosion_damage: f64,
    explosion_radius: f64,
    explosion_timer: f64,
    proximity_dist: f64,
    trigger_delay: f64,
    timeout: f64,
    armor_penetration_angle: f64,
    armor_penetration_angle_falloff: f64,
    armor_min_damage: f64,
    armor_max_damage: f64,
    armor_correction_angle: f64,
    armor_penetration_trigger_min_thickness: f64,
    armor_min_penetration: f64,
    armor_max_penetration: f64,
    ricochet_angle: f64,
    armor_explosion_min_penetration: f64,
    armor_explosion_max_penetration: f64,
    armor_penetration_near_range: f64,
    armor_penetration_far_range: f64,
    armor_penetration_far_percent: f64,
    armor_explosion_min_damage: f64,
    armor_explosion_max_damage: f64,
    max_condition: f64,
    wear_per_shot: f64,
    wear_per_battle: f64,
    for_sale: bool,
    projectile_type: i64,
    cone_modifier: f64,
    recoil_modifier: f64,
    cartridge_type_id: i64,
    consumable_effect: f64,
    deploy_pool_cost: i64,
    armor_damage_far_percent: f64,
    buy_price: Option<PriceJson>,
    repair_price: Option<PriceJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WeaponModifierJson {
    id: i64,
    name: String,
    display_name: String,
    range_near: f64,
    range_far: f64,
    damage: f64,
    damage_far: f64,
    camera_recoil_right: f64,
    camera_recoil_up: f64,
    camera_recoil_variance: f64,
    recoil_time: f64,
    chamber_time: f64,
    cone_stand_mode: f64,
    cone_crouch_mode: f64,
    cone_prone_mode: f64,
    cone_aim_modifier: f64,
    cone_contraction_per_second: f64,
    max_condition: f64,
    wear_per_shot: f64,
    wear_per_battle: f64,
    for_sale: bool,
    category_id: i64,
    category_name: String,
    category_slot: i64,
    sight_magnification: f64,
    sight_dist_min: f64,
    sight_dist_max: f64,
    sight_dist_increment: f64,
    deploy_pool_cost: i64,
    buy_price: Option<PriceJson>,
    repair_price: Option<PriceJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VehicleJson {
    id: i64,
    name: String,
    display_name: String,
    description: String,
    category_id: i64,
    category: String,
    faction_template_id: i64,
    faction_name: String,
    faction_tag: String,
    hit_points: i64,
    armor_hp_multiplier: f64,
    mass: f64,
    speed: f64,
    speed_off_road: f64,
    reverse_speed: f64,
    max_condition: f64,
    deploy_pool_cost: i64,
    main_weapon_id: Option<i64>,
    aux_weapon_ids: Vec<i64>,
    upgrade_ids: Vec<i64>,
    buy_price: Option<PriceJson>,
    repair_price: Option<PriceJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VehicleUpgradeJson {
    id: i64,
    name: String,
    display_name: String,
    description: String,
    upgrade_type: i64,
    buy_price: Option<PriceJson>,
    repair_price: Option<PriceJson>,
}

struct ArmoryBuild {
    weapons: WeaponsJson,
    vehicles: VehiclesJson,
    badges: ArmoryBadgesJson,
}

fn round6(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    (value * 1_000_000.0).round() / 1_000_000.0
}

fn weapon_category_label(id: i64) -> &'static str {
    match id {
        4 => "Equipment",
        5 => "Anti-personnel mines",
        6 => "Anti-tank mines",
        7 => "Anti-tank grenades",
        8 => "Anti-tank launchers",
        9 => "Grenades",
        10 => "Melee",
        11 => "Semi-auto rifles",
        12 => "Bolt-action rifles",
        13 => "Assault rifles & flamethrowers",
        14 => "Light machine guns",
        16 => "Submachine guns",
        17 => "Handguns",
        20 => "Tank cannons",
        21 => "Coaxial machine guns",
        23 => "Mounted machine guns",
        24 => "Aircraft cannons",
        25 => "Aircraft machine guns",
        26 => "Bombs",
        27 => "Vehicle cannons",
        28 => "Tank cannons",
        29 => "Tank destroyer cannons",
        32 => "Mounted guns",
        33 => "Autocannons",
        _ => "Other",
    }
}

fn vehicle_category_label(id: i64) -> &'static str {
    match id {
        0 => "Civilian",
        3 => "Heavy Fighter Planes",
        7 => "Medium Tanks",
        8 => "Tank Destroyers",
        9 => "Armored Personnel Carriers",
        10 => "Transport Planes",
        11 => "Motorbikes",
        12 => "Light Tanks",
        15 => "Terrain Vehicles",
        16 => "Recon Vehicles",
        17 => "Heavy Tanks",
        18 => "Heavy Tank Destroyers",
        20 => "Fighter Planes",
        21 => "Recon Planes",
        50 => "Anti-air",
        _ => "Other",
    }
}

fn vehicle_category_order(id: i64) -> i64 {
    match id {
        15 => 1,
        11 => 2,
        9 => 3,
        16 => 4,
        12 => 5,
        7 => 6,
        17 => 7,
        8 => 8,
        18 => 9,
        21 => 10,
        20 => 11,
        3 => 12,
        10 => 13,
        50 => 14,
        0 => 15,
        _ => 99,
    }
}

fn slot_label(raw: &str) -> String {
    match raw {
        "primary" => "Primary".to_string(),
        "sidearm" => "Sidearm".to_string(),
        "closecombat" => "Close combat".to_string(),
        "equipment" => "Equipment".to_string(),
        other => format_internal_name(other),
    }
}

fn modifier_slot_label(slot: i64) -> &'static str {
    match slot {
        1 => "Ammunition",
        2 => "Barrel",
        3 => "Internal",
        4 => "Sight",
        5 => "Trigger",
        _ => "Modifier",
    }
}

fn localized_title(localization: &Localization, kind: &str, id: i64) -> Option<String> {
    localized_text(localization, &format!("{kind}/{id}Title"))
}

fn strip_bracket_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix('[') {
        if let Some((_, after)) = rest.split_once("] ") {
            return after.trim().to_string();
        }
    }
    raw.trim().to_string()
}

fn build_weapon_stats(row: &Fields) -> WeaponStatsJson {
    WeaponStatsJson {
        fire_force: round6(row.number(3)),
        camera_recoil_right: round6(row.number(4)),
        camera_recoil_up: round6(row.number(5)),
        camera_recoil_variance: round6(row.number(6)),
        sway_stand_mode: round6(row.number(7)),
        sway_crouch_mode: round6(row.number(8)),
        sway_prone_mode: round6(row.number(9)),
        sway_precision_modifier: round6(row.number(10)),
        sway_fatigue: round6(row.number(41)),
        sway_speed: round6(row.number(42)),
        aim_penalty_precision_modifier: round6(row.number(11)),
        aim_penalty_per_bullet: round6(row.number(12)),
        aim_penalty_turn: round6(row.number(13)),
        aim_penalty_contraction_per_sec: round6(row.number(14)),
        base_cone_fire: round6(row.number(15)),
        recoil_time: round6(row.number(16)),
        fire_at: round6(row.number(17)),
        chamber_time: round6(row.number(18)),
        reload_time: round6(row.number(19)),
        clip_size: row.int(20),
        mag_low_limit: row.int(21),
        respawn_time: round6(row.number(22)),
        charge_time: round6(row.number(23)),
        equip_time: round6(row.number(31)),
        effect_shell_speed: round6(row.number(32)),
        aim_fov1: round6(row.number(28)),
        aim_fov2: round6(row.number(29)),
        aim_fov3: round6(row.number(30)),
        ammo_speed_mod: round6(row.number(80)),
        ammo_range_max_mod: round6(row.number(81)),
        ammo_damage_mod: round6(row.number(82)),
        ammo_damage_far_mod: round6(row.number(83)),
        ammo_range_near_mod: round6(row.number(84)),
        ammo_range_far_mod: round6(row.number(85)),
        ammo_armor_penetration_angle_mod: round6(row.number(86)),
        ammo_armor_penetration_angle_falloff_mod: round6(row.number(87)),
        ammo_armor_min_damage_mod: round6(row.number(88)),
        ammo_armor_max_damage_mod: round6(row.number(89)),
        ammo_armor_min_penetration_mod: round6(row.number(90)),
        ammo_armor_max_penetration_mod: round6(row.number(91)),
        equipment_points_cost: row.int(59),
        max_condition: round6(row.number(61)),
        wear_per_shot: round6(row.number(62)),
        wear_per_battle: round6(row.number(63)),
        can_adjust_clip_count: row.bool_at(64),
        fire_mode_auto: row.bool_at(95),
        fire_mode_single: row.bool_at(96),
        deploy_pool_cost: row.int(99),
        precision_mode_acceleration: round6(row.number(78)),
        item_type: row.int(75),
        two_handed: row.bool_at(68),
        cartridge_type_id: row.int(92),
    }
}

fn build_ammo_json(row: &Fields, localization: &Localization, pricing: &PricingIndex) -> AmmoJson {
    let id = row.int(1);
    let name = row.string(3);
    let display_name = localized_title(localization, "ammotemplate", id)
        .unwrap_or_else(|| strip_bracket_prefix(&name));
    AmmoJson {
        id,
        name,
        display_name,
        ammo_type: row.int(2),
        speed: round6(row.number(4)),
        range_max: round6(row.number(5)),
        propulsion_time: round6(row.number(6)),
        damage: round6(row.number(7)),
        damage_far: round6(row.number(8)),
        range_near: round6(row.number(9)),
        range_far: round6(row.number(10)),
        explosion_damage: round6(row.number(11)),
        explosion_radius: round6(row.number(12)),
        explosion_timer: round6(row.number(13)),
        proximity_dist: round6(row.number(15)),
        trigger_delay: round6(row.number(16)),
        timeout: round6(row.number(17)),
        armor_penetration_angle: round6(row.number(18)),
        armor_penetration_angle_falloff: round6(row.number(19)),
        armor_min_damage: round6(row.number(20)),
        armor_max_damage: round6(row.number(21)),
        armor_correction_angle: round6(row.number(22)),
        armor_penetration_trigger_min_thickness: round6(row.number(23)),
        armor_min_penetration: round6(row.number(24)),
        armor_max_penetration: round6(row.number(25)),
        ricochet_angle: round6(row.number(26)),
        armor_explosion_min_penetration: round6(row.number(27)),
        armor_explosion_max_penetration: round6(row.number(28)),
        armor_penetration_near_range: round6(row.number(29)),
        armor_penetration_far_range: round6(row.number(30)),
        armor_penetration_far_percent: round6(row.number(31)),
        armor_explosion_min_damage: round6(row.number(32)),
        armor_explosion_max_damage: round6(row.number(33)),
        max_condition: round6(row.number(34)),
        wear_per_shot: round6(row.number(35)),
        wear_per_battle: round6(row.number(36)),
        for_sale: row.bool_at(37),
        projectile_type: row.int(38),
        cone_modifier: round6(row.number(39)),
        recoil_modifier: round6(row.number(40)),
        cartridge_type_id: row.int(41),
        consumable_effect: round6(row.number(43)),
        deploy_pool_cost: row.int(44),
        armor_damage_far_percent: round6(row.number(45)),
        buy_price: pricing.ammo_buy.get(&id).copied(),
        repair_price: pricing.ammo_repair.get(&id).copied(),
    }
}

fn build_modifier_json(
    row: &Fields,
    localization: &Localization,
    pricing: &PricingIndex,
    categories: &HashMap<i64, (String, i64)>,
) -> WeaponModifierJson {
    let id = row.int(1);
    let name = row.string(2);
    let display_name = localized_title(localization, "weaponmodifiertemplate", id)
        .unwrap_or_else(|| strip_bracket_prefix(&name));
    let category_id = row.int(28);
    let (category_name, category_slot) = categories
        .get(&category_id)
        .map(|(name, slot)| (name.clone(), *slot))
        .unwrap_or_else(|| ("Modifier".to_string(), 0));
    WeaponModifierJson {
        id,
        name,
        display_name,
        range_near: round6(row.number(9)),
        range_far: round6(row.number(10)),
        damage: round6(row.number(11)),
        damage_far: round6(row.number(12)),
        camera_recoil_right: round6(row.number(13)),
        camera_recoil_up: round6(row.number(14)),
        camera_recoil_variance: round6(row.number(15)),
        recoil_time: round6(row.number(16)),
        chamber_time: round6(row.number(17)),
        cone_stand_mode: round6(row.number(18)),
        cone_crouch_mode: round6(row.number(19)),
        cone_prone_mode: round6(row.number(20)),
        cone_aim_modifier: round6(row.number(21)),
        cone_contraction_per_second: round6(row.number(22)),
        max_condition: round6(row.number(23)),
        wear_per_shot: round6(row.number(24)),
        wear_per_battle: round6(row.number(25)),
        for_sale: row.bool_at(26),
        category_id,
        category_name,
        category_slot,
        sight_magnification: round6(row.number(31)),
        sight_dist_min: round6(row.number(32)),
        sight_dist_max: round6(row.number(33)),
        sight_dist_increment: round6(row.number(34)),
        deploy_pool_cost: row.int(35),
        buy_price: pricing.modifier_buy.get(&id).copied(),
        repair_price: pricing.modifier_repair.get(&id).copied(),
    }
}

struct WeaponSerializationContext<'a> {
    localization: &'a Localization,
    pricing: &'a PricingIndex,
    factions: &'a HashMap<i64, (String, String)>,
    slots: &'a HashMap<i64, String>,
    ammo_by_weapon: &'a HashMap<i64, Vec<i64>>,
    default_ammo: &'a HashMap<i64, i64>,
    mods_by_weapon: &'a HashMap<i64, Vec<i64>>,
}

fn build_weapon_json(row: &Fields, ctx: &WeaponSerializationContext<'_>) -> WeaponJson {
    let id = row.int(1);
    let name = row.string(2);
    let display_name =
        localized_title(ctx.localization, "weapontemplate", id).unwrap_or_else(|| name.clone());
    let short_name = localized_text(ctx.localization, &format!("weapontemplate/{id}TitleShort"))
        .unwrap_or_else(|| display_name.clone());
    let description =
        localized_text(ctx.localization, &format!("weapontemplate/{id}Desc")).unwrap_or_default();
    let category_id = row.int(57);
    let slot_id = row.int(58);
    let slot_name = if slot_id == 0 {
        "Mounted".to_string()
    } else {
        ctx.slots
            .get(&slot_id)
            .map(|raw| slot_label(raw))
            .unwrap_or_else(|| "Unknown".to_string())
    };
    let faction_template_id = row.int(56);
    let (faction_name, faction_tag) = ctx
        .factions
        .get(&faction_template_id)
        .cloned()
        .unwrap_or_else(|| (String::new(), String::new()));

    let default_ammo_id = ctx.default_ammo.get(&id).copied();
    let mut ammo_ids = ctx.ammo_by_weapon.get(&id).cloned().unwrap_or_default();
    if let Some(default_id) = default_ammo_id {
        ammo_ids.retain(|ammo_id| *ammo_id != default_id);
        ammo_ids.sort_unstable();
        ammo_ids.dedup();
        ammo_ids.insert(0, default_id);
    } else {
        ammo_ids.sort_unstable();
        ammo_ids.dedup();
    }
    let mut modifier_ids = ctx.mods_by_weapon.get(&id).cloned().unwrap_or_default();
    modifier_ids.sort_unstable();
    modifier_ids.dedup();

    WeaponJson {
        id,
        name,
        display_name,
        short_name,
        description,
        category_id,
        category: weapon_category_label(category_id).to_string(),
        slot_id,
        slot: slot_name,
        faction_template_id,
        faction_name,
        faction_tag,
        master_id: row.int(97),
        stats: build_weapon_stats(row),
        default_ammo_id,
        ammo_ids,
        modifier_ids,
        buy_price: ctx.pricing.weapon_buy.get(&id).copied(),
        repair_price: ctx.pricing.weapon_repair.get(&id).copied(),
    }
}

fn build_armory_badges(type_rows: &[Fields], template_rows: &[Fields]) -> ArmoryBadgesJson {
    let type_names: HashMap<i64, String> = type_rows
        .iter()
        .map(|row| (row.int(1), row.string(2)))
        .collect();
    let mut by_type: BTreeMap<i64, Vec<(i64, f64)>> = BTreeMap::new();
    for row in template_rows {
        let type_id = row.int(2);
        let Some(name) = type_names.get(&type_id) else {
            continue;
        };
        let relevant = matches!(
            name.to_ascii_lowercase().as_str(),
            "heavy set"
                | "grenadier"
                | "fast reload"
                | "infantry first"
                | "infantry fist"
                | "gunner"
        );
        if !relevant {
            continue;
        }
        by_type
            .entry(type_id)
            .or_default()
            .push((row.int(1), round6(row.number(5))));
    }
    let mut types: Vec<ArmoryBadgeTypeJson> = by_type
        .into_iter()
        .filter_map(|(type_id, mut tiers_raw)| {
            let name = type_names.get(&type_id)?.clone();
            tiers_raw.sort_by_key(|(id, _)| *id);
            let tiers = tiers_raw
                .into_iter()
                .enumerate()
                .map(|(index, (_, value))| ArmoryBadgeTierJson {
                    tier: match index {
                        0 => "bronze",
                        1 => "silver",
                        _ => "gold",
                    }
                    .to_string(),
                    value,
                })
                .collect();
            Some(ArmoryBadgeTypeJson {
                id: type_id,
                name,
                tiers,
            })
        })
        .collect();
    types.sort_by_key(|entry| entry.id);
    ArmoryBadgesJson { types }
}

fn build_armory(
    files: &HashMap<&'static str, Vec<u8>>,
    localization: &Localization,
) -> Result<ArmoryBuild> {
    let get = |name: &'static str| -> Result<&[u8]> {
        files
            .get(name)
            .map(Vec::as_slice)
            .with_context(|| format!("missing decoded table {name}"))
    };
    let weapon_rows = read_table(get("weapontemplate")?, "weapontemplate")?;
    let ammo_rows = read_table(get("ammotemplate")?, "ammotemplate")?;
    let ammo_mapping_rows = read_table(get("weaponAmmoMapping")?, "weaponAmmoMapping")?;
    let modifier_rows = read_table(get("WeaponModifierTemplate")?, "WeaponModifierTemplate")?;
    let mod_mapping_rows = read_table(get("WeaponModMapping")?, "WeaponModMapping")?;
    let mod_category_rows = read_table(get("WeaponModCategory")?, "WeaponModCategory")?;
    let slot_rows = read_table(get("weaponslotcategory")?, "weaponslotcategory")?;
    let vehicle_rows = read_table(get("vehicletemplate")?, "vehicletemplate")?;
    let vehicle_weapon_rows = read_table(get("VehicleWeaponSlot")?, "VehicleWeaponSlot")?;
    let upgrade_rows = read_table(get("vehicleupgradetemplate")?, "vehicleupgradetemplate")?;
    let vehicle_upgrade_rows = read_table(get("VehicleUpgradeSlot")?, "VehicleUpgradeSlot")?;
    let badge_type_rows = read_table(get("combatbadgetype")?, "combatbadgetype")?;
    let badge_template_rows = read_table(get("combatbadgetemplate")?, "combatbadgetemplate")?;
    let factions_raw = read_faction_templates(get("factiontemplate")?)?;
    let badges = build_armory_badges(&badge_type_rows, &badge_template_rows);
    let pricing = PricingIndex::from_rows(read_pricing(get("Pricing")?)?);

    let factions: HashMap<i64, (String, String)> = factions_raw
        .iter()
        .map(|faction| (faction.id, (faction.name.clone(), faction.tag.clone())))
        .collect();
    let slots: HashMap<i64, String> = slot_rows
        .iter()
        .map(|row| (row.int(1), row.string(2)))
        .collect();
    let mod_categories: HashMap<i64, (String, i64)> = mod_category_rows
        .iter()
        .map(|row| (row.int(1), (row.string(2), row.int(4))))
        .collect();

    let mut default_ammo: HashMap<i64, i64> = HashMap::new();
    let mut ammo_by_weapon: HashMap<i64, Vec<i64>> = HashMap::new();
    for row in &ammo_mapping_rows {
        let weapon_id = row.int(2);
        let ammo_id = row.int(3);
        if weapon_id == 0 || ammo_id == 0 {
            continue;
        }
        let entry = ammo_by_weapon.entry(weapon_id).or_default();
        if !entry.contains(&ammo_id) {
            entry.push(ammo_id);
        }
        if row.int(4) != 0 {
            default_ammo.entry(weapon_id).or_insert(ammo_id);
        }
    }

    let mut mods_by_weapon: HashMap<i64, Vec<i64>> = HashMap::new();
    for row in &mod_mapping_rows {
        let modifier_id = row.int(2);
        let weapon_id = row.int(3);
        if modifier_id == 0 || weapon_id == 0 {
            continue;
        }
        let entry = mods_by_weapon.entry(weapon_id).or_default();
        if !entry.contains(&modifier_id) {
            entry.push(modifier_id);
        }
    }

    let mut weapon_index_by_id: HashMap<i64, usize> = HashMap::new();
    for (index, row) in weapon_rows.iter().enumerate() {
        let id = row.int(1);
        if id != 0 {
            weapon_index_by_id.insert(id, index);
        }
    }

    struct WeaponCandidate {
        index: usize,
        id: i64,
        display_name: String,
        buy_price: Option<PriceJson>,
    }
    let mut candidates: Vec<WeaponCandidate> = Vec::new();
    for (index, row) in weapon_rows.iter().enumerate() {
        let id = row.int(1);
        if id == 0 {
            continue;
        }
        let category_id = row.int(57);
        let slot_id = row.int(58);
        let wanted_category =
            (4..=14).contains(&category_id) || category_id == 16 || category_id == 17;
        if !wanted_category || !(1..=4).contains(&slot_id) {
            continue;
        }
        let Some(display_name) = localized_title(localization, "weapontemplate", id) else {
            continue;
        };
        candidates.push(WeaponCandidate {
            index,
            id,
            display_name,
            buy_price: pricing.weapon_buy.get(&id).copied(),
        });
    }
    let priced_titles: HashSet<String> = candidates
        .iter()
        .filter(|candidate| candidate.buy_price.is_some())
        .map(|candidate| candidate.display_name.clone())
        .collect();
    candidates.retain(|candidate| {
        candidate.buy_price.is_some() || !priced_titles.contains(&candidate.display_name)
    });

    let mut needed_ammo_ids: HashSet<i64> = HashSet::new();
    let mut needed_modifier_ids: HashSet<i64> = HashSet::new();
    for candidate in &candidates {
        if let Some(ammo_ids) = ammo_by_weapon.get(&candidate.id) {
            needed_ammo_ids.extend(ammo_ids.iter().copied());
        }
        if let Some(modifier_ids) = mods_by_weapon.get(&candidate.id) {
            needed_modifier_ids.extend(modifier_ids.iter().copied());
        }
    }

    let mut weapon_slot_rows: Vec<(i64, i64, i64, i64, i64)> = vehicle_weapon_rows
        .iter()
        .map(|row| (row.int(1), row.int(2), row.int(3), row.int(5), row.int(7)))
        .filter(|(row_id, vehicle_id, weapon_id, _, _)| {
            *row_id != 0 && *vehicle_id != 0 && *weapon_id != 0
        })
        .collect();
    weapon_slot_rows.sort_unstable_by_key(|row| row.0);
    let mut slots_by_vehicle: HashMap<i64, Vec<(i64, i64, i64)>> = HashMap::new();
    for (_, vehicle_id, weapon_id, slot_index, flag) in weapon_slot_rows {
        slots_by_vehicle
            .entry(vehicle_id)
            .or_default()
            .push((weapon_id, slot_index, flag));
    }

    let mut upgrade_ids_by_vehicle: HashMap<i64, Vec<i64>> = HashMap::new();
    for row in &vehicle_upgrade_rows {
        let vehicle_id = row.int(2);
        let upgrade_id = row.int(3);
        if vehicle_id == 0 || upgrade_id == 0 {
            continue;
        }
        let entry = upgrade_ids_by_vehicle.entry(vehicle_id).or_default();
        if !entry.contains(&upgrade_id) {
            entry.push(upgrade_id);
        }
    }

    struct VehicleSelection {
        index: usize,
        id: i64,
        display_name: String,
        main_weapon_id: Option<i64>,
        aux_weapon_ids: Vec<i64>,
        upgrade_ids: Vec<i64>,
    }
    let mut vehicle_selections: Vec<VehicleSelection> = Vec::new();
    let mut needed_vehicle_weapon_ids: HashSet<i64> = HashSet::new();
    let mut needed_upgrade_ids: HashSet<i64> = HashSet::new();
    for (index, row) in vehicle_rows.iter().enumerate() {
        let id = row.int(1);
        if id == 0 || row.int(5) != 1 {
            continue;
        }
        let Some(display_name) = localized_title(localization, "vehicletemplate", id) else {
            continue;
        };
        let vehicle_slots = slots_by_vehicle.get(&id).cloned().unwrap_or_default();
        let mut main_weapon_id = None;
        let mut main_slot_position = None;
        for (position, (weapon_id, slot_index, flag)) in vehicle_slots.iter().enumerate() {
            if *slot_index == 1 && *flag == 0 {
                let Some(_) = weapon_index_by_id.get(weapon_id) else {
                    continue;
                };
                main_weapon_id = Some(*weapon_id);
                main_slot_position = Some(position);
                break;
            }
        }
        let main_has_aux_mount = main_weapon_id.is_some_and(|main_id| {
            vehicle_slots
                .iter()
                .any(|(weapon_id, _, flag)| *weapon_id == main_id && *flag == 1)
        });
        let mut aux_weapon_ids = Vec::new();
        for (position, (weapon_id, _, _)) in vehicle_slots.iter().enumerate() {
            if Some(position) == main_slot_position {
                continue;
            }
            if weapon_index_by_id.get(weapon_id).is_none() {
                continue;
            }
            if Some(*weapon_id) == main_weapon_id && !main_has_aux_mount {
                continue;
            }
            if !aux_weapon_ids.contains(weapon_id) {
                aux_weapon_ids.push(*weapon_id);
            }
        }
        let mut upgrade_ids = upgrade_ids_by_vehicle.get(&id).cloned().unwrap_or_default();
        upgrade_ids.sort_unstable();
        for weapon_id in main_weapon_id.iter().chain(aux_weapon_ids.iter()) {
            needed_vehicle_weapon_ids.insert(*weapon_id);
            if let Some(ammo_ids) = ammo_by_weapon.get(weapon_id) {
                needed_ammo_ids.extend(ammo_ids.iter().copied());
            }
            if let Some(modifier_ids) = mods_by_weapon.get(weapon_id) {
                needed_modifier_ids.extend(modifier_ids.iter().copied());
            }
        }
        needed_upgrade_ids.extend(upgrade_ids.iter().copied());
        vehicle_selections.push(VehicleSelection {
            index,
            id,
            display_name,
            main_weapon_id,
            aux_weapon_ids,
            upgrade_ids,
        });
    }

    let ammo: Vec<AmmoJson> = ammo_rows
        .iter()
        .filter(|row| needed_ammo_ids.contains(&row.int(1)))
        .map(|row| build_ammo_json(row, localization, &pricing))
        .collect();
    let mut ammo = ammo;
    ammo.sort_by_key(|entry| entry.id);

    let modifiers: Vec<WeaponModifierJson> = modifier_rows
        .iter()
        .filter(|row| needed_modifier_ids.contains(&row.int(1)))
        .map(|row| build_modifier_json(row, localization, &pricing, &mod_categories))
        .collect();
    let mut modifiers = modifiers;
    modifiers.sort_by_key(|entry| entry.id);

    let weapon_ctx = WeaponSerializationContext {
        localization,
        pricing: &pricing,
        factions: &factions,
        slots: &slots,
        ammo_by_weapon: &ammo_by_weapon,
        default_ammo: &default_ammo,
        mods_by_weapon: &mods_by_weapon,
    };

    let mut weapons: Vec<WeaponJson> = candidates
        .iter()
        .filter_map(|candidate| weapon_rows.get(candidate.index))
        .map(|row| build_weapon_json(row, &weapon_ctx))
        .collect();
    weapons.sort_by(|left, right| {
        left.display_name
            .to_lowercase()
            .cmp(&right.display_name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });

    let mut mounted_weapons: Vec<WeaponJson> = needed_vehicle_weapon_ids
        .iter()
        .filter_map(|weapon_id| weapon_index_by_id.get(weapon_id))
        .filter_map(|index| weapon_rows.get(*index))
        .map(|row| {
            let mut weapon = build_weapon_json(row, &weapon_ctx);
            weapon.buy_price = None;
            weapon.repair_price = None;
            weapon
        })
        .collect();
    mounted_weapons.sort_by(|left, right| {
        left.display_name
            .to_lowercase()
            .cmp(&right.display_name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });

    let upgrades: Vec<VehicleUpgradeJson> = upgrade_rows
        .iter()
        .filter(|row| needed_upgrade_ids.contains(&row.int(1)))
        .map(|row| {
            let id = row.int(1);
            let name = row.string(2);
            let display_name = localized_title(localization, "vehicleupgradetemplate", id)
                .unwrap_or_else(|| name.clone());
            let description =
                localized_text(localization, &format!("vehicleupgradetemplate/{id}Desc"))
                    .unwrap_or_default();
            VehicleUpgradeJson {
                id,
                name,
                display_name,
                description,
                upgrade_type: row.int(4),
                buy_price: pricing.upgrade_buy.get(&id).copied(),
                repair_price: pricing.upgrade_repair.get(&id).copied(),
            }
        })
        .collect();
    let mut upgrades = upgrades;
    upgrades.sort_by(|left, right| {
        left.display_name
            .to_lowercase()
            .cmp(&right.display_name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });

    let mut vehicles: Vec<VehicleJson> = vehicle_selections
        .iter()
        .filter_map(|selection| {
            let row = vehicle_rows.get(selection.index)?;
            let id = selection.id;
            let name = row.string(2);
            let description = localized_text(localization, &format!("vehicletemplate/{id}Desc"))
                .unwrap_or_default();
            let category_id = row.int(4);
            let faction_template_id = row.int(3);
            let (faction_name, faction_tag) = factions
                .get(&faction_template_id)
                .cloned()
                .unwrap_or_else(|| (String::new(), String::new()));
            Some(VehicleJson {
                id,
                name,
                display_name: selection.display_name.clone(),
                description,
                category_id,
                category: vehicle_category_label(category_id).to_string(),
                faction_template_id,
                faction_name,
                faction_tag,
                hit_points: row.int(82),
                armor_hp_multiplier: round6(row.number(84)),
                mass: round6(row.number(11)),
                speed: round6(row.number(13)),
                speed_off_road: round6(row.number(14)),
                reverse_speed: round6(row.number(68)),
                max_condition: round6(row.number(35)),
                deploy_pool_cost: row.int(83),
                main_weapon_id: selection.main_weapon_id,
                aux_weapon_ids: selection.aux_weapon_ids.clone(),
                upgrade_ids: selection.upgrade_ids.clone(),
                buy_price: pricing.vehicle_buy.get(&id).copied(),
                repair_price: pricing.vehicle_repair.get(&id).copied(),
            })
        })
        .collect();
    vehicles.sort_by(|left, right| {
        vehicle_category_order(left.category_id)
            .cmp(&vehicle_category_order(right.category_id))
            .then_with(|| {
                left.display_name
                    .to_lowercase()
                    .cmp(&right.display_name.to_lowercase())
            })
            .then_with(|| left.id.cmp(&right.id))
    });

    let mut weapon_category_counts: BTreeMap<i64, usize> = BTreeMap::new();
    for weapon in &weapons {
        *weapon_category_counts
            .entry(weapon.category_id)
            .or_default() += 1;
    }
    let weapon_categories: Vec<ArmoryCategoryJson> = weapon_category_counts
        .into_iter()
        .map(|(id, count)| ArmoryCategoryJson {
            id,
            name: weapon_category_label(id).to_string(),
            count,
        })
        .collect();

    let mut vehicle_category_counts: BTreeMap<i64, usize> = BTreeMap::new();
    for vehicle in &vehicles {
        *vehicle_category_counts
            .entry(vehicle.category_id)
            .or_default() += 1;
    }
    let mut vehicle_categories: Vec<ArmoryCategoryJson> = vehicle_category_counts
        .into_iter()
        .map(|(id, count)| ArmoryCategoryJson {
            id,
            name: vehicle_category_label(id).to_string(),
            count,
        })
        .collect();
    vehicle_categories.sort_by_key(|category| vehicle_category_order(category.id));

    Ok(ArmoryBuild {
        weapons: WeaponsJson {
            weapons,
            ammo,
            modifiers,
            categories: weapon_categories,
        },
        vehicles: VehiclesJson {
            vehicles,
            mounted_weapons,
            upgrades,
            categories: vehicle_categories,
        },
        badges,
    })
}
