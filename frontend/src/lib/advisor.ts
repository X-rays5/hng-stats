import armyCompositionData from "@/data/armyComposition.json";
import type {
  Snapshot,
  WarMapActionGame,
  WarMapBattleLine,
  WarMapFactionResources,
} from "@/lib/api";
import { armyResourceMeta } from "@/lib/stats";
import {
  BATTLEFIELDS_BY_ID,
  CONNECTIONS_BY_ID,
  MAP_DATA,
  PLAYBACK_BATTLEFIELDS,
  buildSkirmishRows,
  resolveBattleLine,
  type StaticBattlefield,
} from "@/lib/warMap";
import { formatCommandNodeTemplateName } from "@/lib/warResources";

export type AdvisorRole = "infantry" | "recon" | "armor" | "air";
export type AdvisorFocus = "balanced" | "warfounds" | "material";
export type AdvisorEngagementMode = "all" | "battle" | "skirmish";
export type AdvisorPoolClass = "infantry" | "recon" | "armor" | "pilot" | "paratrooper";

export const POOL_CLASS_ORDER: AdvisorPoolClass[] = [
  "infantry",
  "recon",
  "armor",
  "pilot",
  "paratrooper",
];

export const POOL_CLASS_LABELS: Record<AdvisorPoolClass, string> = {
  infantry: "Infantry",
  recon: "Recon",
  armor: "Armor",
  pilot: "Pilot",
  paratrooper: "Paratrooper",
};

/**
 * Local CommandNodeMoraleTemplate values (2023 client): max 100, 20 morale
 * spent entering battle, 10 earned on a win, 0.15 morale/min regen, and
 * Hors de Combat below 25. Net result: -10 morale on a win, -20 on a loss.
 */
export const MORALE_ENTRY_COST = 20;
export const MORALE_WIN_RECOVERY = 10;
export const MORALE_NET_LOSS_ON_WIN = MORALE_ENTRY_COST - MORALE_WIN_RECOVERY;
export const MORALE_NET_LOSS_ON_LOSS = MORALE_ENTRY_COST;
export const MORALE_MAX = 100;
export const MORALE_REGEN_PER_MINUTE = 0.15;
export const MORALE_HORS_DE_COMBAT = 25;
export const SKIRMISH_ACTIVITY_SCORE = 25;
export const SKIRMISH_OVERALL_PENALTY = 0.85;
export const RUNNING_ACTIVITY_SCORE = 15;
export const RUNNING_OVERALL_PENALTY = 0.35;
export const STARTING_ACTIVITY_SCORE = 20;
export const STARTING_EMERGENCY_ACTIVITY_SCORE = 40;
export const STARTING_OVERALL_PENALTY = 0.78;
export const STARTING_EMERGENCY_PENALTY = 0.95;
export const MORALE_SCORE_PENALTY_SCALE = 0.1;

/** Win-probability heuristic constants (POC). */
export const DEFENDER_WIN_BONUS = 0.2;
export const EQUIPMENT_FAVOR_WIN_WEIGHT = 0.22;
export const EQUIPMENT_MATERIAL_WEIGHT = 0.55;
export const EQUIPMENT_TARGET_FIT_WEIGHT = 0.35;
export const TARGET_FIT_NEUTRAL_WEIGHT = 0.85;
export const TARGET_FIT_SCALE = 0.45;
export const MIN_WIN_PROBABILITY = 0.05;
export const MAX_WIN_PROBABILITY = 0.95;

/**
 * A battle never destroys all remaining enemy resources. POC attrition
 * assumptions: skirmishes 4%, starting battles 6%, running battles
 * 6% + 8% * min(1, players / 36) capped at 20%.
 */
export const SKIRMISH_ENEMY_DESTROYED_SHARE = 0.04;
export const STARTING_ENEMY_DESTROYED_SHARE = 0.06;
export const RUNNING_DESTROYED_BASE_SHARE = 0.06;
export const RUNNING_DESTROYED_PLAYER_SHARE = 0.08;
export const MAX_ENEMY_DESTROYED_SHARE = 0.2;

/**
 * Absolute caps (base WF, before Veteran) on the expected bounty pool a single
 * battle can generate for one class. Grounded in the community attrition
 * heuristic of roughly 100-150 infantry casualties per 10 minutes (~4-6k WF),
 * so a huge enemy stockpile cannot inflate expected payouts without bound.
 */
export const SKIRMISH_MAX_BOUNTY_POOL = 3_000;
export const STARTING_MAX_BOUNTY_POOL = 7_000;
export const RUNNING_BASE_BOUNTY_POOL = 4_000;
export const RUNNING_PLAYER_BOUNTY_POOL = 10_000;

/**
 * Expected friendly spawn demand in Warfund value, estimated from battle
 * tempo. This is converted into an AT consumption fraction using the actual
 * friendly resource pool already present in the battle:
 *   depletion_bucket = min(1, demand * spawnShare_bucket / (existingPool_bucket + ownAT_bucket))
 * Your AT's consumption % is the WF-weighted average of bucket depletion for
 * the resources in its own composition. More friendly resources already in a
 * bucket => lower consumption; a nearly empty pool => high consumption.
 *
 * Spawn mix assumption: 70% infantry/recon, 22% armor, 8% air.
 */
export const SKIRMISH_SPAWN_DEMAND_WF = 5_000;
export const STARTING_SPAWN_DEMAND_WF = 12_000;
export const RUNNING_BASE_SPAWN_DEMAND_WF = 8_000;
export const RUNNING_PLAYER_SPAWN_DEMAND_WF = 14_000;

/**
 * Average KD is 1, so expected kill-bounty income is tied to the AT's own
 * expected resupply loss: base bounty parity = expectedResupplyCost * kdFactor
 * where kdFactor = 1 + 0.35 * equipmentFavor (clamped 0.5-1.25). Matchup
 * advantage can push kill value slightly above own loss value; bad matchups
 * pull it below. Actual expected bounty also cannot exceed the AT's share of
 * the capped enemy class bounty pool.
 */
export const KD_BOUNTY_FAVOR_WEIGHT = 0.35;
export const MIN_MATCHUP_FACTOR = 0.5;
export const MAX_MATCHUP_FACTOR = 1.25;

/**
 * Expected kill/death ratio by character class. Infantry is the average-KD=1
 * baseline; tanks, recon, and pilots are expected to trade above 1; airborne
 * troops trade below 1 before their additional wipe risk factor.
 */
export const CLASS_EXPECTED_KD: Record<AdvisorPoolClass, number> = {
  infantry: 1,
  armor: 1.5,
  recon: 1.15,
  pilot: 1.6,
  paratrooper: 0.7,
};

/**
 * Expected bonus eligibility: an AT that barely draws resources is less likely
 * to earn a full participation/victory bonus. Scales linearly from 0 at 0%
 * consumption to 1 at FULL_BONUS_USE_PCT (50%) and above.
 */
export const FULL_BONUS_USE_PCT = 100;

/**
 * Reference calibration: a fully-used Infantry AT at neutral conditions
 * without Veteran returns ~105% of its full resupply cost (net +5%); since the
 * advisor selects favorable battles, actual filtered plans land around the
 * observed 10-30% profit per cycle. Veteran x1.75 rewards raises that to ~184%
 * gross at neutral (~210% on selected plans). Class KD modestly adjusts the
 * target for armor/recon/pilots; airborne risk lowers paratroopers below
 * break-even.
 */
export const INFANTRY_FULL_USE_BASE_RETURN = 1.05;
export const CLASS_KD_BASE_WEIGHT = 0.85;
export const CLASS_KD_WEIGHT = 0.15;
export const REFERENCE_WIN_PROBABILITY = 0.5;

/**
 * Airborne ATs (Paratroopers, Pathfinders) have no participation bonus, high
 * resupply cost, and notoriously struggle to cover it. POC applies an
 * additional wipe/drop attrition factor to their reference return.
 */
export const AIRBORNE_RISK_FACTOR = 0.4;

const SPAWN_BUCKET_SHARES: Record<ResourceBucket, number> = {
  infantry: 0.7,
  armor: 0.22,
  air: 0.08,
  other: 0,
};

/**
 * Most players play infantry; recon, pilots, and paratroopers are spawned at
 * much lower rates. This scales the expected spawn demand (and therefore how
 * fast an AT of that class is consumed) by selected pool class.
 */
const CLASS_SPAWN_DEMAND_MULTIPLIER: Record<AdvisorPoolClass, number> = {
  infantry: 1,
  armor: 0.8,
  recon: 0.2,
  pilot: 0.3,
  paratrooper: 0.15,
};

/**
 * Recommendation cap on how many own ATs of a specialist class the planner
 * will stack into one battle. Infantry is the majority class and is uncapped
 * for this purpose. If no friendly infantry AT is present in the battle
 * (infantry unavailable for it), specialist caps are relaxed.
 */
export const MAX_ATS_PER_BATTLE_BY_POOL_CLASS: Record<AdvisorPoolClass, number> = {
  infantry: 999,
  armor: 4,
  recon: 2,
  pilot: 3,
  paratrooper: 2,
};
export const SPECIALIST_CAP_WITHOUT_INFANTRY = 6;

function estimatedSpawnDemandWf(
  kind: "battle" | "skirmish",
  actionGame?: WarMapActionGame,
): number {
  if (kind === "skirmish") return SKIRMISH_SPAWN_DEMAND_WF;
  if (actionGame) {
    return (
      RUNNING_BASE_SPAWN_DEMAND_WF +
      RUNNING_PLAYER_SPAWN_DEMAND_WF * Math.min(1, actionGame.players / 36)
    );
  }
  return STARTING_SPAWN_DEMAND_WF;
}

function enemyDestroyedShare(kind: "battle" | "skirmish", actionGame?: WarMapActionGame): number {
  if (kind === "skirmish") return SKIRMISH_ENEMY_DESTROYED_SHARE;
  if (actionGame) {
    return Math.min(
      MAX_ENEMY_DESTROYED_SHARE,
      RUNNING_DESTROYED_BASE_SHARE +
        RUNNING_DESTROYED_PLAYER_SHARE * Math.min(1, actionGame.players / 36),
    );
  }
  return STARTING_ENEMY_DESTROYED_SHARE;
}

function maxExpectedBountyPool(
  kind: "battle" | "skirmish",
  actionGame?: WarMapActionGame,
): number {
  if (kind === "skirmish") return SKIRMISH_MAX_BOUNTY_POOL;
  if (actionGame) {
    return (
      RUNNING_BASE_BOUNTY_POOL +
      RUNNING_PLAYER_BOUNTY_POOL * Math.min(1, actionGame.players / 36)
    );
  }
  return STARTING_MAX_BOUNTY_POOL;
}

export interface AdvisorFilters {
  /** 0 = any opponent; otherwise only engagements that include this enemy faction. */
  opponentFactionId?: number;
  mode?: AdvisorEngagementMode;
  /** Veteran membership multiplies all Warfund rewards by 1.75. */
  veteran?: boolean;
}

export const VETERAN_WARFUND_MULTIPLIER = 1.75;

export const ADVISOR_ROLES: Array<{
  value: AdvisorRole;
  label: string;
  summary: string;
}> = [
  {
    value: "infantry",
    label: "Infantry",
    summary:
      "Gets a participation bonus even on a loss, but kill rewards are split across every friendly infantry AT in the battle.",
  },
  {
    value: "recon",
    label: "Recon",
    summary:
      "Earns kill shares and a victory bonus only. No participation bonus, so material edge and target fit matter more.",
  },
  {
    value: "armor",
    label: "Armor",
    summary:
      "Earns kill shares and a victory bonus only. Tier matchups decide whether a tank can actually trade well.",
  },
  {
    value: "air",
    label: "Air",
    summary:
      "Earns kill shares and a victory bonus only. Pilot aircraft and paratrooper/pathfinder ATs use separate Warfund pools and cannot join supply-line skirmishes.",
  },
];

