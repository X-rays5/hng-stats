import { apiUrl } from "@/lib/api";

export interface ArmoryPrice {
  gold: number;
  warfunds: number;
  credits: number;
}

export interface ArmoryWeaponStats {
  fireForce: number;
  cameraRecoilRight: number;
  cameraRecoilUp: number;
  cameraRecoilVariance: number;
  swayStandMode: number;
  swayCrouchMode: number;
  swayProneMode: number;
  swayPrecisionModifier: number;
  swayFatigue: number;
  swaySpeed: number;
  aimPenaltyPrecisionModifier: number;
  aimPenaltyPerBullet: number;
  aimPenaltyTurn: number;
  aimPenaltyContractionPerSec: number;
  baseConeFire: number;
  recoilTime: number;
  fireAt: number;
  chamberTime: number;
  reloadTime: number;
  clipSize: number;
  magLowLimit: number;
  respawnTime: number;
  chargeTime: number;
  equipTime: number;
  effectShellSpeed: number;
  aimFov1: number;
  aimFov2: number;
  aimFov3: number;
  ammoSpeedMod: number;
  ammoRangeMaxMod: number;
  ammoDamageMod: number;
  ammoDamageFarMod: number;
  ammoRangeNearMod: number;
  ammoRangeFarMod: number;
  ammoArmorPenetrationAngleMod: number;
  ammoArmorPenetrationAngleFalloffMod: number;
  ammoArmorMinDamageMod: number;
  ammoArmorMaxDamageMod: number;
  ammoArmorMinPenetrationMod: number;
  ammoArmorMaxPenetrationMod: number;
  equipmentPointsCost: number;
  maxCondition: number;
  wearPerShot: number;
  wearPerBattle: number;
  canAdjustClipCount: boolean;
  fireModeAuto: boolean;
  fireModeSingle: boolean;
  deployPoolCost: number;
  precisionModeAcceleration: number;
  itemType: number;
  twoHanded: boolean;
  cartridgeTypeId: number;
}

export interface ArmoryAmmo {
  id: number;
  name: string;
  displayName: string;
  ammoType: number;
  speed: number;
  rangeMax: number;
  propulsionTime: number;
  damage: number;
  damageFar: number;
  rangeNear: number;
  rangeFar: number;
  explosionDamage: number;
  explosionRadius: number;
  explosionTimer: number;
  proximityDist: number;
  triggerDelay: number;
  timeout: number;
  armorPenetrationAngle: number;
  armorPenetrationAngleFalloff: number;
  armorMinDamage: number;
  armorMaxDamage: number;
  armorCorrectionAngle: number;
  armorPenetrationTriggerMinThickness: number;
  armorMinPenetration: number;
  armorMaxPenetration: number;
  ricochetAngle: number;
  armorExplosionMinPenetration: number;
  armorExplosionMaxPenetration: number;
  armorPenetrationNearRange: number;
  armorPenetrationFarRange: number;
  armorPenetrationFarPercent: number;
  armorExplosionMinDamage: number;
  armorExplosionMaxDamage: number;
  maxCondition: number;
  wearPerShot: number;
  wearPerBattle: number;
  forSale: boolean;
  projectileType: number;
  coneModifier: number;
  recoilModifier: number;
  cartridgeTypeId: number;
  consumableEffect: number;
  deployPoolCost: number;
  armorDamageFarPercent: number;
  buyPrice: ArmoryPrice | null;
  repairPrice: ArmoryPrice | null;
}

export interface ArmoryModifier {
  id: number;
  name: string;
  displayName: string;
  rangeNear: number;
  rangeFar: number;
  damage: number;
  damageFar: number;
  cameraRecoilRight: number;
  cameraRecoilUp: number;
  cameraRecoilVariance: number;
  recoilTime: number;
  chamberTime: number;
  coneStandMode: number;
  coneCrouchMode: number;
  coneProneMode: number;
  coneAimModifier: number;
  coneContractionPerSecond: number;
  maxCondition: number;
  wearPerShot: number;
  wearPerBattle: number;
  forSale: boolean;
  categoryId: number;
  categoryName: string;
  categorySlot: number;
  sightMagnification: number;
  sightDistMin: number;
  sightDistMax: number;
  sightDistIncrement: number;
  deployPoolCost: number;
  buyPrice: ArmoryPrice | null;
  repairPrice: ArmoryPrice | null;
}

