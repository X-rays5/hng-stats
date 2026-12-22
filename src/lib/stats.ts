import type { HistoryRow } from "@/lib/api";
import type { Palette } from "@/lib/colors";

export type FactionKey = "us" | "de" | "su";

export const FACTIONS: { key: FactionKey; templateId: number; label: string; short: string }[] = [
  { key: "us", templateId: 1, label: "United States", short: "US" },
  { key: "de", templateId: 2, label: "Germany", short: "DE" },
  { key: "su", templateId: 3, label: "Soviet Union", short: "SU" },
];

export const ARMY_RESOURCE_LABELS: Record<string, string> = {
  "1": "Infantry",
  "2": "Fighter pilot",
  "3": "Heavy fighter",
  "4": "Paratrooper",
  "5": "Tank crew",
  "6": "Recon",
  "7": "Medium armor",
  "8": "Tank destroyer",
  "9": "APC",
  "10": "Transport plane",
  "11": "Motorcycle",
  "12": "Light armor",
  "13": "General",
  "15": "Terrain vehicle",
  "16": "Armored car",
  "17": "Heavy armor",
  "18": "Heavy tank destroyer",
  "20": "Fighter plane",
  "21": "Recon plane",
};

export function factionColor(palette: Palette, key: FactionKey): string {
  if (key === "us") return palette.us;
  if (key === "de") return palette.de;
  return palette.su;
}

export function factionField(key: FactionKey, suffix: string): string {
  return `${key}${suffix}`;
}

export function round1(value: number | null | undefined): number | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return Math.round(value * 10) / 10;
}

export function sharePct(part: number | null | undefined, total: number | null | undefined): number | null {
  if (part === null || part === undefined || total === null || total === undefined || total <= 0) return null;
  return round1((part / total) * 100);
}

export function sumNullable(values: Array<number | null | undefined>): number | null {
  let any = false;
  let total = 0;
  for (const value of values) {
    if (value === null || value === undefined || Number.isNaN(value)) continue;
    any = true;
    total += value;
  }
  return any ? total : null;
}

function rowNumber(row: HistoryRow, key: string): number | null {
  const value = row[key];
  return typeof value === "number" && !Number.isNaN(value) ? value : null;
}

function rowShare(row: HistoryRow, partKey: string, totalKeys: string[]): number | null {
  const part = rowNumber(row, partKey);
  const total = sumNullable(totalKeys.map((key) => rowNumber(row, key)));
  return sharePct(part, total);
}

export function deriveHistoryRow(row: HistoryRow): HistoryRow {
  const derived: Record<string, number | null> = {};
  const participants = ["usWarPlayers", "deWarPlayers", "suWarPlayers"];
  const victory = ["usVictoryPoints", "deVictoryPoints", "suVictoryPoints"];
  const battlefields = ["usBattlefields", "deBattlefields", "suBattlefields"];

  for (const key of ["us", "de", "su"] as const) {
    const cp = sumNullable([
      rowNumber(row, `${key}CpInfantry`),
      rowNumber(row, `${key}CpArmor`),
      rowNumber(row, `${key}CpAir`),
    ]);
    derived[`${key}CpTotal`] = cp;
    derived[`${key}Casualties`] = sumNullable([
      rowNumber(row, `${key}InfantryLost`),
      rowNumber(row, `${key}VehiclesLost`),
      rowNumber(row, `${key}TanksLost`),
      rowNumber(row, `${key}PlanesLost`),
    ]);
    derived[`${key}WarShare`] = rowShare(row, `${key}WarPlayers`, participants);
    derived[`${key}VpShare`] = rowShare(row, `${key}VictoryPoints`, victory);
    derived[`${key}BfShare`] = rowShare(row, `${key}Battlefields`, battlefields);
  }

  const free = rowNumber(row, "actionCapacityFree");
  const busy = rowNumber(row, "actionCapacityBusy");
  const reserved = rowNumber(row, "actionCapacityReserved");
  const capacity = sumNullable([free, busy, reserved]);
  derived.actionUtilizationPct = busy !== null && capacity !== null && capacity > 0 ? round1((busy / capacity) * 100) : null;

  derived.autoOpenTotal = sumNullable([
    rowNumber(row, "autoOpenTraining"),
    rowNumber(row, "autoOpenCaptureInfantry"),
    rowNumber(row, "autoOpenCaptureTanks"),
    rowNumber(row, "autoOpenCaptureCombined"),
    rowNumber(row, "autoOpenAssaultSmall"),
    rowNumber(row, "autoOpenAssault"),
  ]);
  derived.autoRunningTotal = sumNullable([
    rowNumber(row, "autoRunningTraining"),
    rowNumber(row, "autoRunningCaptureInfantry"),
    rowNumber(row, "autoRunningCaptureTanks"),
    rowNumber(row, "autoRunningCaptureCombined"),
    rowNumber(row, "autoRunningAssaultSmall"),
    rowNumber(row, "autoRunningAssault"),
  ]);

  return { ...row, ...derived };
}