export const ADVISOR_FOCUSES: Array<{ value: AdvisorFocus; label: string; summary: string }> = [
  {
    value: "balanced",
    label: "Balanced",
    summary: "Blends Warfund share, material edge, and battle activity.",
  },
  {
    value: "warfounds",
    label: "Warfund farm",
    summary: "Prioritises same-class Warfund share and enemy resource exposure.",
  },
  {
    value: "material",
    label: "Material edge",
    summary: "Prioritises battles where your faction already has the resource advantage.",
  },
];

export interface AdvisorWeights {
  warfund: number;
  material: number;
  activity: number;
}

export function advisorScoreWeights(role: AdvisorRole, focus: AdvisorFocus): AdvisorWeights {
  if (focus === "warfounds") return { warfund: 0.75, material: 0.15, activity: 0.1 };
  if (focus === "material") return { warfund: 0.2, material: 0.65, activity: 0.15 };
  if (role === "infantry") return { warfund: 0.6, material: 0.25, activity: 0.15 };
  return { warfund: 0.45, material: 0.35, activity: 0.2 };
}

/**
 * Warfund value of one unit of each army resource category (what it costs to
 * spawn/resupply and what a kill/destroy pays out). Values are from the public
 * H&G wiki / community assault-team tables for the categories exposed by the
 * game API. Category 13 ("General") is not deployable and has no value.
 */
export const RESOURCE_WARFUND_VALUE: Record<string, number> = {
  "1": 40, // Infantry
  "5": 45, // Tank crew
  "2": 55, // Fighter pilot
  "4": 110, // Paratrooper
  "6": 76, // Recon
  "15": 30, // Terrain vehicle
  "11": 20, // Motorcycle
  "9": 40, // APC
  "12": 165, // Light armor
  "7": 250, // Medium armor
  "8": 275, // Tank destroyer
  "17": 350, // Heavy armor
  "20": 650, // Fighter plane
  "10": 250, // Transport plane
  "16": 40, // Armored car
  "21": 290, // Recon plane
  "3": 950, // Heavy fighter plane
  "18": 310, // Heavy tank destroyer
};

export type ResourceBucket = "infantry" | "armor" | "air" | "other";

export const BUCKET_LABELS: Record<ResourceBucket, string> = {
  infantry: "Infantry & Recon",
  armor: "Armor",
  air: "Air",
  other: "Other",
};

export interface AdvisorUnitType {
  id: string;
  role: AdvisorRole;
  label: string;
  shortLabel: string;
  summary: string;
}

export const ADVISOR_UNIT_TYPES: AdvisorUnitType[] = [
  {
    id: "guard",
    role: "infantry",
    label: "Guard",
    shortLabel: "Guard",
    summary:
      "Entry-level infantry. Good against soft targets, recon vehicles, and light armor; weak vs heavy armor and aircraft.",
  },
  {
    id: "infantry",
    role: "infantry",
    label: "Infantry",
    shortLabel: "Infantry",
    summary:
      "Standard infantry. Good against soft targets, recon vehicles, and light armor; weak vs heavy armor and aircraft.",
  },
  {
    id: "motorized_guard",
    role: "infantry",
    label: "Motorized Guard",
    shortLabel: "Mot. Guard",
    summary:
      "Guard with transport vehicles. Good against soft targets, recon vehicles, and light armor; weak vs heavy armor and aircraft.",
  },
  {
    id: "motorized_infantry",
    role: "infantry",
    label: "Motorized Infantry",
    shortLabel: "Mot. Infantry",
    summary:
      "Mobile infantry. Good against soft targets and recon vehicles; can pressure light armor, but avoid heavy armor and aircraft.",
  },
  {
    id: "mechanized_infantry",
    role: "infantry",
    label: "Mechanized Infantry",
    shortLabel: "Mech. Infantry",
    summary:
      "Infantry with APCs. Good against soft targets and recon vehicles; weak vs medium/heavy armor and aircraft.",
  },
  {
    id: "recon",
    role: "recon",
    label: "Recon",
    shortLabel: "Recon",
    summary:
      "Foot recon. Decent against soft targets and recon vehicles, but weak against armor and aircraft.",
  },
  {
    id: "motorized_recon",
    role: "recon",
    label: "Motorized Recon",
    shortLabel: "Mot. Recon",
    summary:
      "Mobile recon. Decent against soft targets and recon vehicles; avoid armor and aircraft.",
  },
  {
    id: "mechanized_recon",
    role: "recon",
    label: "Mechanized Recon",
    shortLabel: "Mech. Recon",
    summary:
      "Armored-car recon. Good against soft targets and recon vehicles, limited vs armor, poor vs aircraft.",
  },
  {
    id: "light_armor",
    role: "armor",
    label: "Light Armor",
    shortLabel: "Light",
    summary:
      "Great against soft targets, recon vehicles, and light armor. Poor vs medium/heavy armor and near-useless against aircraft.",
  },
  {
    id: "medium_armor",
    role: "armor",
    label: "Medium Armor",
    shortLabel: "Medium",
    summary:
      "Good against light/medium armor, recon vehicles, and soft targets. Weak vs heavy armor; near-useless against aircraft.",
  },
  {
    id: "heavy_armor",
    role: "armor",
    label: "Heavy Armor",
    shortLabel: "Heavy",
    summary:
      "Good against medium/light armor, recon vehicles, and soft targets. Decent vs heavy armor; near-useless against aircraft.",
  },
  {
    id: "medium_tank_destroyer",
    role: "armor",
    label: "Medium Tank Destroyer",
    shortLabel: "Medium TD",
    summary:
      "Strong vs medium armor, capable vs heavy armor. Good vs recon vehicles, weak vs aircraft and only okay against soft targets.",
  },
  {
    id: "heavy_tank_destroyer",
    role: "armor",
    label: "Heavy Tank Destroyer",
    shortLabel: "Heavy TD",
    summary:
      "Strong vs medium/heavy armor and heavy TDs. Good vs recon vehicles; weak vs soft targets and near-useless against aircraft.",
  },
  {
    id: "fighter_squadron",
    role: "air",
    label: "Fighter Squadron",
    shortLabel: "Fighters",
    summary:
      "Good against enemy aircraft, recon vehicles, and soft targets; decent vs light armor. Weak against heavy armor.",
  },
  {
    id: "heavy_fighter_squadron",
    role: "air",
    label: "Heavy Fighter Squadron",
    shortLabel: "Heavy Fighters",
    summary:
      "Strong against all aircraft; good vs recon vehicles and light armor. Weak against heavy armor.",
  },
  {
    id: "fighter_recon",
    role: "air",
    label: "Fighter Recon",
    shortLabel: "Ftr Recon",
    summary:
      "Armed recon plane with poor damage output. Do not use it to farm armor, aircraft, or other heavy targets.",
  },
  {
    id: "paratroopers",
    role: "air",
    label: "Paratroopers",
    shortLabel: "Paras",
    summary:
      "Airborne ground infantry. Good against soft targets and recon vehicles; weak vs medium/heavy armor and aircraft.",
  },
  {
    id: "pathfinders",
    role: "air",
    label: "Pathfinders",
    shortLabel: "Pathfinders",
    summary:
      "Airborne pathfinders. Good against soft targets and recon vehicles; weak vs armor and aircraft.",
  },
];

const UNIT_TYPES_BY_ROLE: Record<AdvisorRole, AdvisorUnitType[]> = {
  infantry: ADVISOR_UNIT_TYPES.filter((unit) => unit.role === "infantry"),
  recon: ADVISOR_UNIT_TYPES.filter((unit) => unit.role === "recon"),
  armor: ADVISOR_UNIT_TYPES.filter((unit) => unit.role === "armor"),
  air: ADVISOR_UNIT_TYPES.filter((unit) => unit.role === "air"),
};

const DEFAULT_UNIT_TYPE_BY_ROLE: Record<AdvisorRole, string> = {
  infantry: "infantry",
  recon: "recon",
  armor: "medium_armor",
  air: "fighter_squadron",
};

export function unitTypesForRole(role: AdvisorRole): AdvisorUnitType[] {
  return UNIT_TYPES_BY_ROLE[role];
}

export function defaultUnitTypeForRole(role: AdvisorRole): AdvisorUnitType {
  const id = DEFAULT_UNIT_TYPE_BY_ROLE[role];
  return (
    ADVISOR_UNIT_TYPES.find((unit) => unit.role === role && unit.id === id) ??
    UNIT_TYPES_BY_ROLE[role][0]
  );
}

export function resolveUnitType(role: AdvisorRole, unitTypeId: string): AdvisorUnitType {
  return (
    UNIT_TYPES_BY_ROLE[role].find((unit) => unit.id === unitTypeId) ??
    defaultUnitTypeForRole(role)
  );
}

const PILOT_UNIT_TYPE_IDS = new Set([
  "fighter_recon",
  "fighter_squadron",
  "heavy_fighter_squadron",
]);

const PARATROOPER_UNIT_TYPE_IDS = new Set(["paratroopers", "pathfinders"]);

/**
 * Warfund bounty pools follow the killer's character class, not the AT
 * template. In particular, aircraft (Pilot) and airborne troops (Paratrooper)
 * are separate pools even though both sit under the Air role in the UI.
 */
export function poolClassForUnitType(unitTypeId: string): AdvisorPoolClass {
  if (unitTypeId === "recon" || unitTypeId === "motorized_recon" || unitTypeId === "mechanized_recon") {
    return "recon";
  }
  if (
    unitTypeId === "light_armor" ||
    unitTypeId === "medium_armor" ||
    unitTypeId === "heavy_armor" ||
    unitTypeId === "medium_tank_destroyer" ||
    unitTypeId === "heavy_tank_destroyer"
  ) {
    return "armor";
  }
  if (PILOT_UNIT_TYPE_IDS.has(unitTypeId)) return "pilot";
  if (PARATROOPER_UNIT_TYPE_IDS.has(unitTypeId)) return "paratrooper";
  return "infantry";
}

type CounterProfile = Record<string, number>;

/**
 * Tier-level target weights for every selectable assault-team type.
 * Each number multiplies enemy remaining warfund value for that exact resource
 * category. These are POC heuristics: high values mean the unit can efficiently
 * kill that target; low values mean it should not be sent to farm it.
 *
 * Key examples:
 * - Tanks are near-useless against aircraft (fighter 0.08x, heavy fighter 0.04x).
 * - Tanks and planes are strong against recon vehicles / armored cars (1.2-1.4x).
 * - Light armor vs medium armor is poor (0.35x); heavy armor (1.15x) and tank
 *   destroyers (1.25-1.3x) are much better medium-armor answers.
 * - Recon planes (resource 21) are low-impact battlefield presence: they get
 *   much lower weights (0.03x for ground units, 0.45-0.5x for fighters) even
 *   though their 290 WF bounty value is unchanged.
 */
const INFANTRY_PROFILE: CounterProfile = {
  "1": 1.35,
  "4": 1.2,
  "6": 1.25,
  "5": 1.2,
  "2": 0.45,
  "11": 1.25,
  "15": 1.2,
  "9": 1.25,
  "16": 1.2,
  "12": 0.45,
  "7": 0.25,
  "8": 0.3,
  "17": 0.12,
  "18": 0.12,
  "20": 0.03,
  "3": 0.02,
  "21": 0.03,
  "10": 0.04,
};

const RECON_PROFILE: CounterProfile = {
  "1": 1.15,
  "4": 1.0,
  "6": 1.3,
  "5": 1.05,
  "2": 0.3,
  "11": 1.2,
  "15": 1.15,
  "9": 1.1,
  "16": 1.0,
  "12": 0.3,
  "7": 0.15,
  "8": 0.2,
  "17": 0.07,
  "18": 0.07,
  "20": 0.03,
  "3": 0.02,
  "21": 0.02,
  "10": 0.04,
};

const MECH_RECON_PROFILE: CounterProfile = {
  "1": 1.05,
  "4": 0.9,
  "6": 1.15,
  "5": 1.0,
  "2": 0.25,
  "11": 1.15,
  "15": 1.1,
  "9": 1.05,
  "16": 1.3,
  "12": 0.4,
  "7": 0.18,
  "8": 0.22,
  "17": 0.08,
  "18": 0.08,
  "20": 0.03,
  "3": 0.02,
  "21": 0.02,
  "10": 0.04,
};