export interface ArmoryCategory {
  id: number;
  name: string;
  count: number;
}

export interface ArmoryWeapon {
  id: number;
  name: string;
  displayName: string;
  shortName: string;
  description: string;
  categoryId: number;
  category: string;
  slotId: number;
  slot: string;
  factionTemplateId: number;
  factionName: string;
  factionTag: string;
  masterId: number;
  stats: ArmoryWeaponStats;
  defaultAmmoId: number | null;
  ammoIds: number[];
  modifierIds: number[];
  buyPrice: ArmoryPrice | null;
  repairPrice: ArmoryPrice | null;
}

export interface ArmoryWeaponsCatalogue {
  weapons: ArmoryWeapon[];
  ammo: ArmoryAmmo[];
  modifiers: ArmoryModifier[];
  categories: ArmoryCategory[];
}

export interface ArmoryVehicle {
  id: number;
  name: string;
  displayName: string;
  description: string;
  categoryId: number;
  category: string;
  factionTemplateId: number;
  factionName: string;
  factionTag: string;
  hitPoints: number;
  armorHpMultiplier: number;
  mass: number;
  speed: number;
  speedOffRoad: number;
  reverseSpeed: number;
  maxCondition: number;
  deployPoolCost: number;
  mainWeaponId: number | null;
  auxWeaponIds: number[];
  upgradeIds: number[];
  buyPrice: ArmoryPrice | null;
  repairPrice: ArmoryPrice | null;
}

export interface ArmoryVehicleUpgrade {
  id: number;
  name: string;
  displayName: string;
  description: string;
  upgradeType: number;
  buyPrice: ArmoryPrice | null;
  repairPrice: ArmoryPrice | null;
}

export interface ArmoryBadgeTier {
  tier: "bronze" | "silver" | "gold";
  value: number;
}

export interface ArmoryBadgeType {
  id: number;
  name: string;
  tiers: ArmoryBadgeTier[];
}

export interface ArmoryBadges {
  types: ArmoryBadgeType[];
}

export interface ArmoryVehiclesCatalogue {
  vehicles: ArmoryVehicle[];
  mountedWeapons: ArmoryWeapon[];
  upgrades: ArmoryVehicleUpgrade[];
  categories: ArmoryCategory[];
}

export interface ArmoryPayload {
  weapons: ArmoryWeaponsCatalogue;
  vehicles: ArmoryVehiclesCatalogue;
  badges: ArmoryBadges;
}

export type HitLocationKey = "torso" | "head" | "arms" | "legs";
export type BadgeTier = "none" | "bronze" | "silver" | "gold";
export type BadgeKey =
  | "heavySet"
  | "fastReload"
  | "grenadier"
  | "vehicleDamage"
  | "gunner";

export type BadgeValues = Record<BadgeKey, number[]>;

export interface BadgeSettings {
  hitLocation: HitLocationKey;
  heavySet: BadgeTier;
  fastReload: BadgeTier;
  grenadier: BadgeTier;
  vehicleDamage: BadgeTier;
  gunner: BadgeTier;
  coneOfFireEnabled: boolean;
}

export const HIT_LOCATIONS: Array<{
  key: HitLocationKey;
  label: string;
  multiplier: number;
}> = [
  { key: "torso", label: "Torso", multiplier: 1 },
  { key: "head", label: "Head", multiplier: 3.58 },
  { key: "arms", label: "Arms", multiplier: 0.5 },
  { key: "legs", label: "Legs", multiplier: 0.8 },
];

export const BADGE_TIERS: Array<{ value: BadgeTier; label: string }> = [
  { value: "none", label: "None" },
  { value: "bronze", label: "Bronze" },
  { value: "silver", label: "Silver" },
  { value: "gold", label: "Gold" },
];

export const DEFAULT_BADGE_SETTINGS: BadgeSettings = {
  hitLocation: "torso",
  heavySet: "none",
  fastReload: "none",
  grenadier: "none",
  vehicleDamage: "none",
  gunner: "none",
  coneOfFireEnabled: false,
};

const FALLBACK_BADGE_VALUES: BadgeValues = {
  heavySet: [0.92, 0.89, 0.85],
  fastReload: [0.85, 0.77, 0.7],
  grenadier: [1.08, 1.11, 1.15],
  vehicleDamage: [1.13, 1.19, 1.25],
  gunner: [0.9, 0.85, 0.8],
};

