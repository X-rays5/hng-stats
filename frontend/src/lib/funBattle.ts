import type { WarMapFactionResources } from "@/lib/api";

/**
 * Fun Battle criteria from the Battle Director / H&G Tools Fun Battle
 * Calculator (https://hngtools.psam.live/fbc/):
 *
 * - Assault / standard skirmish (2 factions): 18 player tickets required
 * - 3-way assault: 12 player tickets required
 * - Encounter (infantry/para-only skirmish): 12 player tickets required
 * - Tickets: infantry 12 spawns; grounded/airborne paras 12 spawns (airborne
 *   also needs 4 transport planes per ticket); recon 10 spawns; tanks 10 crew
 *   AND 10 matching vehicles per ticket; planes 10 pilots AND 10 matching
 *   aircraft per ticket.
 * - At least half the required tickets (9 for 18, 6 for 12) must be
 *   infantry/paratrooper tickets.
 *
 * The live API aggregates grounded and airborne paratrooper resources into
 * category 4, so paratrooper tickets are counted as floor(paras / 12) without
 * splitting out the transport-plane cap. Encounter totals follow the FBC page
 * (infantry tickets only).
 */

export const UNFUN_COLOR = "#ff3b30";
export const FUN_COLOR = "#00c46a";

const INFANTRY_SPAWNS_PER_TICKET = 12;
const PARATROOPER_SPAWNS_PER_TICKET = 12;
const RECON_SPAWNS_PER_TICKET = 10;
const CREW_SPAWNS_PER_TICKET = 10;
const TANK_SPAWNS_PER_TICKET = 10;
const PILOT_SPAWNS_PER_TICKET = 10;
const PLANE_SPAWNS_PER_TICKET = 10;

const ARMOR_CATEGORY_IDS = ["12", "7", "17", "8", "18"] as const;
const PLANE_CATEGORY_IDS = ["21", "20", "3"] as const;
// Any of these present means a skirmish is a standard skirmish map (18
// tickets), not an infantry/para-only encounter (12 tickets).
const SKIRMISH_STANDARD_CATEGORY_IDS = ["5", "6", "12", "7", "17", "8", "18", "16", "2", "20", "3", "21", "10"] as const;

export interface FactionFunStatus {
  factionTemplateId: number;
  ticketsRequired: number;
  ticketsTotal: number;
  ticketsInfantry: number;
  ticketsParatroopers: number;
  ticketsRecon: number;
  ticketsTanks: number;
  ticketsPlanes: number;
  enoughInfPara: boolean;
  enoughTickets: boolean;
  isFun: boolean;
  missingTickets: number;
  missingInfantry: number;
}

export interface BattleFunStatus {
  kind: "battle" | "skirmish";
  encounter: boolean;
  ticketsRequired: number;
  sides: FactionFunStatus[];
  allFun: boolean;
  anyUnfun: boolean;
  unfunFactionIds: number[];
}

function resourceCount(side: WarMapFactionResources, categoryId: string): number {
  return (side.resources ?? [])
    .filter((resource) => resource.armyResourceCategoryId === categoryId)
    .reduce((sum, resource) => sum + resource.count, 0);
}

export function evaluateFactionFun(
  side: WarMapFactionResources,
  ticketsRequired: number,
  encounter: boolean,
): FactionFunStatus {
  const ticketsInfantry = Math.floor(
    resourceCount(side, "1") / INFANTRY_SPAWNS_PER_TICKET,
  );
  const ticketsParatroopers = Math.floor(
    resourceCount(side, "4") / PARATROOPER_SPAWNS_PER_TICKET,
  );
  const ticketsRecon = Math.floor(
    resourceCount(side, "6") / RECON_SPAWNS_PER_TICKET,
  );
  const tankCrewTickets = Math.floor(
    resourceCount(side, "5") / CREW_SPAWNS_PER_TICKET,
  );
  const tankVehicleTickets = ARMOR_CATEGORY_IDS.reduce(
    (sum, categoryId) =>
      sum + Math.floor(resourceCount(side, categoryId) / TANK_SPAWNS_PER_TICKET),
    0,
  );
  const ticketsTanks = Math.min(tankCrewTickets, tankVehicleTickets);
  const pilotTickets = Math.floor(
    resourceCount(side, "2") / PILOT_SPAWNS_PER_TICKET,
  );
  const planeVehicleTickets = PLANE_CATEGORY_IDS.reduce(
    (sum, categoryId) =>
      sum + Math.floor(resourceCount(side, categoryId) / PLANE_SPAWNS_PER_TICKET),
    0,
  );
  const ticketsPlanes = Math.min(pilotTickets, planeVehicleTickets);

  const ticketsTotal = encounter
    ? ticketsInfantry
    : ticketsInfantry + ticketsParatroopers + ticketsRecon + ticketsTanks + ticketsPlanes;
  const enoughTickets = ticketsTotal >= ticketsRequired;
  const enoughInfPara =
    ticketsInfantry + ticketsParatroopers >= ticketsRequired / 2;
  const isFun = enoughInfPara && enoughTickets;
  const missingTickets = Math.max(0, ticketsRequired - ticketsTotal);
  const missingInfantry =
    missingTickets > 0
      ? missingTickets * INFANTRY_SPAWNS_PER_TICKET -
        (resourceCount(side, "1") % INFANTRY_SPAWNS_PER_TICKET)
      : 0;

  return {
    factionTemplateId: side.factionTemplateId,
    ticketsRequired,
    ticketsTotal,
    ticketsInfantry,
    ticketsParatroopers,
    ticketsRecon,
    ticketsTanks,
    ticketsPlanes,
    enoughInfPara,
    enoughTickets,
    isFun,
    missingTickets,
    missingInfantry,
  };
}

function skirmishIsStandard(resources: WarMapFactionResources[]): boolean {
  return resources.some((side) =>
    SKIRMISH_STANDARD_CATEGORY_IDS.some((categoryId) => resourceCount(side, categoryId) > 0),
  );
}

export function evaluateBattleFun(
  resources: WarMapFactionResources[] | undefined,
  kind: "battle" | "skirmish",
): BattleFunStatus {
  const sidesIn = resources ?? [];
  const encounter = kind === "skirmish" && !skirmishIsStandard(sidesIn);
  const ticketsRequired =
    kind === "skirmish"
      ? encounter
        ? 12
        : 18
      : sidesIn.length >= 3
        ? 12
        : 18;
  const sides = sidesIn.map((side) => evaluateFactionFun(side, ticketsRequired, encounter));
  return {
    kind,
    encounter,
    ticketsRequired,
    sides,
    allFun: sides.length > 0 && sides.every((side) => side.isFun),
    anyUnfun: sides.some((side) => !side.isFun),
    unfunFactionIds: sides.filter((side) => !side.isFun).map((side) => side.factionTemplateId),
  };
}

export function funSideSummary(side: FactionFunStatus): string {
  if (side.isFun) {
    return `${side.ticketsTotal}/${side.ticketsRequired} tickets`;
  }
  const bits: string[] = [`${side.ticketsTotal}/${side.ticketsRequired} tickets`];
  if (!side.enoughInfPara) {
    bits.push(
      `inf/para ${side.ticketsInfantry + side.ticketsParatroopers}/${side.ticketsRequired / 2}`,
    );
  }
  return bits.join(" // ");
}