const LIGHT_ARMOR_PROFILE: CounterProfile = {
  "1": 0.7,
  "4": 0.55,
  "6": 0.75,
  "5": 0.65,
  "2": 0.12,
  "11": 0.9,
  "15": 0.9,
  "9": 0.95,
  "16": 1.3,
  "12": 1.25,
  "7": 0.25,
  "8": 0.3,
  "17": 0.08,
  "18": 0.08,
  "20": 0.04,
  "3": 0.02,
  "21": 0.03,
  "10": 0.05,
};

const MEDIUM_ARMOR_PROFILE: CounterProfile = {
  "1": 0.75,
  "4": 0.6,
  "6": 0.8,
  "5": 0.7,
  "2": 0.12,
  "11": 0.95,
  "15": 0.95,
  "9": 0.95,
  "16": 1.35,
  "12": 1.25,
  "7": 0.95,
  "8": 0.7,
  "17": 0.35,
  "18": 0.3,
  "20": 0.04,
  "3": 0.02,
  "21": 0.03,
  "10": 0.05,
};

const HEAVY_ARMOR_PROFILE: CounterProfile = {
  "1": 0.7,
  "4": 0.55,
  "6": 0.75,
  "5": 0.65,
  "2": 0.12,
  "11": 0.9,
  "15": 0.9,
  "9": 0.9,
  "16": 1.3,
  "12": 1.25,
  "7": 1.15,
  "8": 1.0,
  "17": 0.9,
  "18": 0.8,
  "20": 0.04,
  "3": 0.02,
  "21": 0.03,
  "10": 0.05,
};

const MEDIUM_TD_PROFILE: CounterProfile = {
  "1": 0.4,
  "4": 0.3,
  "6": 0.45,
  "5": 0.4,
  "2": 0.08,
  "11": 0.6,
  "15": 0.55,
  "9": 0.6,
  "16": 1.05,
  "12": 1.0,
  "7": 1.25,
  "8": 0.9,
  "17": 1.05,
  "18": 0.95,
  "20": 0.03,
  "3": 0.02,
  "21": 0.02,
  "10": 0.04,
};

const HEAVY_TD_PROFILE: CounterProfile = {
  "1": 0.35,
  "4": 0.25,
  "6": 0.4,
  "5": 0.35,
  "2": 0.08,
  "11": 0.55,
  "15": 0.5,
  "9": 0.55,
  "16": 0.95,
  "12": 0.9,
  "7": 1.3,
  "8": 1.1,
  "17": 1.35,
  "18": 1.2,
  "20": 0.03,
  "3": 0.02,
  "21": 0.02,
  "10": 0.04,
};

const FIGHTER_PROFILE: CounterProfile = {
  "1": 1.0,
  "4": 0.9,
  "6": 1.05,
  "5": 0.85,
  "2": 0.45,
  "11": 1.05,
  "15": 1.1,
  "9": 1.05,
  "16": 1.35,
  "12": 1.1,
  "7": 0.8,
  "8": 0.7,
  "17": 0.35,
  "18": 0.3,
  "20": 1.25,
  "3": 0.8,
  "21": 0.45,
  "10": 1.3,
};

const HEAVY_FIGHTER_PROFILE: CounterProfile = {
  "1": 0.85,
  "4": 0.8,
  "6": 0.95,
  "5": 0.8,
  "2": 0.45,
  "11": 0.95,
  "15": 1.0,
  "9": 0.95,
  "16": 1.3,
  "12": 1.0,
  "7": 0.65,
  "8": 0.55,
  "17": 0.25,
  "18": 0.22,
  "20": 1.35,
  "3": 1.25,
  "21": 0.5,
  "10": 1.4,
};

const FIGHTER_RECON_PROFILE: CounterProfile = {
  "1": 0.4,
  "4": 0.35,
  "6": 0.45,
  "5": 0.35,
  "2": 0.15,
  "11": 0.45,
  "15": 0.45,
  "9": 0.4,
  "16": 0.55,
  "12": 0.35,
  "7": 0.2,
  "8": 0.2,
  "17": 0.1,
  "18": 0.1,
  "20": 0.2,
  "3": 0.12,
  "21": 0.08,
  "10": 0.3,
};

const AIRBORNE_INFANTRY_PROFILE: CounterProfile = {
  "1": 1.35,
  "4": 1.2,
  "6": 1.25,
  "5": 1.1,
  "2": 0.2,
  "11": 1.2,
  "15": 1.15,
  "9": 1.15,
  "16": 0.9,
  "12": 0.35,
  "7": 0.15,
  "8": 0.2,
  "17": 0.06,
  "18": 0.08,
  "20": 0.02,
  "3": 0.02,
  "21": 0.02,
  "10": 0.02,
};

const PATHFINDER_PROFILE: CounterProfile = {
  ...AIRBORNE_INFANTRY_PROFILE,
  "1": 1.25,
  "4": 1.1,
  "6": 1.3,
  "5": 1.05,
  "16": 0.85,
};

const UNIT_PROFILES: Record<string, CounterProfile> = {
  guard: INFANTRY_PROFILE,
  infantry: INFANTRY_PROFILE,
  motorized_guard: INFANTRY_PROFILE,
  motorized_infantry: INFANTRY_PROFILE,
  mechanized_infantry: INFANTRY_PROFILE,
  recon: RECON_PROFILE,
  motorized_recon: RECON_PROFILE,
  mechanized_recon: MECH_RECON_PROFILE,
  light_armor: LIGHT_ARMOR_PROFILE,
  medium_armor: MEDIUM_ARMOR_PROFILE,
  heavy_armor: HEAVY_ARMOR_PROFILE,
  medium_tank_destroyer: MEDIUM_TD_PROFILE,
  heavy_tank_destroyer: HEAVY_TD_PROFILE,
  fighter_squadron: FIGHTER_PROFILE,
  heavy_fighter_squadron: HEAVY_FIGHTER_PROFILE,
  fighter_recon: FIGHTER_RECON_PROFILE,
  paratroopers: AIRBORNE_INFANTRY_PROFILE,
  pathfinders: PATHFINDER_PROFILE,
};

const PROFILE_ALIASES: Record<string, string> = {
  paratroopers_on_ground: "paratroopers",
  pathfinders_on_ground: "pathfinders",
};

const DEFAULT_COUNTER_WEIGHT = 0.05;

export function unitCounterWeight(unitTypeId: string, resourceId: string): number {
  const profileId = PROFILE_ALIASES[unitTypeId] ?? unitTypeId;
  return UNIT_PROFILES[profileId]?.[resourceId] ?? DEFAULT_COUNTER_WEIGHT;
}

export function unitCounterHighlights(unitTypeId: string): {
  strong: Array<{ label: string; weight: number }>;
  weak: Array<{ label: string; weight: number }>;
} {
  const rows = Object.keys(RESOURCE_WARFUND_VALUE)
    .map((resourceId) => ({
      label: armyResourceMeta(resourceId).label,
      weight: unitCounterWeight(unitTypeId, resourceId),
    }))
    .sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label));
  return {
    strong: rows.slice(0, 5),
    weak: [...rows].reverse().slice(0, 5),
  };
}

interface CompositionTemplate {
  name: string;
  factionTemplateId: number;
  victoryWarfundBonus?: number;
  participationWarfundBonus?: number;
  resources: Array<{ categoryId: string; count: number }>;
}

const COMPOSITION_TEMPLATES = (
  armyCompositionData as { templates: Record<string, CompositionTemplate> }
).templates;

const INFANTRY_TEMPLATES = new Set([
  "guard",
  "motorized_guard",
  "infantry",
  "motorized_infantry",
  "mechanized_infantry",
]);

const RECON_TEMPLATES = new Set(["recon", "motorized_recon", "mechanized_recon"]);

const ARMOR_TEMPLATES = new Set([
  "light_armor",
  "medium_armor",
  "heavy_armor",
  "medium_tank_destroyer",
  "heavy_tank_destroyer",
]);

const PILOT_TEMPLATES = new Set([
  "fighter_squadron",
  "heavy_fighter_squadron",
  "fighter_recon",
]);

const PARATROOPER_TEMPLATES = new Set([
  "paratroopers",
  "paratroopers_on_ground",
  "pathfinders",
  "pathfinders_on_ground",
]);

const SUPPORT_TEMPLATES = new Set(["hq", "commander", "reserve"]);

function poolClassForTemplate(commandNodeTemplateId: number): AdvisorPoolClass | null {
  const template = COMPOSITION_TEMPLATES[String(commandNodeTemplateId)];
  if (!template) return null;
  const name = template.name.trim().toLowerCase();
  if (SUPPORT_TEMPLATES.has(name)) return null;
  if (INFANTRY_TEMPLATES.has(name)) return "infantry";
  if (RECON_TEMPLATES.has(name)) return "recon";
  if (ARMOR_TEMPLATES.has(name)) return "armor";
  if (PILOT_TEMPLATES.has(name)) return "pilot";
  if (PARATROOPER_TEMPLATES.has(name)) return "paratrooper";
  if (template.resources.length === 0) return null;
  if (name.includes("recon")) return "recon";
  if (name.includes("armor") || name.includes("tank")) return "armor";
  if (name.includes("fighter") || name.includes("air")) return "pilot";
  if (name.includes("para") || name.includes("pathfinder")) return "paratrooper";
  if (name.includes("infantry") || name.includes("guard")) return "infantry";
  return null;
}

const TEMPLATE_POOL_CLASS = new Map<number, AdvisorPoolClass | null>();
for (const id of Object.keys(COMPOSITION_TEMPLATES)) {
  const numericId = Number(id);
  TEMPLATE_POOL_CLASS.set(numericId, poolClassForTemplate(numericId));
}

const TEMPLATE_NAMES = new Map<number, string>();
for (const [id, template] of Object.entries(COMPOSITION_TEMPLATES)) {
  TEMPLATE_NAMES.set(Number(id), formatCommandNodeTemplateName(template.name));
}

function emptyPoolCounts(): Record<AdvisorPoolClass, number> {
  return { infantry: 0, recon: 0, armor: 0, pilot: 0, paratrooper: 0 };
}

export interface UnitEconomics {
  /** Full resupply cost from the template's resource composition and unit WF values. */
  fullResupplyCost: number;
  /** Flat participation bonus paid to each AT (not diluted by pool size). */
  participationBonus: number;
  /** Flat victory bonus paid per AT on a win (not diluted by pool size). */
  victoryBonus: number;
}

function compositionTemplateEntryFor(
  unitTypeId: string,
  factionTemplateId: number,
): [string, CompositionTemplate] | undefined {
  const entries = Object.entries(COMPOSITION_TEMPLATES).filter(
    ([, template]) => template.name.trim().toLowerCase() === unitTypeId,
  );
  return (
    entries.find(([, template]) => template.factionTemplateId === factionTemplateId) ??
    entries[0]
  );
}

function compositionTemplateFor(
  unitTypeId: string,
  factionTemplateId: number,
): CompositionTemplate | undefined {
  return compositionTemplateEntryFor(unitTypeId, factionTemplateId)?.[1];
}

/**
 * Participation/victory bonuses come from the client commandnodetemplate
 * (fields 14 and 13) and are per-AT, undiluted rewards. Full resupply cost is
 * computed from the same faction's template composition.
 */
export function unitEconomicsFor(unitTypeId: string, factionTemplateId: number): UnitEconomics {
  const template = compositionTemplateFor(unitTypeId, factionTemplateId);
  if (!template) {
    return { fullResupplyCost: 0, participationBonus: 0, victoryBonus: 0 };
  }
  const fullResupplyCost = template.resources.reduce(
    (sum, resource) =>
      sum + resource.count * (RESOURCE_WARFUND_VALUE[resource.categoryId] ?? 0),
    0,
  );
  return {
    fullResupplyCost,
    participationBonus: template.participationWarfundBonus ?? 0,
    victoryBonus: template.victoryWarfundBonus ?? 0,
  };
}