const BADGE_TYPE_KEY_BY_NAME: Record<string, BadgeKey> = {
  "heavy set": "heavySet",
  "fast reload": "fastReload",
  grenadier: "grenadier",
  "infantry first": "vehicleDamage",
  "infantry fist": "vehicleDamage",
  gunner: "gunner",
};

function badgeValuesFromPayload(badges: ArmoryBadges | undefined): BadgeValues {
  const values: BadgeValues = {
    heavySet: [...FALLBACK_BADGE_VALUES.heavySet],
    fastReload: [...FALLBACK_BADGE_VALUES.fastReload],
    grenadier: [...FALLBACK_BADGE_VALUES.grenadier],
    vehicleDamage: [...FALLBACK_BADGE_VALUES.vehicleDamage],
    gunner: [...FALLBACK_BADGE_VALUES.gunner],
  };
  for (const type of badges?.types ?? []) {
    const key = BADGE_TYPE_KEY_BY_NAME[type.name.trim().toLowerCase()];
    if (!key) continue;
    const tiers = ["bronze", "silver", "gold"].map((tier) => {
      const found = type.tiers.find((entry) => entry.tier === tier);
      return found ? found.value : 1;
    });
    if (tiers.every((value) => Number.isFinite(value) && value > 0)) {
      values[key] = tiers;
    }
  }
  return values;
}

export function badgeTierValue(values: number[], tier: BadgeTier): number {
  if (tier === "none") return 1;
  const index = tier === "bronze" ? 0 : tier === "silver" ? 1 : 2;
  const value = values[index];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
}

export function hitLocationMultiplier(location: HitLocationKey): number {
  return HIT_LOCATIONS.find((entry) => entry.key === location)?.multiplier ?? 1;
}

let loadedArmory: ArmoryPayload | null = null;
let pendingArmory: Promise<ArmoryPayload> | null = null;

export async function loadArmory(signal?: AbortSignal): Promise<ArmoryPayload> {
  if (loadedArmory) return loadedArmory;
  if (pendingArmory && !signal) return pendingArmory;
  const request = (async () => {
    const res = await fetch(apiUrl("/api/armory"), {
      headers: { Accept: "application/json" },
      cache: "no-cache",
      signal,
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const message =
        body &&
        typeof body === "object" &&
        "error" in body &&
        typeof (body as { error: unknown }).error === "string"
          ? (body as { error: string }).error
          : `HTTP ${res.status}`;
      throw new Error(`Failed to load armory data: ${message}`);
    }
    const payload = body as Partial<ArmoryPayload> | null;
    if (
      !payload ||
      !payload.weapons ||
      !Array.isArray(payload.weapons.weapons) ||
      !Array.isArray(payload.weapons.ammo) ||
      !Array.isArray(payload.weapons.modifiers) ||
      !Array.isArray(payload.weapons.categories) ||
      !payload.vehicles ||
      !Array.isArray(payload.vehicles.vehicles) ||
      !Array.isArray(payload.vehicles.mountedWeapons) ||
      !Array.isArray(payload.vehicles.upgrades) ||
      !Array.isArray(payload.vehicles.categories) ||
      !payload.badges ||
      !Array.isArray(payload.badges.types)
    ) {
      throw new Error("Armory data response is invalid");
    }
    loadedArmory = payload as ArmoryPayload;
    return loadedArmory;
  })();
  pendingArmory = request;
  try {
    return await request;
  } finally {
    if (pendingArmory === request) pendingArmory = null;
  }
}

export function getArmory(): ArmoryPayload {
  if (!loadedArmory) {
    throw new Error("Armory data has not been loaded");
  }
  return loadedArmory;
}

export interface ArmoryIndex {
  weaponsById: Map<number, ArmoryWeapon>;
  mountedWeaponsById: Map<number, ArmoryWeapon>;
  ammoById: Map<number, ArmoryAmmo>;
  modifiersById: Map<number, ArmoryModifier>;
  vehiclesById: Map<number, ArmoryVehicle>;
  upgradesById: Map<number, ArmoryVehicleUpgrade>;
  badgeValues: BadgeValues;
}

export function buildArmoryIndex(payload: ArmoryPayload): ArmoryIndex {
  return {
    weaponsById: new Map(payload.weapons.weapons.map((weapon) => [weapon.id, weapon])),
    mountedWeaponsById: new Map(
      payload.vehicles.mountedWeapons.map((weapon) => [weapon.id, weapon]),
    ),
    ammoById: new Map(payload.weapons.ammo.map((ammo) => [ammo.id, ammo])),
    modifiersById: new Map(
      payload.weapons.modifiers.map((modifier) => [modifier.id, modifier]),
    ),
    vehiclesById: new Map(payload.vehicles.vehicles.map((vehicle) => [vehicle.id, vehicle])),
    upgradesById: new Map(payload.vehicles.upgrades.map((upgrade) => [upgrade.id, upgrade])),
    badgeValues: badgeValuesFromPayload(payload.badges),
  };
}

export const MODIFIER_SLOTS = [
  { slot: 2, key: "barrel", label: "Barrel" },
  { slot: 3, key: "internal", label: "Internal" },
  { slot: 4, key: "sight", label: "Sight" },
  { slot: 5, key: "trigger", label: "Trigger" },
] as const;

export type ModifierSlotKey = (typeof MODIFIER_SLOTS)[number]["key"];

export type ModifierSelection = Partial<Record<ModifierSlotKey, number | null>>;

export function modifiersForSlot(
  weapon: ArmoryWeapon,
  index: ArmoryIndex,
  slot: number,
): ArmoryModifier[] {
  return weapon.modifierIds
    .map((id) => index.modifiersById.get(id))
    .filter((modifier): modifier is ArmoryModifier => Boolean(modifier))
    .filter((modifier) => modifier.categorySlot === slot)
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
}

function selectedModifiers(
  index: ArmoryIndex,
  selection: ModifierSelection,
): ArmoryModifier[] {
  const chosen: ArmoryModifier[] = [];
  for (const slot of MODIFIER_SLOTS) {
    const id = selection[slot.key];
    if (!id) continue;
    const modifier = index.modifiersById.get(id);
    if (modifier) chosen.push(modifier);
  }
  return chosen;
}

function productBy(
  modifiers: ArmoryModifier[],
  select: (modifier: ArmoryModifier) => number,
): number {
  return modifiers.reduce((product, modifier) => {
    const value = select(modifier);
    return Number.isFinite(value) && value > 0 ? product * value : product;
  }, 1);
}

export interface WeaponMetrics {
  rpm: number;
  velocity: number;
  coneFire: number;
  coneFireNominal: number;
  recoilUp: number;
  recoilRight: number;
  recoilRightSigned: number;
  recoilVariance: number;
  rangeNear: number;
  rangeFar: number;
  rangeMax: number;
  magSize: number;
  reloadTime: number;
  equipTime: number;
  baseRawDamage: number;
  baseRawDamageFar: number;
  damageFactor: number;
  rawDamage: number;
  damage: number;
  rawDamageFar: number;
  damageFar: number;
  damagePerMagazine: number;
  damagePerMagazineFar: number;
  dps: number;
  dpsFar: number;
  hitsToKill: number;
  hitsToKillFar: number;
  ttkMs: number;
  ttkFarMs: number;
  armorDamageMin: number;
  armorDamageMax: number;
  armorDamageMinFar: number;
  armorDamageMaxFar: number;
  armorDps: number;
  penNearMin: number;
  penNearMax: number;
  penFarMin: number;
  penFarMax: number;
  penNearRange: number;
  penFarRange: number;
  penAngle: number;
  ricochetAngle: number;
  explosionDamage: number;
  explosionRadius: number;
  explosionKillRadius: number;
  weaponShotCredits: number;
  weaponShotGold: number;
  ammoShotCredits: number;
  ammoShotGold: number;
  modShotCredits: number;
  modShotGold: number;
  costPerShotCredits: number;
  costPerShotGold: number;
  costPerMagazineCredits: number;
  costPerMagazineGold: number;
  totalBuyCredits: number;
  totalBuyGold: number;
  fieldMaintenanceSeconds: number;
  fireModes: string;
  swayStand: number;
  swayCrouch: number;
  swayProne: number;
  swaySpeed: number;
  swayFatigue: number;
  coneBloom: number;
  turnPenalty: number;
  coneRecovery: number;
  penetrationMinMod: number;
  penetrationMaxMod: number;
  ammoConeModifier: number;
  ammoRecoilModifier: number;
}

function floorDamage(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.max(0, Math.floor(value + 1e-6));
}

function wearCost(repairPrice: number, wearPerShot: number, maxCondition: number): number {
  if (!Number.isFinite(repairPrice) || repairPrice <= 0) return 0;
  if (!Number.isFinite(wearPerShot) || wearPerShot <= 0) return 0;
  return (repairPrice * wearPerShot) / Math.max(maxCondition || 1, 1);
}

export function computeWeaponMetrics(
  weapon: ArmoryWeapon,
  ammo: ArmoryAmmo | null,
  selection: ModifierSelection,
  index: ArmoryIndex,
  badges: BadgeSettings = DEFAULT_BADGE_SETTINGS,
): WeaponMetrics {
  const stats = weapon.stats;
  const modifiers = selectedModifiers(index, selection);
  const damageScale = productBy(modifiers, (modifier) => modifier.damage);
  const damageFarScale = productBy(modifiers, (modifier) => modifier.damageFar);
  const rangeNearScale = productBy(modifiers, (modifier) => modifier.rangeNear);
  const rangeFarScale = productBy(modifiers, (modifier) => modifier.rangeFar);
  const recoilUpScale = productBy(modifiers, (modifier) => modifier.cameraRecoilUp);
  const recoilRightScale = productBy(modifiers, (modifier) => modifier.cameraRecoilRight);
  const recoilVarianceScale = productBy(modifiers, (modifier) => modifier.cameraRecoilVariance);
  const recoilTimeScale = productBy(modifiers, (modifier) => modifier.recoilTime);
  const chamberTimeScale = productBy(modifiers, (modifier) => modifier.chamberTime);
  const coneAimScale = productBy(modifiers, (modifier) => modifier.coneAimModifier);

  const recoilTime = stats.recoilTime * recoilTimeScale;
  const chamberTime = stats.chamberTime * chamberTimeScale;
  const fastReloadMultiplier = badgeTierValue(index.badgeValues.fastReload, badges.fastReload);
  const gunnerMultiplier = badgeTierValue(index.badgeValues.gunner, badges.gunner);
  const reloadTime = stats.reloadTime * fastReloadMultiplier * gunnerMultiplier;
  const rpm =
    stats.clipSize <= 0
      ? 0
      : stats.clipSize <= 1
        ? 60 / Math.max(reloadTime, 0.001)
        : 60 / Math.max(recoilTime + chamberTime, 0.001);

  const hitMultiplier = hitLocationMultiplier(badges.hitLocation);
  const heavySetMultiplier = badgeTierValue(index.badgeValues.heavySet, badges.heavySet);
  const damageFactor =
    hitMultiplier * (badges.hitLocation === "head" ? 1 : heavySetMultiplier);
  const vehicleDamageMultiplier = badgeTierValue(
    index.badgeValues.vehicleDamage,
    badges.vehicleDamage,
  );
  const grenadierMultiplier = badgeTierValue(index.badgeValues.grenadier, badges.grenadier);

  const baseRawDamage = ammo ? ammo.damage * stats.ammoDamageMod * damageScale : 0;
  const baseRawDamageFar = ammo
    ? ammo.damageFar * stats.ammoDamageFarMod * damageFarScale
    : 0;
  const rawDamage = baseRawDamage * damageFactor;
  const rawDamageFar = baseRawDamageFar * damageFactor;
  const damage = floorDamage(floorDamage(baseRawDamage) * damageFactor);
  const damageFar = floorDamage(floorDamage(baseRawDamageFar) * damageFactor);
  const hitsToKill = damage > 0 ? Math.ceil(100 / damage) : 0;
  const hitsToKillFar = damageFar > 0 ? Math.ceil(100 / damageFar) : 0;
  const magazineSize = Math.max(0, stats.clipSize);
  const damagePerMagazine = damage * magazineSize;
  const damagePerMagazineFar = damageFar * magazineSize;
  const secondsPerShot = rpm > 0 ? 60 / rpm : 0;
  const ttkMs = hitsToKill > 1 && rpm > 0 ? (hitsToKill - 1) * secondsPerShot * 1000 : 0;
  const ttkFarMs =
    hitsToKillFar > 1 && rpm > 0 ? (hitsToKillFar - 1) * secondsPerShot * 1000 : 0;
  const dps = rpm > 0 ? damage * (rpm / 60) : 0;
  const dpsFar = rpm > 0 ? damageFar * (rpm / 60) : 0;

  const rangeNear = ammo ? ammo.rangeNear * stats.ammoRangeNearMod * rangeNearScale : 0;
  const rangeFar = ammo ? ammo.rangeFar * stats.ammoRangeFarMod * rangeFarScale : 0;
  const rangeMax = ammo ? ammo.rangeMax * stats.ammoRangeMaxMod : 0;
  const velocity = ammo ? ammo.speed * stats.ammoSpeedMod : 0;

  const ammoRecoilMultiplier = ammo?.recoilModifier ?? 1;
  const recoilUp =
    Math.abs(stats.cameraRecoilUp) * recoilUpScale * ammoRecoilMultiplier;
  const recoilRightSigned =
    stats.cameraRecoilRight * recoilRightScale * ammoRecoilMultiplier;
  const recoilRight = Math.abs(recoilRightSigned);
  const recoilVariance =
    Math.abs(stats.cameraRecoilVariance) * recoilVarianceScale * ammoRecoilMultiplier;
  const coneFireNominal =
    stats.baseConeFire * coneAimScale * (ammo?.coneModifier ?? 1);
  const coneFire = badges.coneOfFireEnabled ? coneFireNominal : 0;

  const armorMinRaw =
    (ammo?.armorMinDamage || ammo?.armorExplosionMinDamage || 0) *
    stats.ammoArmorMinDamageMod *
    vehicleDamageMultiplier;
  const armorMaxRaw =
    (ammo?.armorMaxDamage || ammo?.armorExplosionMaxDamage || 0) *
    stats.ammoArmorMaxDamageMod *
    vehicleDamageMultiplier;
  const farArmorPercent = ammo?.armorDamageFarPercent ?? 0;
  const armorDamageMin = floorDamage(armorMinRaw);
  const armorDamageMax = floorDamage(armorMaxRaw);
  const armorDamageMinFar = floorDamage(armorMinRaw * farArmorPercent);
  const armorDamageMaxFar = floorDamage(armorMaxRaw * farArmorPercent);
  const armorAverage = (armorDamageMin + armorDamageMax) / 2;
  const cycleTime =
    (stats.clipSize > 0 ? Math.max(stats.clipSize - 1, 0) * secondsPerShot : 0) +
    reloadTime;
  const armorDps =
    cycleTime > 0
      ? (Math.max(stats.clipSize, 1) * armorAverage) / cycleTime
      : rpm > 0
        ? armorAverage * (rpm / 60)
        : 0;

  const penMinRaw =
    ammo?.armorMinPenetration || ammo?.armorExplosionMinPenetration || 0;
  const penMaxRaw =
    ammo?.armorMaxPenetration || ammo?.armorExplosionMaxPenetration || 0;
  const penNearMin = penMinRaw * stats.ammoArmorMinPenetrationMod * 1000;
  const penNearMax = penMaxRaw * stats.ammoArmorMaxPenetrationMod * 1000;
  const penFarPercent = ammo?.armorPenetrationFarPercent ?? 0;
  const penFarMin = penNearMin * penFarPercent;
  const penFarMax = penNearMax * penFarPercent;

  const explosionDamage = floorDamage(
    (ammo?.explosionDamage ?? 0) * grenadierMultiplier * heavySetMultiplier,
  );
  const explosionRadius = ammo?.explosionRadius ?? 0;
  const explosionKillRadius =
    explosionDamage > 100 && explosionRadius > 0
      ? explosionRadius * (1 - 100 / explosionDamage)
      : 0;

  const weaponShotCredits = wearCost(
    weapon.repairPrice?.credits ?? 0,
    stats.wearPerShot,
    stats.maxCondition,
  );
  const weaponShotGold = wearCost(
    weapon.repairPrice?.gold ?? 0,
    stats.wearPerShot,
    stats.maxCondition,
  );
  let ammoShotCredits = 0;
  let ammoShotGold = 0;
  if (ammo) {
    const ammoRepairCredits = ammo.repairPrice?.credits || ammo.buyPrice?.credits || 0;
    const ammoRepairGold = ammo.repairPrice?.gold || ammo.buyPrice?.gold || 0;
    ammoShotCredits = wearCost(ammoRepairCredits, ammo.wearPerShot, ammo.maxCondition);
    ammoShotGold = wearCost(ammoRepairGold, ammo.wearPerShot, ammo.maxCondition);
  }
  let modShotCredits = 0;
  let modShotGold = 0;
  for (const modifier of modifiers) {
    modShotCredits += wearCost(
      modifier.repairPrice?.credits || modifier.buyPrice?.credits || 0,
      modifier.wearPerShot,
      modifier.maxCondition,
    );
    modShotGold += wearCost(
      modifier.repairPrice?.gold || modifier.buyPrice?.gold || 0,
      modifier.wearPerShot,
      modifier.maxCondition,
    );
  }
  const costPerShotCredits = weaponShotCredits + ammoShotCredits + modShotCredits;
  const costPerShotGold = weaponShotGold + ammoShotGold + modShotGold;
  const costPerMagazineCredits = costPerShotCredits * magazineSize;
  const costPerMagazineGold = costPerShotGold * magazineSize;

  const extraAmmoBuyCredits =
    ammo && ammo.id !== weapon.defaultAmmoId ? ammo.buyPrice?.credits ?? 0 : 0;
  const extraAmmoBuyGold =
    ammo && ammo.id !== weapon.defaultAmmoId ? ammo.buyPrice?.gold ?? 0 : 0;
  const modBuyCredits = modifiers.reduce(
    (sum, modifier) => sum + (modifier.buyPrice?.credits ?? 0),
    0,
  );
  const modBuyGold = modifiers.reduce(
    (sum, modifier) => sum + (modifier.buyPrice?.gold ?? 0),
    0,
  );
  const totalBuyCredits =
    (weapon.buyPrice?.credits ?? 0) + extraAmmoBuyCredits + modBuyCredits;
  const totalBuyGold =
    (weapon.buyPrice?.gold ?? 0) + extraAmmoBuyGold + modBuyGold;
  const fieldMaintenanceSeconds =
    (stats.deployPoolCost +
      (ammo?.deployPoolCost ?? 0) +
      modifiers.reduce((sum, modifier) => sum + modifier.deployPoolCost, 0)) /
    4;

  const fireModes: string[] = [];
  if (stats.fireModeAuto) fireModes.push("Auto");
  if (stats.fireModeSingle) fireModes.push("Single");

  return {
    rpm,
    velocity,
    coneFire,
    coneFireNominal,
    recoilUp,
    recoilRight,
    recoilRightSigned,
    recoilVariance,
    rangeNear,
    rangeFar,
    rangeMax,
    magSize: stats.clipSize,
    reloadTime,
    equipTime: stats.equipTime,
    baseRawDamage,
    baseRawDamageFar,
    damageFactor,
    rawDamage,
    damage,
    rawDamageFar,
    damageFar,
    damagePerMagazine,
    damagePerMagazineFar,
    dps,
    dpsFar,
    hitsToKill,
    hitsToKillFar,
    ttkMs,
    ttkFarMs,
    armorDamageMin,
    armorDamageMax,
    armorDamageMinFar,
    armorDamageMaxFar,
    armorDps,
    penNearMin,
    penNearMax,
    penFarMin,
    penFarMax,
    penNearRange: ammo?.armorPenetrationNearRange ?? 0,
    penFarRange: ammo?.armorPenetrationFarRange ?? 0,
    penAngle: ammo?.armorPenetrationAngle ?? 0,
    ricochetAngle: ammo?.ricochetAngle ?? 0,
    explosionDamage,
    explosionRadius,
    explosionKillRadius,
    weaponShotCredits,
    weaponShotGold,
    ammoShotCredits,
    ammoShotGold,
    modShotCredits,
    modShotGold,
    costPerShotCredits,
    costPerShotGold,
    costPerMagazineCredits,
    costPerMagazineGold,
    totalBuyCredits,
    totalBuyGold,
    fieldMaintenanceSeconds,
    fireModes: fireModes.length > 0 ? fireModes.join(" / ") : "-",
    swayStand: stats.swayStandMode,
    swayCrouch: stats.swayCrouchMode,
    swayProne: stats.swayProneMode,
    swaySpeed: stats.swaySpeed,
    swayFatigue: stats.swayFatigue,
    coneBloom: stats.aimPenaltyPerBullet,
    turnPenalty: stats.aimPenaltyTurn,
    coneRecovery: stats.aimPenaltyContractionPerSec,
    penetrationMinMod: stats.ammoArmorMinPenetrationMod,
    penetrationMaxMod: stats.ammoArmorMaxPenetrationMod,
    ammoConeModifier: ammo?.coneModifier ?? 1,
    ammoRecoilModifier: ammoRecoilMultiplier,
  };
}

export interface FalloffPoint {
  distance: number;
  rawDamage: number;
  damage: number;
  hitsToKill: number;
  ttkMs: number;
  dps: number;
}

export function weaponFalloffCurve(
  metrics: WeaponMetrics,
  sampleCount = 28,
): FalloffPoint[] {
  const maxDistance = Math.max(metrics.rangeMax, metrics.rangeFar, metrics.rangeNear, 1);
  const points: FalloffPoint[] = [];
  const near = Math.max(0, metrics.rangeNear);
  const far = Math.max(near, metrics.rangeFar);
  for (let i = 0; i <= sampleCount; i += 1) {
    const distance = (maxDistance * i) / sampleCount;
    let baseRawDamage: number;
    if (distance <= near) {
      baseRawDamage = metrics.baseRawDamage;
    } else if (far > near && distance < far) {
      const ratio = (distance - near) / (far - near);
      baseRawDamage =
        metrics.baseRawDamage +
        (metrics.baseRawDamageFar - metrics.baseRawDamage) * ratio;
    } else {
      baseRawDamage = metrics.baseRawDamageFar;
    }
    const rawDamage = baseRawDamage * metrics.damageFactor;
    const damage = floorDamage(floorDamage(baseRawDamage) * metrics.damageFactor);
    const hitsToKill = damage > 0 ? Math.ceil(100 / damage) : 0;
    const ttkMs =
      hitsToKill > 1 && metrics.rpm > 0 ? (hitsToKill - 1) * (60000 / metrics.rpm) : 0;
    points.push({
      distance: Math.round(distance * 10) / 10,
      rawDamage: Math.round(rawDamage * 100) / 100,
      damage,
      hitsToKill,
      ttkMs: Math.round(ttkMs),
      dps: Math.round(damage * (metrics.rpm / 60) * 10) / 10,
    });
  }
  return points;
}

export function coneSpreadRadius(coneDegrees: number, distance: number): number {
  if (!Number.isFinite(coneDegrees) || coneDegrees <= 0 || distance <= 0) return 0;
  const halfAngleRad = ((coneDegrees / 2) * Math.PI) / 180;
  return distance * Math.tan(halfAngleRad);
}

export const HNG_GRAVITY = 13;

export interface BulletDropPoint {
  distance: number;
  timeOfFlight: number;
  dropMeters: number;
  aimMils: number;
}

export function bulletDropAt(velocity: number, distance: number): BulletDropPoint {
  if (!Number.isFinite(velocity) || velocity <= 0 || distance <= 0) {
    return { distance: Math.max(0, distance), timeOfFlight: 0, dropMeters: 0, aimMils: 0 };
  }
  const timeOfFlight = distance / velocity;
  const dropMeters = 0.5 * HNG_GRAVITY * timeOfFlight * timeOfFlight;
  const aimMils = (dropMeters / distance) * 1000;
  return { distance, timeOfFlight, dropMeters, aimMils };
}

export function bulletDropCurve(
  velocity: number,
  maxDistance: number,
  sampleCount = 40,
): BulletDropPoint[] {
  if (!Number.isFinite(velocity) || velocity <= 0 || maxDistance <= 0) return [];
  const points: BulletDropPoint[] = [];
  for (let i = 0; i <= sampleCount; i += 1) {
    const distance = (maxDistance * i) / sampleCount;
    points.push(bulletDropAt(velocity, distance));
  }
  return points;
}

export function formatDropDistance(dropMeters: number): string {
  if (!Number.isFinite(dropMeters) || dropMeters <= 0) return "0 cm";
  if (dropMeters < 1) return `${(dropMeters * 100).toFixed(1)} cm`;
  return `${dropMeters.toFixed(2)} m`;
}

export function formatMaintenanceDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function formatArmoryNumber(
  value: number | null | undefined,
  digits = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(digits).replace(/\.?0+$/, "");
}

export function formatArmoryStat(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  if (Math.abs(value) >= 1000) return Math.round(value).toLocaleString("en-US");
  return formatArmoryNumber(value, digits);
}

export function formatArmoryPrice(
  price: ArmoryPrice | null | undefined,
  currency: "credits" | "gold" | "warfunds" = "credits",
): string {
  if (!price) return "-";
  const value = price[currency];
  if (!value) return "-";
  return currency === "gold"
    ? `${formatArmoryNumber(value, 2)} G`
    : `${formatArmoryStat(value, 2)} ${currency === "credits" ? "Cr" : "WF"}`;
}

export function fireIntervalMs(metrics: WeaponMetrics): number {
  return metrics.rpm > 0 ? 60000 / metrics.rpm : 0;
}