function estimatedUnitConsumptionPct(
  unitTypeId: string,
  factionTemplateId: number,
  friendly: SideLedger,
  kind: "battle" | "skirmish",
  actionGame: WarMapActionGame | undefined,
  count: number,
): number {
  if (count <= 0) return 0;
  const template = compositionTemplateFor(unitTypeId, factionTemplateId);
  if (!template) return 0;
  const ownBucketValue: Record<ResourceBucket, number> = {
    infantry: 0,
    armor: 0,
    air: 0,
    other: 0,
  };
  let ownTotalValue = 0;
  for (const resource of template.resources) {
    const value =
      resource.count * (RESOURCE_WARFUND_VALUE[resource.categoryId] ?? 0);
    if (value <= 0) continue;
    ownBucketValue[bucketForResource(resource.categoryId)] += value;
    ownTotalValue += value;
  }
  if (ownTotalValue <= 0) return 0;

  const spawnDemandWf =
    estimatedSpawnDemandWf(kind, actionGame) *
    CLASS_SPAWN_DEMAND_MULTIPLIER[poolClassForUnitType(unitTypeId)];
  let consumedOwnValue = 0;
  for (const bucket of ["infantry", "armor", "air", "other"] as ResourceBucket[]) {
    const ownValue = ownBucketValue[bucket] * count;
    if (ownValue <= 0) continue;
    const spawnShare = SPAWN_BUCKET_SHARES[bucket];
    if (spawnShare <= 0) continue;
    const poolValue = friendly.bucketTotals[bucket].warfundValue + ownValue;
    if (poolValue <= 0) continue;
    const depletion = Math.min(1, (spawnDemandWf * spawnShare) / poolValue);
    consumedOwnValue += ownValue * depletion;
  }
  return Math.min(100, (consumedOwnValue / (ownTotalValue * count)) * 100);
}

function emptyBucketTotals(): Record<ResourceBucket, { count: number; warfundValue: number }> {
  return {
    infantry: { count: 0, warfundValue: 0 },
    armor: { count: 0, warfundValue: 0 },
    air: { count: 0, warfundValue: 0 },
    other: { count: 0, warfundValue: 0 },
  };
}

export interface ResourceLedgerRow {
  id: string;
  label: string;
  groupLabel: string;
  bucket: ResourceBucket;
  count: number;
  warfundValue: number;
  totalWarfundValue: number;
  counterWeight: number;
  weightedWarfundValue: number;
}

export interface AssaultTeamLedgerRow {
  commandNodeTemplateId: number;
  name: string;
  branch: AdvisorPoolClass | null;
  count: number;
}

export interface SideLedger {
  factionTemplateId: number;
  assaultTeamCount: number;
  assaultTeams: AssaultTeamLedgerRow[];
  branchCounts: Record<AdvisorPoolClass, number>;
  totalBranchATs: number;
  resources: ResourceLedgerRow[];
  totalResourceCount: number;
  totalWarfundValue: number;
  bucketTotals: Record<ResourceBucket, { count: number; warfundValue: number }>;
  counterWeightedValue: number;
}

function bucketForResource(id: string): ResourceBucket {
  const meta = armyResourceMeta(id);
  if (meta.groupKey === "infantry" || meta.groupKey === "armor" || meta.groupKey === "air") {
    return meta.groupKey;
  }
  return "other";
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

type CounterWeightFn = (resourceId: string) => number;

function buildSideLedger(side: WarMapFactionResources, weightFor: CounterWeightFn): SideLedger {
  const branchCounts = emptyPoolCounts();
  const assaultTeams = [...(side.assaultTeams ?? [])]
    .map((team) => {
      const branch = TEMPLATE_POOL_CLASS.get(team.commandNodeTemplateId) ?? null;
      return {
        commandNodeTemplateId: team.commandNodeTemplateId,
        name: TEMPLATE_NAMES.get(team.commandNodeTemplateId) ?? `Template ${team.commandNodeTemplateId}`,
        branch,
        count: team.count,
      };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  for (const team of assaultTeams) {
    if (team.branch) branchCounts[team.branch] += team.count;
  }

  const resources = [...(side.resources ?? [])]
    .map((resource) => {
      const meta = armyResourceMeta(resource.armyResourceCategoryId);
      const bucket = bucketForResource(resource.armyResourceCategoryId);
      const warfundValue = RESOURCE_WARFUND_VALUE[resource.armyResourceCategoryId] ?? 0;
      const totalWarfundValue = resource.count * warfundValue;
      const counterWeight = weightFor(resource.armyResourceCategoryId);
      return {
        id: resource.armyResourceCategoryId,
        label: meta.label,
        groupLabel: meta.groupLabel,
        bucket,
        count: resource.count,
        warfundValue,
        totalWarfundValue,
        counterWeight,
        weightedWarfundValue: totalWarfundValue * counterWeight,
      };
    })
    .sort((a, b) => b.weightedWarfundValue - a.weightedWarfundValue || a.label.localeCompare(b.label));

  const bucketTotals = emptyBucketTotals();
  let totalResourceCount = 0;
  let totalWarfundValue = 0;
  let counterWeightedValue = 0;
  for (const row of resources) {
    bucketTotals[row.bucket].count += row.count;
    bucketTotals[row.bucket].warfundValue += row.totalWarfundValue;
    totalResourceCount += row.count;
    totalWarfundValue += row.totalWarfundValue;
    counterWeightedValue += row.weightedWarfundValue;
  }

  const branchTotal = (Object.values(branchCounts) as number[]).reduce((sum, value) => sum + value, 0);

  return {
    factionTemplateId: side.factionTemplateId,
    assaultTeamCount: side.assaultTeamCount ?? assaultTeams.reduce((sum, team) => sum + team.count, 0),
    assaultTeams,
    branchCounts,
    totalBranchATs: branchTotal,
    resources,
    totalResourceCount,
    totalWarfundValue,
    bucketTotals,
    counterWeightedValue,
  };
}

function mergeEnemyLedgers(
  ledgers: SideLedger[],
  weightFor: CounterWeightFn,
): SideLedger {
  if (ledgers.length === 1) return ledgers[0];
  const resourceMap = new Map<string, ResourceLedgerRow>();
  const teamMap = new Map<number, AssaultTeamLedgerRow>();
  const branchCounts = emptyPoolCounts();
  let assaultTeamCount = 0;

  for (const ledger of ledgers) {
    assaultTeamCount += ledger.assaultTeamCount;
    for (const team of ledger.assaultTeams) {
      const existing = teamMap.get(team.commandNodeTemplateId);
      if (existing) {
        existing.count += team.count;
      } else {
        teamMap.set(team.commandNodeTemplateId, { ...team });
      }
    }
    for (const key of Object.keys(branchCounts) as AdvisorPoolClass[]) {
      branchCounts[key] += ledger.branchCounts[key];
    }
    for (const row of ledger.resources) {
      const existing = resourceMap.get(row.id);
      if (existing) {
        existing.count += row.count;
        existing.totalWarfundValue += row.totalWarfundValue;
      } else {
        resourceMap.set(row.id, { ...row });
      }
    }
  }

  const resources = [...resourceMap.values()].sort(
    (a, b) =>
      b.totalWarfundValue * weightFor(b.id) - a.totalWarfundValue * weightFor(a.id) ||
      a.label.localeCompare(b.label),
  );
  const bucketTotals = emptyBucketTotals();
  let totalResourceCount = 0;
  let totalWarfundValue = 0;
  let counterWeightedValue = 0;
  for (const row of resources) {
    bucketTotals[row.bucket].count += row.count;
    bucketTotals[row.bucket].warfundValue += row.totalWarfundValue;
    totalResourceCount += row.count;
    totalWarfundValue += row.totalWarfundValue;
    row.counterWeight = weightFor(row.id);
    row.weightedWarfundValue = row.totalWarfundValue * row.counterWeight;
    counterWeightedValue += row.weightedWarfundValue;
  }

  return {
    factionTemplateId: 0,
    assaultTeamCount,
    assaultTeams: [...teamMap.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    branchCounts,
    totalBranchATs: (Object.values(branchCounts) as number[]).reduce((sum, value) => sum + value, 0),
    resources,
    totalResourceCount,
    totalWarfundValue,
    bucketTotals,
    counterWeightedValue,
  };
}

export type AdvisorStatus = "running" | "starting" | "skirmish";

export interface AdvisorBattleLine {
  accessPointTemplateId: string;
  lineId: string | null;
  abbr: string;
  neighborId: string | null;
  neighborName: string;
  isDefensePool: boolean;
  friendly: SideLedger | null;
  enemy: SideLedger | null;
  friendlyATs: number;
  enemyATs: number;
  friendlyPool: number;
  enemyPool: number;
  friendlyPresent: boolean;
  enemyPresent: boolean;
  /** Incremental share for one new AT of your pool class on this line: 1 / (friendlyPool + 1). */
  nextAtSharePct: number;
  /** Part of the recommended tier: close to the best available next-AT share. */
  isRecommended: boolean;
  /** User excluded this line for this battle instance; ignored for recommendations. */
  isExcluded: boolean;
}

const MAX_RECOMMENDED_LINES = 2;
const RECOMMENDED_LINE_SHARE_RATIO = 0.65;

function buildAdvisorBattleLines(
  battlefieldId: string,
  rawLines: WarMapBattleLine[] | undefined,
  factionTemplateId: number,
  poolClass: AdvisorPoolClass,
  weightFor: CounterWeightFn,
  excludedLineIds: string[] = [],
): AdvisorBattleLine[] {
  const lines: AdvisorBattleLine[] = [];
  for (const rawLine of rawLines ?? []) {
    const location = resolveBattleLine(battlefieldId, rawLine.accessPointTemplateId);
    const friendlySide = rawLine.resources.find(
      (side) => side.factionTemplateId === factionTemplateId,
    );
    const enemySides = rawLine.resources.filter(
      (side) => side.factionTemplateId !== factionTemplateId,
    );
    const friendlyLedger = friendlySide ? buildSideLedger(friendlySide, weightFor) : null;
    const enemyLedger =
      enemySides.length > 0
        ? mergeEnemyLedgers(
            enemySides.map((side) => buildSideLedger(side, weightFor)),
            weightFor,
          )
        : null;
    const friendlyATs = friendlyLedger?.assaultTeamCount ?? 0;
    const enemyATs = enemyLedger?.assaultTeamCount ?? 0;
    if (friendlyATs <= 0 && enemyATs <= 0) continue;
    const friendlyPool = friendlyLedger?.branchCounts[poolClass] ?? 0;
    lines.push({
      ...location,
      friendly: friendlyLedger,
      enemy: enemyLedger,
      friendlyATs,
      enemyATs,
      friendlyPool,
      enemyPool: enemyLedger?.branchCounts[poolClass] ?? 0,
      friendlyPresent: friendlyATs > 0,
      enemyPresent: enemyATs > 0,
      nextAtSharePct: (1 / (friendlyPool + 1)) * 100,
      isRecommended: false,
      isExcluded: excludedLineIds.includes(location.accessPointTemplateId),
    });
  }

  const friendlyAttackOptions = lines
    .filter((line) => !line.isDefensePool && line.friendlyPresent && !line.isExcluded)
    .sort(
      (a, b) =>
        a.friendlyPool - b.friendlyPool ||
        a.friendlyATs - b.friendlyATs ||
        a.abbr.localeCompare(b.abbr) ||
        a.neighborName.localeCompare(b.neighborName),
    );
  if (friendlyAttackOptions.length > 0) {
    const best = friendlyAttackOptions[0];
    const bestShare = 1 / (best.friendlyPool + 1);
    const recommended = friendlyAttackOptions.filter((line) => {
      if (line === best) return true;
      const share = 1 / (line.friendlyPool + 1);
      return line.friendlyPool <= best.friendlyPool + 1 || share >= bestShare * RECOMMENDED_LINE_SHARE_RATIO;
    });
    for (const line of recommended.slice(0, MAX_RECOMMENDED_LINES)) {
      line.isRecommended = true;
    }
  }

  lines.sort((a, b) => {
    if (a.friendlyPresent !== b.friendlyPresent) return a.friendlyPresent ? -1 : 1;
    if (a.friendlyPresent && b.friendlyPresent) {
      if (a.isRecommended !== b.isRecommended) return a.isRecommended ? -1 : 1;
      if (a.isExcluded !== b.isExcluded) return a.isExcluded ? 1 : -1;
      if (a.isDefensePool !== b.isDefensePool) return a.isDefensePool ? 1 : -1;
      return (
        a.friendlyPool - b.friendlyPool ||
        a.friendlyATs - b.friendlyATs ||
        a.abbr.localeCompare(b.abbr) ||
        a.neighborName.localeCompare(b.neighborName)
      );
    }
    if (a.isDefensePool !== b.isDefensePool) return a.isDefensePool ? 1 : -1;
    return (
      b.enemyPool - a.enemyPool ||
      b.enemyATs - a.enemyATs ||
      a.abbr.localeCompare(b.abbr) ||
      a.neighborName.localeCompare(b.neighborName)
    );
  });
  return lines;
}

export interface CandidateEconomics extends UnitEconomics {
  /** Faction prior: battlesWon / (battlesWon + battlesLost) from war stats. */
  factionWinRatePct: number;
  /** Average selected-unit counter weight against the enemy's remaining resource mix. */
  averageCounterWeight: number;
  /** Tier-fit component derived from averageCounterWeight (neutral 0.85, scaled by 0.45). */
  targetFit: number;
  /** Combined material + tier-fit equipment favor in [-1, 1]. */
  equipmentFavor: number;
  /** Win-probability adjustment from side: +20% defending, -20% attacking. */
  sideWinAdjustmentPct: number;
  /** Estimated win probability: faction win rate + 0.22 * equipment favor + side bonus, clamped 5-95%. */
  winProbabilityPct: number;
  /** Whether Veteran membership multiplier is active. */
  veteranActive: boolean;
  /** 1.75 with Veteran, otherwise 1.0. */
  veteranMultiplier: number;
  /** Assumed % of enemy remaining resources destroyed in this battle. */
  assumedEnemyDestroyedPct: number;
  /** Expected base (pre-Veteran) tier-weighted bounty pool generated by your class. */
  expectedClassBountyPool: number;
  /** Calibrated base bounty ratio times matchup multiplier (1 + 0.35 * equipmentFavor, clamped 0.5-1.25). */
  kdBountyFactor: number;
  /** Airborne risk factor applied to reference return (0.4 for paras/pathfinders, else 1). */
  airborneRiskFactor: number;
  /** Base bounty parity cap: expectedResupplyCost * kdBountyFactor. */
  kdBountyParity: number;
  /** Expected bonus eligibility factor: min(1, estimatedUsePct / 50). */
  participationFactor: number;
  /** Veteran-adjusted, eligibility-scaled expected flat bonus. */
  expectedFlatBonus: number;
  /** Veteran-adjusted expected tier-weighted bounty allocated to one AT. */
  expectedBounty: number;
  /** Expected gross WF for one deployed AT before resupply cost. */
  expectedGrossWarfund: number;
  /** Assumed resource-use fraction (0-100) of full resupply D. */
  expectedResourceUsePct: number;
  /** Expected resupply investment for one AT: use% * fullResupplyCost. */
  expectedResupplyCost: number;
  /** Expected gross WF minus expected resupply investment. */
  expectedNetWarfund: number;
  /** Expected net WF / expected resupply cost * 100; null if cost is zero. */
  expectedRoiPct: number | null;
  /** Expected bounty needed to cover full resupply at full consumption on a loss. */
  breakEvenBountyLoss: number;
  /** Expected bounty needed to cover full resupply at full consumption on a win. */
  breakEvenBountyWin: number;
  flatCoversFullResupply: boolean;
  winCoversFullResupply: boolean;
  /** Morale spent when the AT enters the battle (20). */
  moraleCostOnEntry: number;
  /** Net morale change on a win: -10 (entry -20 + win recovery +10). */
  moraleNetLossOnWin: number;
  /** Net morale change on a loss: -20. */
  moraleNetLossOnLoss: number;
  /** Expected net morale loss: winProb * 10 + (1 - winProb) * 20. */
  expectedNetMoraleLoss: number;
  /** Minutes to regenerate the net loss after a win at 0.15 morale/min. */
  moraleRecoveryMinutesOnWin: number;
  /** Minutes to regenerate the net loss after a loss at 0.15 morale/min. */
  moraleRecoveryMinutesOnLoss: number;
  /** Minutes to regenerate the expected net loss at 0.15 morale/min. */
  moraleRecoveryMinutes: number;
  /** Overall score multiplier from expected morale loss. */
  moraleScorePenalty: number;
}

export type AdvisorSide = "attacker" | "defender";

export interface AdvisorCandidate {
  id: string;
  kind: "battle" | "skirmish";
  title: string;
  subtitle: string;
  status: AdvisorStatus;
  side: AdvisorSide;
  actionGame?: WarMapActionGame;
  excludedFactionTemplateId: number;
  friendly: SideLedger;
  enemy: SideLedger;
  enemyFactionIds: number[];
  /** Battle with critically low friendly resources (softened running/starting penalty). */
  emergencyReinforcement: boolean;
  /** Overall advice/priority multiplier from battle state (running/skirmish/starting/emergency). */
  adviceFactor: number;
  /** Unit type id used for group consumption/allocation math. */
  unitTypeId: string;
  /** Warfund pool class for this candidate's unit. */
  poolClass: AdvisorPoolClass;
  /** Friendly ATs of the selected unit's Warfund pool class already in the mission. */
  rolePool: number;
  /** ATs in that friendly pool class already committed to you in this engagement. */
  ownedAts: number;
  /** Friendly ATs of the selected unit's Warfund pool class after adding your AT. */
  poolWithYou: number;
  /** Share of same-class kill rewards expected by adding one AT: 1/(rolePool+1). */
  sharePct: number;
  /** Tier-weighted enemy warfund value divided by poolWithYou. */
  warfundIndex: number;
  /** Warfunds you keep from each 1,000 WF of same-class kill rewards. */
  wfPer1000KillRewards: number;
  materialBalancePct: number;
  /** Per-line AT breakdown for assault battles (empty for skirmishes / older frames). */
  battleLines: AdvisorBattleLine[];
  /** Existing friendly attack lines worth using (up to 2, excluding user-excluded lines). */
  recommendedLines: AdvisorBattleLine[];
  economics: CandidateEconomics;
  scores: {
    warfund: number;
    material: number;
    activity: number;
    overall: number;
  };
  tags: string[];
}

const CONNECTION_ADJACENCY = new Map<string, Array<{ other: string; lineId: string }>>();
for (const connection of MAP_DATA.connections ?? []) {
  if (!CONNECTION_ADJACENCY.has(connection.from)) CONNECTION_ADJACENCY.set(connection.from, []);
  if (!CONNECTION_ADJACENCY.has(connection.to)) CONNECTION_ADJACENCY.set(connection.to, []);
  CONNECTION_ADJACENCY.get(connection.from)!.push({ other: connection.to, lineId: connection.id });
  CONNECTION_ADJACENCY.get(connection.to)!.push({ other: connection.from, lineId: connection.id });
}

interface ReachabilityContext {
  live: boolean;
  factionTemplateId: number;
  battlefields: Map<string, number>;
  lineOwners: Map<string, number>;
  reachable: Set<string>;
  activeBattles: Set<string>;
}

function buildReachabilityContext(
  snapshot: Snapshot | null | undefined,
  warMap: Snapshot["warMap"] | null | undefined,
  factionTemplateId: number,
  activeBattles: Set<string>,
): ReachabilityContext {
  const battlefields = new Map(
    (warMap?.battlefields ?? []).map((battlefield) => [
      battlefield.battlefieldId,
      battlefield.factionTemplateId,
    ]),
  );
  const lineOwners = new Map(
    (warMap?.supplyLines ?? []).map((line) => [line.supplyLineId, line.factionTemplateId]),
  );
  const live = battlefields.size > 0 && lineOwners.size > 0;
  const reachable = new Set<string>();
  if (!live) {
    return { live, factionTemplateId, battlefields, lineOwners, reachable, activeBattles };
  }

  const war = snapshot?.wars?.find((candidate) =>
    candidate.factions.some((faction) => faction.factionTemplateId === factionTemplateId),
  ) ?? snapshot?.wars?.[0];
  const ownedMajorCities =
    war?.factions.find((faction) => faction.factionTemplateId === factionTemplateId)?.ownedMajorCities ?? [];
  let roots = ownedMajorCities
    .map((id) => String(id))
    .filter((id) => battlefields.get(id) === factionTemplateId);
  if (roots.length === 0) {
    roots = MAP_DATA.capitals
      .filter((capital) => battlefields.get(capital.battlefieldId) === factionTemplateId)
      .map((capital) => capital.battlefieldId);
  }

  // A town with an active battle can still be reinforced as an endpoint, but it
  // cannot forward supply to other towns. Major cities remain supply sources,
  // but only non-contested ones can seed the traversal.
  const queue: string[] = [];
  for (const root of roots) {
    reachable.add(root);
    if (!activeBattles.has(root)) queue.push(root);
  }
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of CONNECTION_ADJACENCY.get(current) ?? []) {
      if (reachable.has(edge.other)) continue;
      if (battlefields.get(edge.other) !== factionTemplateId) continue;
      if (lineOwners.get(edge.lineId) !== factionTemplateId) continue;
      reachable.add(edge.other);
      if (!activeBattles.has(edge.other)) {
        queue.push(edge.other);
      }
    }
  }
  return { live, factionTemplateId, battlefields, lineOwners, reachable, activeBattles };
}

function canReinforceBattle(context: ReachabilityContext, battlefieldId: string): boolean {
  if (!context.live) return true;
  const owner = context.battlefields.get(battlefieldId);
  if (owner === undefined) return true;
  if (owner === context.factionTemplateId) {
    return context.reachable.has(battlefieldId);
  }
  // Enemy/neutral target: need a reachable friendly neighbor that is not itself
  // locked in a battle state, plus a friendly-owned supply line into the target.
  for (const edge of CONNECTION_ADJACENCY.get(battlefieldId) ?? []) {
    if (
      context.reachable.has(edge.other) &&
      !context.activeBattles.has(edge.other) &&
      context.lineOwners.get(edge.lineId) === context.factionTemplateId
    ) {
      return true;
    }
  }
  return false;
}

function canReinforceSkirmish(context: ReachabilityContext, supplyLineId: string): boolean {
  if (!context.live) return true;
  const connection = CONNECTIONS_BY_ID.get(supplyLineId);
  if (!connection) return true;
  const reachableEndpoint = (battlefieldId: string) =>
    context.reachable.has(battlefieldId) && !context.activeBattles.has(battlefieldId);
  return reachableEndpoint(connection.from) || reachableEndpoint(connection.to);
}

function isFriendlyResourceCritical(
  friendlyWarfundValue: number,
  enemyWarfundValue: number,
): boolean {
  return (
    friendlyWarfundValue <= 10_000 ||
    (enemyWarfundValue > 0 && friendlyWarfundValue / enemyWarfundValue <= 0.25)
  );
}

function buildSectionInfo(warMap: Snapshot["warMap"] | null | undefined): {
  battlefields: StaticBattlefield[];
  activeBattles: Set<string>;
  actionGames: Map<string, WarMapActionGame>;
} {
  const liveIds = new Set((warMap?.battlefields ?? []).map((battlefield) => battlefield.battlefieldId));
  let battlefields = PLAYBACK_BATTLEFIELDS;
  if (liveIds.size > 0) {
    const live = [...BATTLEFIELDS_BY_ID.values()].filter((battlefield) => liveIds.has(battlefield.id));
    if (live.length >= 3) battlefields = live;
  }
  return {
    battlefields,
    activeBattles: new Set(warMap?.activeBattles ?? []),
    actionGames: new Map((warMap?.actionGames ?? []).map((game) => [game.battlefieldId, game])),
  };
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

export interface AdvisorResult {
  factionTemplateId: number;
  role: AdvisorRole;
  unitType: AdvisorUnitType;
  focus: AdvisorFocus;
  filters: Required<AdvisorFilters>;
  weights: AdvisorWeights;
  candidates: AdvisorCandidate[];
  summary: {
    total: number;
    running: number;
    starting: number;
    skirmishes: number;
    totalEnemyWarfundExposure: number;
    excludedEnding: number;
    excludedUnreachable: number;
    emergencyStarts: number;
    bestPick: AdvisorCandidate | null;
    bestShare: AdvisorCandidate | null;
  };
}

interface RawCandidate extends Omit<AdvisorCandidate, "scores" | "tags"> {
  rawActivityScore: number;
}

export function buildAdvisorCandidates(
  snapshot: Snapshot | null | undefined,
  factionTemplateId: number,
  role: AdvisorRole,
  unitTypeId: string = defaultUnitTypeForRole(role).id,
  focus: AdvisorFocus = "balanced",
  filters: AdvisorFilters = {},
  commitments: AdvisorDeploymentCommitment[] = [],
  excludedLinesByCandidate: Record<string, string[]> = {},
): AdvisorResult {
  const warMap = snapshot?.warMap;
  const unitType = resolveUnitType(role, unitTypeId);
  const weights = advisorScoreWeights(role, focus);
  const opponentFactionId =
    filters.opponentFactionId && filters.opponentFactionId !== factionTemplateId
      ? filters.opponentFactionId
      : 0;
  const mode = filters.mode ?? "all";
  const veteran = Boolean(filters.veteran);
  const veteranMultiplier = veteran ? VETERAN_WARFUND_MULTIPLIER : 1;
  const activeFilters: Required<AdvisorFilters> = {
    opponentFactionId,
    mode,
    veteran,
  };
  const weightFor: CounterWeightFn = (resourceId) => unitCounterWeight(unitType.id, resourceId);
  const empty: AdvisorResult = {
    factionTemplateId,
    role,
    unitType,
    focus,
    filters: activeFilters,
    weights,
    candidates: [],
    summary: {
      total: 0,
      running: 0,
      starting: 0,
      skirmishes: 0,
      totalEnemyWarfundExposure: 0,
      excludedEnding: 0,
      excludedUnreachable: 0,
      emergencyStarts: 0,
      bestPick: null,
      bestShare: null,
    },
  };
  if (!warMap) return empty;

  const { battlefields, activeBattles, actionGames } = buildSectionInfo(warMap);
  const allowedIds = new Set(battlefields.map((battlefield) => battlefield.id));
  const reachability = buildReachabilityContext(snapshot, warMap, factionTemplateId, activeBattles);
  // Flying ATs (aircraft and airborne troops) launch from owned airfields and
  // can reach battles cut off from the ground supply network, so the supply
  // reachability filter only applies to grounded units.
  const isAirUnit = unitType.role === "air";
  const raw: RawCandidate[] = [];
  let excludedEnding = 0;
  let excludedUnreachable = 0;

  const currentWarId = snapshot?.wars?.[0]?.id ?? "live";
  const war = snapshot?.wars?.find((candidate) =>
    candidate.factions.some((faction) => faction.factionTemplateId === factionTemplateId),
  ) ?? snapshot?.wars?.[0];
  const factionStats = war?.factions.find(
    (faction) => faction.factionTemplateId === factionTemplateId,
  );
  const factionDecidedBattles =
    (factionStats?.battlesWon ?? 0) + (factionStats?.battlesLost ?? 0);
  const factionWinRate =
    factionDecidedBattles > 0
      ? clamp((factionStats?.battlesWon ?? 0) / factionDecidedBattles, 0.05, 0.95)
      : 0.5;

  const buildCandidate = ({
    id,
    kind,
    title,
    subtitle,
    status,
    actionGame,
    excludedFactionTemplateId,
    sides,
    reachable,
    isDefender,
    rawLines,
  }: {
    id: string;
    kind: "battle" | "skirmish";
    title: string;
    subtitle: string;
    status: AdvisorStatus;
    actionGame?: WarMapActionGame;
    excludedFactionTemplateId: number;
    sides: WarMapFactionResources[];
    reachable: boolean;
    isDefender: boolean;
    rawLines?: WarMapBattleLine[];
  }) => {
    const friendlySide = sides.find((side) => side.factionTemplateId === factionTemplateId);
    if (!friendlySide) return;
    const enemySides = sides.filter((side) => side.factionTemplateId !== factionTemplateId);
    if (enemySides.length === 0) return;
    if (
      opponentFactionId > 0 &&
      !enemySides.some((side) => side.factionTemplateId === opponentFactionId)
    ) {
      return;
    }
    if (actionGame?.ending) {
      excludedEnding += 1;
      return;
    }
    if (!reachable) {
      excludedUnreachable += 1;
      return;
    }

    const poolClass = poolClassForUnitType(unitType.id);
    let ownedAts = 0;
    const teamAdds = new Map<number, number>();
    const resourceAdds = new Map<string, number>();
    for (const commitment of commitments) {
      if (
        commitment.factionTemplateId !== factionTemplateId ||
        commitment.candidateId !== id ||
        (commitment.warId ?? "live") !== currentWarId
      ) {
        continue;
      }
      for (const at of commitment.ats) {
        if (poolClassForUnitType(at.unitTypeId) === poolClass) {
          ownedAts += Math.max(at.atCount, at.requested);
        }
        const pending = Math.max(0, at.requested - at.atCount);
        if (pending <= 0) continue;
        const entry = compositionTemplateEntryFor(at.unitTypeId, factionTemplateId);
        if (!entry) continue;
        const [templateId, template] = entry;
        const numericTemplateId = Number(templateId);
        teamAdds.set(numericTemplateId, (teamAdds.get(numericTemplateId) ?? 0) + pending);
        for (const resource of template.resources) {
          resourceAdds.set(
            resource.categoryId,
            (resourceAdds.get(resource.categoryId) ?? 0) + resource.count * pending,
          );
        }
      }
    }
    const projectedSide: WarMapFactionResources =
      teamAdds.size === 0 && resourceAdds.size === 0
        ? friendlySide
        : (() => {
            const assaultTeams = (friendlySide.assaultTeams ?? []).map((team) => ({ ...team }));
            for (const [templateId, count] of teamAdds) {
              const existing = assaultTeams.find(
                (team) => team.commandNodeTemplateId === templateId,
              );
              if (existing) existing.count += count;
              else assaultTeams.push({ commandNodeTemplateId: templateId, count });
            }
            const resources = (friendlySide.resources ?? []).map((resource) => ({
              ...resource,
            }));
            for (const [categoryId, count] of resourceAdds) {
              const existing = resources.find(
                (resource) => resource.armyResourceCategoryId === categoryId,
              );
              if (existing) existing.count += count;
              else resources.push({ armyResourceCategoryId: categoryId, count });
            }
            return {
              ...friendlySide,
              assaultTeamCount:
                (friendlySide.assaultTeamCount ?? 0) +
                [...teamAdds.values()].reduce((sum, count) => sum + count, 0),
              assaultTeams,
              resources,
            };
          })();

    const friendly = buildSideLedger(projectedSide, weightFor);
    const enemy = mergeEnemyLedgers(
      enemySides.map((side) => buildSideLedger(side, weightFor)),
      weightFor,
    );

    const battleLines =
      kind === "battle" && unitType.role !== "air"
        ? buildAdvisorBattleLines(
            id.slice("battle:".length),
            rawLines,
            factionTemplateId,
            poolClass,
            weightFor,
            excludedLinesByCandidate[id] ?? [],
          )
        : [];
    const recommendedLines = battleLines.filter((line) => line.isRecommended);
    const rolePool = friendly.branchCounts[poolClass];
    const poolWithYou = rolePool + 1;
    const sharePct = (1 / poolWithYou) * 100;
    const destroyedShare = enemyDestroyedShare(kind, actionGame);
    const expectedClassBountyPool = Math.min(
      enemy.counterWeightedValue * destroyedShare,
      maxExpectedBountyPool(kind, actionGame),
    );
    const totalValue = friendly.totalWarfundValue + enemy.totalWarfundValue;
    const materialBalancePct =
      totalValue > 0
        ? ((friendly.totalWarfundValue - enemy.totalWarfundValue) / totalValue) * 100
        : 0;

    const baseEconomics = unitEconomicsFor(unitType.id, factionTemplateId);
    const estimatedUsePct = estimatedUnitConsumptionPct(
      unitType.id,
      factionTemplateId,
      friendly,
      kind,
      actionGame,
      1,
    );
    const expectedResupplyCost =
      baseEconomics.fullResupplyCost * (estimatedUsePct / 100);
    const averageCounterWeight =
      enemy.totalWarfundValue > 0
        ? enemy.counterWeightedValue / enemy.totalWarfundValue
        : TARGET_FIT_NEUTRAL_WEIGHT;
    const targetFit = clamp(
      (averageCounterWeight - TARGET_FIT_NEUTRAL_WEIGHT) / TARGET_FIT_SCALE,
      -1,
      1,
    );
    const equipmentFavor = clamp(
      EQUIPMENT_MATERIAL_WEIGHT * (materialBalancePct / 100) +
        EQUIPMENT_TARGET_FIT_WEIGHT * targetFit,
      -1,
      1,
    );
    const matchupFactor = clamp(
      1 + KD_BOUNTY_FAVOR_WEIGHT * equipmentFavor,
      MIN_MATCHUP_FACTOR,
      MAX_MATCHUP_FACTOR,
    );
    const airborneRiskFactor =
      poolClass === "paratrooper" ? AIRBORNE_RISK_FACTOR : 1;
    const referenceReturnMultiplier =
      INFANTRY_FULL_USE_BASE_RETURN *
      (CLASS_KD_BASE_WEIGHT + CLASS_KD_WEIGHT * CLASS_EXPECTED_KD[poolClass]) *
      airborneRiskFactor;
    const referenceFlatBase =
      baseEconomics.participationBonus +
      REFERENCE_WIN_PROBABILITY * baseEconomics.victoryBonus;
    const baseTargetGross =
      baseEconomics.fullResupplyCost * referenceReturnMultiplier;
    const bountyRatioAtFullUse =
      baseEconomics.fullResupplyCost > 0
        ? Math.max(
            0,
            (baseTargetGross - referenceFlatBase) / baseEconomics.fullResupplyCost,
          )
        : 0;
    const kdBountyFactor = bountyRatioAtFullUse * matchupFactor;
    const kdBountyParity = expectedResupplyCost * kdBountyFactor;
    const warfundIndex = kdBountyParity;
    const sideWinAdjustment = isDefender ? DEFENDER_WIN_BONUS : -DEFENDER_WIN_BONUS;
    const winProbability = clamp(
      factionWinRate + EQUIPMENT_FAVOR_WIN_WEIGHT * equipmentFavor + sideWinAdjustment,
      MIN_WIN_PROBABILITY,
      MAX_WIN_PROBABILITY,
    );
    const participationFactor = clamp(estimatedUsePct / FULL_BONUS_USE_PCT, 0, 1);
    // (FULL_BONUS_USE_PCT is 100%: bonus eligibility scales with expected use fraction.)
    const expectedFlatBonus =
      veteranMultiplier *
      participationFactor *
      (baseEconomics.participationBonus + winProbability * baseEconomics.victoryBonus);
    const expectedBounty = veteranMultiplier * warfundIndex;
    const expectedNetMoraleLoss =
      MORALE_NET_LOSS_ON_WIN * winProbability +
      MORALE_NET_LOSS_ON_LOSS * (1 - winProbability);
    const moraleRecoveryMinutesOnWin =
      MORALE_NET_LOSS_ON_WIN / MORALE_REGEN_PER_MINUTE;
    const moraleRecoveryMinutesOnLoss =
      MORALE_NET_LOSS_ON_LOSS / MORALE_REGEN_PER_MINUTE;
    const moraleRecoveryMinutes = expectedNetMoraleLoss / MORALE_REGEN_PER_MINUTE;
    const moraleScorePenalty =
      1 - MORALE_SCORE_PENALTY_SCALE * (expectedNetMoraleLoss / MORALE_NET_LOSS_ON_LOSS);
    const expectedGrossWarfund = expectedFlatBonus + expectedBounty;
    const expectedNetWarfund = expectedGrossWarfund - expectedResupplyCost;
    const expectedRoiPct =
      expectedResupplyCost > 0 ? (expectedNetWarfund / expectedResupplyCost) * 100 : null;
    const economics: CandidateEconomics = {
      ...baseEconomics,
      factionWinRatePct: factionWinRate * 100,
      averageCounterWeight,
      targetFit,
      equipmentFavor,
      sideWinAdjustmentPct: sideWinAdjustment * 100,
      winProbabilityPct: winProbability * 100,
      veteranActive: veteran,
      veteranMultiplier,
      assumedEnemyDestroyedPct: destroyedShare * 100,
      expectedClassBountyPool,
      kdBountyFactor,
      airborneRiskFactor,
      kdBountyParity,
      participationFactor,
      expectedFlatBonus,
      expectedBounty,
      expectedGrossWarfund,
      expectedResourceUsePct: estimatedUsePct,
      expectedResupplyCost,
      expectedNetWarfund,
      expectedRoiPct,
      breakEvenBountyLoss: Math.max(
        0,
        baseEconomics.fullResupplyCost - veteranMultiplier * baseEconomics.participationBonus,
      ),
      breakEvenBountyWin: Math.max(
        0,
        baseEconomics.fullResupplyCost -
          veteranMultiplier *
            (baseEconomics.participationBonus + baseEconomics.victoryBonus),
      ),
      flatCoversFullResupply:
        participationFactor >= 1 &&
        veteranMultiplier * baseEconomics.participationBonus >=
          baseEconomics.fullResupplyCost,
      winCoversFullResupply:
        participationFactor >= 1 &&
        veteranMultiplier *
          (baseEconomics.participationBonus + baseEconomics.victoryBonus) >=
          baseEconomics.fullResupplyCost,
      moraleCostOnEntry: MORALE_ENTRY_COST,
      moraleNetLossOnWin: MORALE_NET_LOSS_ON_WIN,
      moraleNetLossOnLoss: MORALE_NET_LOSS_ON_LOSS,
      expectedNetMoraleLoss,
      moraleRecoveryMinutesOnWin,
      moraleRecoveryMinutesOnLoss,
      moraleRecoveryMinutes,
      moraleScorePenalty,
    };

    let rawActivityScore = SKIRMISH_ACTIVITY_SCORE;
    let emergencyReinforcement = false;
    let adviceFactor = SKIRMISH_OVERALL_PENALTY;
    if (kind === "battle") {
      emergencyReinforcement = isFriendlyResourceCritical(
        friendly.totalWarfundValue,
        enemy.totalWarfundValue,
      );
      if (actionGame) {
        // Ending action games are filtered out above. Running battles are
        // penalized unless friendly resources are critically low; player count
        // no longer boosts them.
        rawActivityScore = emergencyReinforcement
          ? STARTING_EMERGENCY_ACTIVITY_SCORE
          : RUNNING_ACTIVITY_SCORE;
        adviceFactor = emergencyReinforcement
          ? STARTING_EMERGENCY_PENALTY
          : RUNNING_OVERALL_PENALTY;
      } else {
        rawActivityScore = emergencyReinforcement
          ? STARTING_EMERGENCY_ACTIVITY_SCORE
          : STARTING_ACTIVITY_SCORE;
        adviceFactor = emergencyReinforcement
          ? STARTING_EMERGENCY_PENALTY
          : STARTING_OVERALL_PENALTY;
      }
    }

    raw.push({
      id,
      kind,
      title,
      subtitle,
      status,
      side: isDefender ? "defender" : "attacker",
      actionGame,
      excludedFactionTemplateId,
      friendly,
      enemy,
      enemyFactionIds: enemySides.map((side) => side.factionTemplateId),
      emergencyReinforcement,
      adviceFactor,
      unitTypeId: unitType.id,
      poolClass,
      rolePool,
      ownedAts,
      poolWithYou,
      sharePct,
      warfundIndex,
      wfPer1000KillRewards: 1000 / poolWithYou,
      materialBalancePct,
      battleLines,
      recommendedLines,
      economics,
      rawActivityScore,
    });
  };

  if (mode !== "skirmish") {
    for (const battle of warMap.battleResources ?? []) {
      if (!allowedIds.has(battle.battlefieldId)) continue;
      const candidateId = `battle:${battle.battlefieldId}`;
      const battlefield = BATTLEFIELDS_BY_ID.get(battle.battlefieldId);
      const actionGame = actionGames.get(battle.battlefieldId);
      const isActive = activeBattles.has(battle.battlefieldId);
      const battlefieldOwner = reachability.battlefields.get(battle.battlefieldId);
      const isDefender = reachability.live && battlefieldOwner !== undefined
        ? battlefieldOwner === factionTemplateId
        : true;
      buildCandidate({
        id: candidateId,
        kind: "battle",
        title: battlefield?.name ?? `Battlefield ${battle.battlefieldId}`,
        subtitle: actionGame
          ? "Assault battle // action server running"
          : isActive
            ? "Assault battle // starting"
            : "Assault battle",
        status: actionGame ? "running" : "starting",
        actionGame,
        excludedFactionTemplateId: 0,
        sides: battle.resources ?? [],
        reachable: isAirUnit || canReinforceBattle(reachability, battle.battlefieldId),
        isDefender,
        rawLines: battle.lines,
      });
    }
  }

  // Aircraft and airborne ATs cannot be sent into supply-line skirmishes.
  if (mode !== "battle" && unitType.role !== "air") {
    for (const skirmish of buildSkirmishRows(warMap.skirmishes, battlefields)) {
      const candidateId = `skirmish:${skirmish.id}`;
      const connection = CONNECTIONS_BY_ID.get(skirmish.supplyLineId);
      let isDefender = true;
      if (reachability.live && connection) {
        const lineOwnedByFaction =
          reachability.lineOwners.get(skirmish.supplyLineId) === factionTemplateId;
        const endpointOwnedByFaction =
          reachability.battlefields.get(connection.from) === factionTemplateId ||
          reachability.battlefields.get(connection.to) === factionTemplateId;
        isDefender = lineOwnedByFaction || endpointOwnedByFaction;
      }
      buildCandidate({
        id: candidateId,
        kind: "skirmish",
        title: `${skirmish.from.name} - ${skirmish.to.name}`,
        subtitle: "Supply line skirmish // individual line scored separately",
        status: "skirmish",
        excludedFactionTemplateId: skirmish.excludedFactionTemplateId,
        sides: skirmish.resources,
        reachable: canReinforceSkirmish(reachability, skirmish.supplyLineId),
        isDefender,
      });
    }
  }

  if (raw.length === 0) return empty;

  const poolClass = poolClassForUnitType(unitType.id);
  const netRewards = raw.map((candidate) => candidate.economics.expectedNetWarfund);
  const maxNetReward = Math.max(...netRewards);
  const minNetReward = Math.min(...netRewards);
  const netRewardRange = maxNetReward - minNetReward;

  const candidates: AdvisorCandidate[] = raw.map((candidate) => {
    const netReward = candidate.economics.expectedNetWarfund;
    const warfundScore =
      netRewardRange > 1e-9
        ? clamp(((netReward - minNetReward) / netRewardRange) * 100, 0, 100)
        : 50;
    const materialScore = clamp(50 + candidate.materialBalancePct / 2, 0, 100);
    const activityScore = clamp(candidate.rawActivityScore, 0, 100);
    let overall = clamp(
      warfundScore * weights.warfund +
        materialScore * weights.material +
        activityScore * weights.activity,
      0,
      100,
    );
    // Skirmishes, starting battles, and running battles all take automatic
    // advice penalties; running battles are only softened when friendly
    // remaining resources are critically low (emergency reinforcement).
    overall = clamp(overall * candidate.adviceFactor, 0, 100);
    overall = clamp(overall * candidate.economics.moraleScorePenalty, 0, 100);

    const enemyArmorShare =
      candidate.enemy.totalWarfundValue > 0
        ? (candidate.enemy.bucketTotals.armor.warfundValue / candidate.enemy.totalWarfundValue) * 100
        : 0;
    const enemyAirShare =
      candidate.enemy.totalWarfundValue > 0
        ? (candidate.enemy.bucketTotals.air.warfundValue / candidate.enemy.totalWarfundValue) * 100
        : 0;

    const tags: string[] = [];
    if (candidate.kind === "skirmish") tags.push("SKIRMISH");
    else if (candidate.actionGame) tags.push("RUNNING");
    else tags.push("STARTING");
    if (candidate.materialBalancePct >= 20) tags.push("MATERIAL EDGE");
    else if (candidate.materialBalancePct <= -20) tags.push("UNDERDOG");
    if (enemyArmorShare >= 45) tags.push("ARMOR-HEAVY");
    if (enemyAirShare >= 15) tags.push("AIR PRESENT");
    if (poolClass === "infantry") {
      if (candidate.rolePool <= 8) tags.push("LOW INFANTRY POOL");
      else if (candidate.rolePool >= 25) tags.push("HEAVY INFANTRY POOL");
    }
    if (candidate.side === "defender") tags.push("DEFENDING");
    else tags.push("ATTACKING");
    if (candidate.economics.flatCoversFullResupply) tags.push("P COVERS RESUPPLY");
    if (candidate.economics.expectedNetWarfund < 0) tags.push("NEGATIVE NET");
    if (candidate.emergencyReinforcement) tags.push("LOW FRIENDLY RESOURCES");

    const { rawActivityScore: _rawActivityScore, ...rest } = candidate;
    void _rawActivityScore;

    return {
      ...rest,
      scores: {
        warfund: round1(warfundScore),
        material: round1(materialScore),
        activity: round1(activityScore),
        overall: round1(overall),
      },
      tags,
    };
  });

  candidates.sort(
    (a, b) =>
      b.scores.overall - a.scores.overall ||
      b.economics.expectedNetWarfund - a.economics.expectedNetWarfund ||
      a.title.localeCompare(b.title),
  );

  const bestPick = candidates[0] ?? null;
  const bestShare =
    [...candidates].sort(
      (a, b) => b.sharePct - a.sharePct || b.warfundIndex - a.warfundIndex,
    )[0] ?? null;

  return {
    factionTemplateId,
    role,
    unitType,
    focus,
    filters: activeFilters,
    weights,
    candidates,
    summary: {
      total: candidates.length,
      running: candidates.filter((candidate) => candidate.status === "running").length,
      starting: candidates.filter((candidate) => candidate.status === "starting").length,
      skirmishes: candidates.filter((candidate) => candidate.status === "skirmish").length,
      totalEnemyWarfundExposure: candidates.reduce(
        (sum, candidate) => sum + candidate.enemy.totalWarfundValue,
        0,
      ),
      excludedEnding,
      excludedUnreachable,
      emergencyStarts: candidates.filter((candidate) => candidate.emergencyReinforcement).length,
      bestPick,
      bestShare,
    },
  };
}

export function maxRecommendedAtsPerBattle(candidate: AdvisorCandidate): number {
  const base = MAX_ATS_PER_BATTLE_BY_POOL_CLASS[candidate.poolClass];
  if (candidate.poolClass === "infantry") return base;
  if (candidate.friendly.branchCounts.infantry === 0) {
    return Math.max(base, SPECIALIST_CAP_WITHOUT_INFANTRY);
  }
  return base;
}

interface GroupMetrics {
  usePct: number;
  flat: number;
  bounty: number;
  gross: number;
  cost: number;
  net: number;
}

/**
 * Expected group economics for x owned ATs in one battle. Adding x ATs enlarges
 * the friendly resource pool for that battle, so per-AT consumption falls as x
 * grows (diminishing returns). Bounty parity is tied to the group's expected
 * resupply cost, and flat bonuses scale with the group's expected use fraction.
 */
function groupMetrics(candidate: AdvisorCandidate, count: number): GroupMetrics {
  if (count <= 0) {
    return { usePct: 0, flat: 0, bounty: 0, gross: 0, cost: 0, net: 0 };
  }
  const econ = candidate.economics;
  const usePct = estimatedUnitConsumptionPct(
    candidate.unitTypeId,
    candidate.friendly.factionTemplateId,
    candidate.friendly,
    candidate.kind,
    candidate.actionGame,
    count,
  );
  const useFraction = usePct / 100;
  const baseFlatPerAt =
    econ.participationBonus + (econ.winProbabilityPct / 100) * econ.victoryBonus;
  const flat = count * econ.veteranMultiplier * useFraction * baseFlatPerAt;
  const cost = count * econ.fullResupplyCost * useFraction;
  const bounty = econ.veteranMultiplier * cost * econ.kdBountyFactor;
  const gross = flat + bounty;
  return { usePct, flat, bounty, gross, cost, net: gross - cost };
}

export interface AdvisorAllocationRow {
  candidateId: string;
  title: string;
  status: AdvisorStatus;
  /** Recommended battle line labels, skirmish label, defense-pool note, or empty. */
  linesToUse: string[];
  /** Existing ATs counted as yours in this engagement (including projected commitments). */
  ownedAts: number;
  count: number;
  poolBefore: number;
  poolAfter: number;
  /** Total share of same-class kill rewards captured by all your ATs in this battle. */
  capturedPct: number;
  /** Expected share per deployed AT in this battle after the plan. */
  perAtSharePct: number;
  /** Tier-weighted enemy WF exposure in this battle. */
  weightedEnemyWarfund: number;
  /** Expected flat p + win*v for all your ATs here (undiluted). */
  expectedFlatWarfund: number;
  /** Expected captured tier-weighted bounty for this battle: E * x / (P + x). */
  expectedBountyWarfund: number;
  /** Expected gross WF for all your ATs here: flat + bounty. */
  expectedTotalWarfund: number;
  /** Expected resupply investment for all your ATs here: count * use% * D. */
  expectedResupplyCost: number;
  /** Expected net WF for all your ATs here: gross - resupply cost. */
  expectedNetWarfund: number;
  /** Expected net WF / expected resupply cost * 100; null if cost is zero. */
  expectedRoiPct: number | null;
  /** Expected net morale loss per AT here: 20 - 10 * winProbability. */
  expectedNetMoraleLoss: number;
  /** Minutes to recover expectedNetMoraleLoss at 0.15 morale/min. */
  moraleRecoveryMinutes: number;
}

export interface AdvisorAllocationPlan {
  totalAts: number;
  allocatedAts: number;
  unallocatedAts: number;
  battleCount: number;
  expectedFlatWarfund: number;
  expectedBountyWarfund: number;
  expectedTotalWarfund: number;
  expectedResupplyCost: number;
  expectedNetWarfund: number;
  expectedRoiPct: number | null;
  rows: AdvisorAllocationRow[];
}

/**
 * Distribute N identical ATs across the eligible battles/skirmishes.
 *
 * Adding ATs to a battle enlarges that battle's friendly resource pool, so
 * per-AT consumption falls as x grows. Greedy allocation adds the next AT to
 * whichever candidate has the highest marginal expected net WF
 * (gross WF - resupply investment), subject to specialist per-battle caps.
 * Extra ATs stay unallocated when no remaining placement has positive
 * expected net value.
 */
export function buildAllocationPlan(
  candidates: AdvisorCandidate[],
  totalAts: number,
): AdvisorAllocationPlan {
  const target = Math.max(0, Math.floor(Number.isFinite(totalAts) ? totalAts : 0));
  const pool = candidates.filter(
    (candidate) =>
      candidate.economics.expectedFlatBonus > 0 ||
      candidate.economics.kdBountyParity > 0,
  );
  const isNonEmergencyRunning = (candidate: AdvisorCandidate) =>
    candidate.kind === "battle" &&
    Boolean(candidate.actionGame) &&
    !candidate.emergencyReinforcement;
  const preferredPool = pool.filter((candidate) => !isNonEmergencyRunning(candidate));
  const fallbackPool = pool.filter(isNonEmergencyRunning);
  const counts = new Map<string, number>();
  let allocatedAts = 0;

  const pickBest = (list: AdvisorCandidate[]) => {
    let best: AdvisorCandidate | null = null;
    let bestDelta = 0;
    let bestScore = -Infinity;
    for (const candidate of list) {
      const x = counts.get(candidate.id) ?? 0;
      if (x >= maxRecommendedAtsPerBattle(candidate)) continue;
      const delta =
        candidate.adviceFactor *
        (groupMetrics(candidate, x + 1).net - groupMetrics(candidate, x).net);
      if (
        delta > bestDelta + 1e-9 ||
        (Math.abs(delta - bestDelta) <= 1e-9 && candidate.scores.overall > bestScore)
      ) {
        best = candidate;
        bestDelta = delta;
        bestScore = candidate.scores.overall;
      }
    }
    return { best, bestDelta };
  };

  while (allocatedAts < target && pool.length > 0) {
    // Prefer starting battles, skirmishes, and emergency running battles.
    // Non-emergency running battles are only used as a fallback when no other
    // positive placement remains.
    let { best, bestDelta } = pickBest(preferredPool);
    if (!best || bestDelta <= 0) {
      ({ best, bestDelta } = pickBest(fallbackPool));
    }
    if (!best || bestDelta <= 0) break;
    counts.set(best.id, (counts.get(best.id) ?? 0) + 1);
    allocatedAts += 1;
  }

  const rows: AdvisorAllocationRow[] = candidates
    .map((candidate) => {
      const count = counts.get(candidate.id) ?? 0;
      if (count === 0) return null;
      const exposure = candidate.economics.expectedClassBountyPool;
      const poolBefore = candidate.rolePool;
      const poolAfter = poolBefore + count;
      const metrics = groupMetrics(candidate, count);
      const expectedRoiPct =
        metrics.cost > 0 ? (metrics.net / metrics.cost) * 100 : null;
      const linesToUse = candidate.recommendedLines.length > 0
        ? candidate.recommendedLines.map(
            (line) => `LINE ${line.abbr} ← ${line.neighborName}`,
          )
        : candidate.kind === "skirmish"
          ? ["SUPPLY LINE"]
          : candidate.side === "defender"
            ? ["DEFENSE POOL"]
            : [];
      return {
        candidateId: candidate.id,
        title: candidate.title,
        status: candidate.status,
        linesToUse,
        ownedAts: candidate.ownedAts,
        count,
        poolBefore,
        poolAfter,
        capturedPct: Math.min(100, ((candidate.ownedAts + count) / poolAfter) * 100),
        perAtSharePct: (1 / poolAfter) * 100,
        weightedEnemyWarfund: exposure,
        expectedFlatWarfund: metrics.flat,
        expectedBountyWarfund: metrics.bounty,
        expectedTotalWarfund: metrics.gross,
        expectedResupplyCost: metrics.cost,
        expectedNetWarfund: metrics.net,
        expectedRoiPct,
        expectedNetMoraleLoss: candidate.economics.expectedNetMoraleLoss,
        moraleRecoveryMinutes: candidate.economics.moraleRecoveryMinutes,
      };
    })
    .filter((row): row is AdvisorAllocationRow => row !== null)
    .sort(
      (a, b) =>
        b.expectedNetWarfund - a.expectedNetWarfund ||
        b.expectedTotalWarfund - a.expectedTotalWarfund ||
        a.title.localeCompare(b.title),
    );

  const expectedTotalWarfund = rows.reduce((sum, row) => sum + row.expectedTotalWarfund, 0);
  const expectedResupplyCost = rows.reduce((sum, row) => sum + row.expectedResupplyCost, 0);
  const expectedNetWarfund = expectedTotalWarfund - expectedResupplyCost;

  return {
    totalAts: target,
    allocatedAts,
    unallocatedAts: target - allocatedAts,
    battleCount: rows.length,
    expectedFlatWarfund: rows.reduce((sum, row) => sum + row.expectedFlatWarfund, 0),
    expectedBountyWarfund: rows.reduce((sum, row) => sum + row.expectedBountyWarfund, 0),
    expectedTotalWarfund,
    expectedResupplyCost,
    expectedNetWarfund,
    expectedRoiPct:
      expectedResupplyCost > 0 ? (expectedNetWarfund / expectedResupplyCost) * 100 : null,
    rows,
  };
}

export interface AdvisorCommitmentAt {
  unitTypeId: string;
  /** Total ATs of this type you said you will put into this engagement. */
  requested: number;
  /** Manually entered count of this unit type that is yours in the engagement. */
  atCount: number;
}

export interface AdvisorDeploymentCommitment {
  /** Stable key for this faction + engagement (all AT types combined). */
  key: string;
  factionTemplateId: number;
  candidateId: string;
  title: string;
  /** All AT types committed to this engagement. */
  ats: AdvisorCommitmentAt[];
  warId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface AdvisorCommitmentLiveInfo {
  unitCount: number;
  poolCount: number;
}

function templateMatchesUnitType(templateName: string, unitTypeId: string): boolean {
  const name = templateName.trim().toLowerCase();
  const wanted = unitTypeId.trim().toLowerCase();
  return name === wanted || name === `${wanted}_on_ground`;
}

function friendlyResourcesForCandidate(
  snapshot: Snapshot | null | undefined,
  factionTemplateId: number,
  candidateId: string,
): WarMapFactionResources | null {
  const warMap = snapshot?.warMap;
  if (!warMap) return null;
  let sides: WarMapFactionResources[] | undefined;
  if (candidateId.startsWith("battle:")) {
    const battlefieldId = candidateId.slice("battle:".length);
    sides = warMap.battleResources?.find((battle) => battle.battlefieldId === battlefieldId)?.resources;
  } else if (candidateId.startsWith("skirmish:")) {
    const rowId = candidateId.slice("skirmish:".length);
    for (const skirmish of warMap.skirmishes ?? []) {
      const rawPosition =
        typeof skirmish.position === "number" && Number.isFinite(skirmish.position)
          ? skirmish.position
          : 0.5;
      const position = clamp(rawPosition, 0, 1);
      const id = `${skirmish.supplyLineId}:${skirmish.battleId ?? position}`;
      if (id === rowId) {
        sides = skirmish.resources;
        break;
      }
    }
  }
  return sides?.find((side) => side.factionTemplateId === factionTemplateId) ?? null;
}

function countFriendlyUnitType(
  side: WarMapFactionResources | null,
  unitTypeId: string,
): number {
  if (!side) return 0;
  let total = 0;
  for (const team of side.assaultTeams ?? []) {
    const templateName = COMPOSITION_TEMPLATES[String(team.commandNodeTemplateId)]?.name;
    if (templateName && templateMatchesUnitType(templateName, unitTypeId)) {
      total += team.count ?? 0;
    }
  }
  return total;
}

function countFriendlyPool(side: WarMapFactionResources | null, poolClass: AdvisorPoolClass): number {
  if (!side) return 0;
  let total = 0;
  for (const team of side.assaultTeams ?? []) {
    if (TEMPLATE_POOL_CLASS.get(team.commandNodeTemplateId) === poolClass) {
      total += team.count ?? 0;
    }
  }
  return total;
}

export function advisorCommitmentLiveInfo(
  snapshot: Snapshot | null | undefined,
  commitment: AdvisorDeploymentCommitment,
  unitTypeId: string,
): AdvisorCommitmentLiveInfo | null {
  const side = friendlyResourcesForCandidate(
    snapshot,
    commitment.factionTemplateId,
    commitment.candidateId,
  );
  if (!side) return null;
  return {
    unitCount: countFriendlyUnitType(side, unitTypeId),
    poolCount: countFriendlyPool(side, poolClassForUnitType(unitTypeId)),
  };
}

export function createAdvisorCommitment(
  snapshot: Snapshot | null | undefined,
  factionTemplateId: number,
  candidateId: string,
  title: string,
  unitTypeId: string,
  requested: number,
  now: number = Date.now(),
): AdvisorDeploymentCommitment {
  const count = Math.min(999, Math.max(1, Math.round(Number.isFinite(requested) ? requested : 1)));
  const warId = snapshot?.wars?.[0]?.id ?? "live";
  return {
    key: `${factionTemplateId}:${warId}:${candidateId}`,
    factionTemplateId,
    candidateId,
    title,
    ats: [{ unitTypeId, requested: count, atCount: 0 }],
    warId,
    createdAt: now,
    updatedAt: now,
  };
}

export function warfundValueForResource(id: string): number {
  return RESOURCE_WARFUND_VALUE[id] ?? 0;
}
