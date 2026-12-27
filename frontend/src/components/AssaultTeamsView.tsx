import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { PageHeader } from "@/components/PageHeader";
import { SectionTabs } from "@/components/SectionTabs";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import type { Palette } from "@/lib/colors";
import { formatNumber } from "@/lib/format";
import { FACTIONS, factionColor } from "@/lib/stats";
import { cn } from "@/lib/utils";
import {
  getWardata,
  type WardataAssaultTeam,
  type WardataAssaultTeams,
  type WardataRawFields,
} from "@/lib/wardata";

interface AssaultTeamsViewProps {
  palette: Palette;
  embedded?: boolean;
}

type SortMode = "catalogue" | "name" | "vision" | "speed" | "level" | "resupply";

interface AssaultTeamGroup {
  key: string;
  displayName: string;
  description: string;
  branchName: string | null;
  branchDisplayName: string | null;
  deployable: boolean;
  variants: WardataAssaultTeam[];
  representative: WardataAssaultTeam;
  order: number;
  parentKey: string | null;
  counterpartKey: string | null;
  upgradeToKeys: string[];
}

const BRANCH_ORDER = ["rifleman", "recon", "tankcrew", "fighterpilot", "paratrooper"] as const;

const BRANCH_LABELS: Record<string, string> = {
  rifleman: "Infantry",
  recon: "Recon",
  tankcrew: "Armor",
  fighterpilot: "Pilot",
  paratrooper: "Paratrooper",
};

function branchLabel(group: AssaultTeamGroup): string {
  if (!group.branchName) return "Support";
  return BRANCH_LABELS[group.branchName] ?? group.branchDisplayName ?? group.branchName;
}

function colorForFaction(palette: Palette, factionTemplateId: number): string {
  const faction = FACTIONS.find((entry) => entry.templateId === factionTemplateId);
  return faction ? factionColor(palette, faction.key) : palette.neutral;
}

function formatSpeed(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function formatDecimal(value: number, digits = 4): string {
  return value
    .toFixed(digits)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
}

function formatCost(value: number | null | undefined): string {
  return value === null || value === undefined ? "-" : formatNumber(value);
}

function formatSharedStat(values: Array<number | null | undefined>): string {
  const unique = [
    ...new Set(
      values.filter(
        (value): value is number => typeof value === "number" && Number.isFinite(value),
      ),
    ),
  ].sort((left, right) => left - right);
  if (unique.length === 0) return "-";
  if (unique.length === 1) return formatNumber(unique[0]);
  return `${formatNumber(unique[0])}-${formatNumber(unique[unique.length - 1])}`;
}

function maxResupplyWarfund(group: AssaultTeamGroup): number {
  return Math.max(
    0,
    ...group.variants.map((variant) => variant.resupplyPrice?.warfunds ?? 0),
  );
}

function rawFieldEntries(fields: WardataRawFields): Array<[string, string | number | null]> {
  return Object.entries(fields).sort(([left], [right]) => Number(left) - Number(right));
}

function formatRawValue(value: string | number | null): string {
  if (value === null) return "-";
  if (typeof value === "number") {
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));
  }
  return value;
}

function matchesSearch(group: AssaultTeamGroup, query: string): boolean {
  if (!query) return true;
  const haystack = [
    group.displayName,
    group.key,
    group.description,
    group.branchDisplayName ?? "",
    ...group.variants.flatMap((variant) => [
      variant.factionName,
      variant.factionTag,
      ...variant.resources.flatMap((resource) => [
        resource.displayName,
        resource.singularName,
        resource.name,
      ]),
      ...variant.characters.flatMap((character) => [character.displayName, character.name]),
    ]),
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

function buildGroups(catalogue: WardataAssaultTeams): {
  groups: AssaultTeamGroup[];
  groupsByKey: Map<string, AssaultTeamGroup>;
} {
  const teamById = new Map(catalogue.teams.map((team) => [team.id, team]));
  const variantsByName = new Map<string, WardataAssaultTeam[]>();
  for (const team of catalogue.teams) {
    const existing = variantsByName.get(team.name);
    if (existing) existing.push(team);
    else variantsByName.set(team.name, [team]);
  }
  const groups: AssaultTeamGroup[] = [];
  for (const [key, variants] of variantsByName.entries()) {
    const sorted = [...variants].sort(
      (left, right) => left.factionTemplateId - right.factionTemplateId || left.id - right.id,
    );
    const representative = sorted[0];
    if (!representative) continue;
    const parentTeam = representative.upgradeFromId
      ? teamById.get(representative.upgradeFromId)
      : undefined;
    const counterpartTeam = representative.counterpartId
      ? teamById.get(representative.counterpartId)
      : undefined;
    const description =
      sorted.find((variant) => variant.description.trim().length > 0)?.description ?? "";
    groups.push({
      key,
      displayName: representative.displayName,
      description,
      branchName: representative.branchName,
      branchDisplayName: representative.branchDisplayName,
      deployable: representative.deployable,
      variants: sorted,
      representative,
      order: representative.sortOrder,
      parentKey: parentTeam?.name ?? null,
      counterpartKey: counterpartTeam?.name ?? null,
      upgradeToKeys: [],
    });
  }
  const groupsByKey = new Map(groups.map((group) => [group.key, group]));
  for (const group of groups) {
    if (!group.parentKey) continue;
    const parent = groupsByKey.get(group.parentKey);
    if (parent) parent.upgradeToKeys.push(group.key);
  }
  for (const group of groups) {
    group.upgradeToKeys.sort(
      (left, right) =>
        (groupsByKey.get(left)?.order ?? 0) - (groupsByKey.get(right)?.order ?? 0),
    );
  }
  groups.sort(
    (left, right) =>
      Number(right.deployable) - Number(left.deployable) ||
      left.order - right.order ||
      left.displayName.localeCompare(right.displayName),
  );
  return { groups, groupsByKey };
}

function RawFieldsDisclosure({
  variants,
  label,
}: {
  variants: WardataAssaultTeam[];
  label: string;
}) {
  return (
    <details className="border-2 border-[var(--border)] bg-[var(--surface-muted)]">
      <summary className="cursor-pointer px-3 py-2 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
        {label} // {variants.length} faction variant{variants.length === 1 ? "" : "s"}
      </summary>
      <div className="space-y-3 border-t-2 border-[var(--border)] p-3">
        {variants.map((variant) => {
          const entries = rawFieldEntries(variant.rawFields);
          return (
            <div key={variant.id}>
              <div className="mb-1.5 font-mono text-[10px] font-black tracking-[0.05em] text-[var(--text)] uppercase">
                {variant.factionTag} // #{variant.id} // {variant.factionName}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {entries.map(([key, value]) => (
                  <span
                    key={key}
                    className="inline-flex max-w-full items-baseline gap-1 border border-[var(--border)] bg-[var(--surface)] px-1.5 py-1 font-mono text-[10px] leading-tight"
                  >
                    <span className="font-bold text-[var(--text-muted)]">f{key}</span>
                    <span className="break-all text-[var(--text-secondary)]">
                      {formatRawValue(value)}
                    </span>
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}

function CompositionList({
  title,
  rows,
}: {
  title: string;
  rows: Array<{ key: string; label: string; hint: string; count: number }>;
}) {
  return (
    <div className="min-w-0 border-2 border-[var(--border)] bg-[var(--surface)]">
      <div className="border-b-2 border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-secondary)] uppercase">
        {title}
      </div>
      {rows.length === 0 ? (
        <div className="px-3 py-3 font-mono text-[10px] tracking-[0.04em] text-[var(--text-muted)] uppercase">
          None
        </div>
      ) : (
        <ul className="divide-y-2 divide-[var(--border)]">
          {rows.map((row) => (
            <li
              key={row.key}
              className="flex items-center justify-between gap-3 px-3 py-2 text-[12px]"
              title={row.hint}
            >
              <span className="min-w-0">
                <span className="font-medium text-[var(--text)]">{row.label}</span>
                <span className="ml-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                  {row.hint}
                </span>
              </span>
              <span className="shrink-0 font-mono text-[11px] font-black tabular-nums text-[var(--text)]">
                x{formatNumber(row.count)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PricingRatesDisclosure({ variants }: { variants: WardataAssaultTeam[] }) {
  const hasRates = variants.some(
    (variant) => variant.soldierResupplyRate || variant.vehicleResupplyRate,
  );
  if (!hasRates) return null;
  return (
    <details className="border-2 border-[var(--border)] bg-[var(--surface-muted)]">
      <summary className="cursor-pointer px-3 py-2 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
        Server resupply price basis // Pricing table
      </summary>
      <div className="space-y-2 border-t-2 border-[var(--border)] p-3">
        {variants.map((variant) => {
          const soldier = variant.soldierResupplyRate;
          const vehicle = variant.vehicleResupplyRate;
          return (
            <div
              key={variant.id}
              className="font-mono text-[10px] leading-relaxed tracking-[0.02em] text-[var(--text-secondary)]"
            >
              <span className="font-black text-[var(--text)]">{variant.factionTag}:</span>{" "}
              soldier{" "}
              {soldier
                ? `${formatDecimal(soldier.gold)} Gold / ${formatNumber(soldier.warfunds)} WF`
                : "-"}
              {" // "}
              vehicle{" "}
              {vehicle
                ? `${formatDecimal(vehicle.gold)} Gold / ${formatNumber(vehicle.warfunds)} WF`
                : "-"}
            </div>
          );
        })}
      </div>
    </details>
  );
}

function AssaultTeamCard({
  group,
  palette,
  groupsByKey,
}: {
  group: AssaultTeamGroup;
  palette: Palette;
  groupsByKey: Map<string, AssaultTeamGroup>;
}) {
  const rep = group.representative;
  const parent = group.parentKey ? groupsByKey.get(group.parentKey) : undefined;
  const counterpart = group.counterpartKey ? groupsByKey.get(group.counterpartKey) : undefined;
  const children = group.upgradeToKeys
    .map((key) => groupsByKey.get(key))
    .filter((child): child is AssaultTeamGroup => Boolean(child));
  const attackRadius = rep.attackRadius ?? group.variants.find((v) => v.attackRadius !== null)?.attackRadius ?? null;
  const transportRadius = rep.transportRadius ?? group.variants.find((v) => v.transportRadius !== null)?.transportRadius ?? null;
  const personnel = rep.characters.reduce((sum, character) => sum + character.count, 0);
  const stats: Array<{ label: string; value: string }> = [
    { label: "Vision", value: formatNumber(rep.vision) },
    { label: "Level", value: formatNumber(rep.level) },
    { label: "Command points", value: formatNumber(rep.commandPoints) },
    { label: "Speed", value: `x${formatSpeed(rep.speedFactor)}` },
    { label: "Soldiers (S)", value: formatNumber(rep.personnelCount) },
    { label: "Vehicles (V)", value: formatNumber(rep.vehicleCount) },
    {
      label: "Resupply WF",
      value: formatSharedStat(
        group.variants.map((variant) => variant.resupplyPrice?.warfunds),
      ),
    },
    {
      label: "Resupply Gold",
      value: formatSharedStat(group.variants.map((variant) => variant.resupplyPrice?.gold)),
    },
  ];

  return (
    <Card className="flex min-w-0 flex-col overflow-hidden">
      <div className="flex h-1.5 w-full shrink-0" aria-hidden="true">
        {group.variants.map((variant) => (
          <span
            key={variant.id}
            className="h-full flex-1"
            style={{ backgroundColor: colorForFaction(palette, variant.factionTemplateId) }}
          />
        ))}
      </div>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-[15px] sm:text-[17px]">{group.displayName}</CardTitle>
            <div className="mt-1 font-mono text-[10px] tracking-[0.04em] text-[var(--text-muted)]">
              {group.key} //{" "}
              {group.variants
                .map((variant) => `${variant.factionTag} #${variant.id}`)
                .join(" / ")}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-[3px] font-mono text-[10px] leading-none font-bold tracking-[0.06em] text-[var(--text)] uppercase">
              {branchLabel(group)}
            </span>
            {group.variants.some((variant) => variant.attackRadius !== null) ? (
              <span className="inline-flex items-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-[3px] font-mono text-[10px] leading-none font-bold tracking-[0.06em] text-[var(--text)] uppercase">
                Air unit
              </span>
            ) : null}
          </div>
        </div>
        <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {group.description || "No localized description in the game text files."}
        </p>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <div className="grid grid-cols-2 gap-px border-2 border-[var(--border-hard)] bg-[var(--border-hard)] sm:grid-cols-4">
          {stats.map((stat) => (
            <div key={stat.label} className="min-w-0 bg-[var(--surface-muted)] px-3 py-2.5">
              <div className="font-mono text-[9px] leading-tight font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
                {stat.label}
              </div>
              <div className="mt-1 font-mono text-[12px] font-black tabular-nums text-[var(--text)]">
                {stat.value}
              </div>
            </div>
          ))}
        </div>

        {attackRadius !== null || transportRadius !== null ? (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-2 border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 font-mono text-[10px] tracking-[0.04em] uppercase">
            {attackRadius !== null ? (
              <span>
                <span className="font-bold text-[var(--text-muted)]">Attack radius:</span>{" "}
                <span className="font-black tabular-nums text-[var(--text)]">
                  {formatNumber(attackRadius)}
                </span>
              </span>
            ) : null}
            {transportRadius !== null ? (
              <span>
                <span className="font-bold text-[var(--text-muted)]">Transport radius:</span>{" "}
                <span className="font-black tabular-nums text-[var(--text)]">
                  {formatNumber(transportRadius)}
                </span>
              </span>
            ) : null}
          </div>
        ) : null}

        <div className="min-w-0 border-2 border-[var(--border)] bg-[var(--surface)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2">
            <span className="font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-secondary)] uppercase">
              Faction prices and bonuses // server Pricing table
            </span>
            <span className="font-mono text-[9px] tracking-[0.04em] text-[var(--text-muted)] uppercase">
              Base prices before discounts / penalties
            </span>
          </div>
          <TableWrap>
            <Table>
              <THead>
                <TR>
                  <TH>Faction</TH>
                  <TH>Buy WF</TH>
                  <TH>Buy Gold</TH>
                  <TH>Resupply WF</TH>
                  <TH>Resupply Gold</TH>
                  <TH>Victory WF</TH>
                  <TH>Particip. WF</TH>
                </TR>
              </THead>
              <TBody>
                {group.variants.map((variant) => {
                  const accent = colorForFaction(palette, variant.factionTemplateId);
                  return (
                    <TR key={variant.id}>
                      <TD>
                        <span
                          className="inline-flex items-center gap-1 font-mono text-[10px] font-black uppercase"
                          style={{ color: accent }}
                        >
                          {variant.factionTag}
                        </span>
                        <span className="ml-1.5 font-mono text-[9px] text-[var(--text-muted)]">
                          #{variant.id}
                        </span>
                      </TD>
                      <TD className="font-mono tabular-nums">
                        {formatCost(variant.buyPrice?.warfunds)}
                      </TD>
                      <TD className="font-mono tabular-nums">
                        {formatCost(variant.buyPrice?.gold)}
                      </TD>
                      <TD className="font-mono font-black tabular-nums">
                        {formatCost(variant.resupplyPrice?.warfunds)}
                      </TD>
                      <TD className="font-mono font-black tabular-nums">
                        {formatCost(variant.resupplyPrice?.gold)}
                      </TD>
                      <TD className="font-mono tabular-nums">
                        {variant.victoryWarfundBonus > 0
                          ? `+${formatNumber(variant.victoryWarfundBonus)}`
                          : "-"}
                      </TD>
                      <TD className="font-mono tabular-nums">
                        {variant.participationWarfundBonus > 0
                          ? `+${formatNumber(variant.participationWarfundBonus)}`
                          : "-"}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </TableWrap>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <CompositionList
            title={`Personnel // ${personnel} spawn slots`}
            rows={rep.characters.map((character) => ({
              key: `${character.characterTemplateId}-${character.name}`,
              label: character.displayName,
              hint: `${character.name} #${character.characterTemplateId}`,
              count: character.count,
            }))}
          />
          <CompositionList
            title="Army resources"
            rows={rep.resources.map((resource) => ({
              key: `${resource.categoryId}-${resource.name}`,
              label: resource.count === 1 ? resource.singularName : resource.displayName,
              hint: `${resource.name} #${resource.categoryId}`,
              count: resource.count,
            }))}
          />
        </div>

        <div className="grid gap-2 border-2 border-[var(--border)] bg-[var(--surface-muted)] p-3 font-mono text-[10px] leading-relaxed tracking-[0.03em] uppercase sm:grid-cols-2">
          <div>
            <span className="font-black text-[var(--text-muted)]">Upgrade from: </span>
            <span className="text-[var(--text-secondary)]">
              {parent ? `${parent.displayName} (${parent.key})` : "None"}
            </span>
          </div>
          <div>
            <span className="font-black text-[var(--text-muted)]">Upgrades to: </span>
            <span className="text-[var(--text-secondary)]">
              {children.length > 0
                ? children.map((child) => `${child.displayName} (${child.key})`).join(", ")
                : "None"}
            </span>
          </div>
          <div>
            <span className="font-black text-[var(--text-muted)]">Air / ground pair: </span>
            <span className="text-[var(--text-secondary)]">
              {counterpart ? `${counterpart.displayName} (${counterpart.key})` : "None"}
            </span>
          </div>
          <div>
            <span className="font-black text-[var(--text-muted)]">Pool class: </span>
            <span className="text-[var(--text-secondary)]">
              {group.branchName
                ? `${branchLabel(group)} (${group.branchDisplayName ?? group.branchName})`
                : "Support"}
            </span>
          </div>
        </div>

        <PricingRatesDisclosure variants={group.variants} />
        <RawFieldsDisclosure
          variants={group.variants}
          label="WarDatabase commandnodetemplate fields"
        />
      </CardContent>
    </Card>
  );
}

function SupportNodeCard({
  group,
  palette,
}: {
  group: AssaultTeamGroup;
  palette: Palette;
}) {
  return (
    <Card className="min-w-0 overflow-hidden">
      <div className="flex h-1.5 w-full" aria-hidden="true">
        {group.variants.map((variant) => (
          <span
            key={variant.id}
            className="h-full flex-1"
            style={{ backgroundColor: colorForFaction(palette, variant.factionTemplateId) }}
          />
        ))}
      </div>
      <CardHeader className="py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>{group.displayName}</CardTitle>
            <div className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
              {group.key} //{" "}
              {group.variants
                .map((variant) => `${variant.factionTag} #${variant.id}`)
                .join(" / ")}
            </div>
          </div>
          <span className="brut-tag-muted">Support node</span>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 p-3">
        <div className="font-mono text-[10px] tracking-[0.04em] text-[var(--text-secondary)] uppercase">
          Command points {formatNumber(group.representative.commandPoints)} // level{" "}
          {formatNumber(group.representative.level)}
        </div>
        <RawFieldsDisclosure variants={group.variants} label="Command node fields" />
      </CardContent>
    </Card>
  );
}

export function AssaultTeamsView({ palette, embedded = false }: AssaultTeamsViewProps) {
  const catalogue = getWardata().assaultTeams;
  const [branchFilter, setBranchFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("catalogue");

  const { groups, groupsByKey } = useMemo(() => buildGroups(catalogue), [catalogue]);
  const deployableGroups = useMemo(() => groups.filter((group) => group.deployable), [groups]);
  const supportGroups = useMemo(() => groups.filter((group) => !group.deployable), [groups]);
  const deployableVariantCount = deployableGroups.reduce(
    (sum, group) => sum + group.variants.length,
    0,
  );
  const supportVariantCount = supportGroups.reduce(
    (sum, group) => sum + group.variants.length,
    0,
  );

  const branchOptions = useMemo(() => {
    const present = new Set(deployableGroups.map((group) => group.branchName).filter(Boolean));
    const ordered = BRANCH_ORDER.filter((branch) => present.has(branch));
    return [
      { value: "all", label: `All branches (${deployableGroups.length})` },
      ...ordered.map((branch) => {
        const count = deployableGroups.filter((group) => group.branchName === branch).length;
        return { value: branch, label: `${BRANCH_LABELS[branch] ?? branch} (${count})` };
      }),
    ];
  }, [deployableGroups]);

  const filteredGroups = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = deployableGroups.filter(
      (group) =>
        (branchFilter === "all" || group.branchName === branchFilter) &&
        matchesSearch(group, query),
    );
    const sorted = [...filtered];
    sorted.sort((left, right) => {
      if (sortMode === "name") {
        return left.displayName.localeCompare(right.displayName);
      }
      if (sortMode === "vision") {
        return (
          right.representative.vision - left.representative.vision ||
          left.displayName.localeCompare(right.displayName)
        );
      }
      if (sortMode === "speed") {
        return (
          right.representative.speedFactor - left.representative.speedFactor ||
          left.displayName.localeCompare(right.displayName)
        );
      }
      if (sortMode === "level") {
        return (
          right.representative.level - left.representative.level ||
          left.displayName.localeCompare(right.displayName)
        );
      }
      if (sortMode === "resupply") {
        return (
          maxResupplyWarfund(right) - maxResupplyWarfund(left) ||
          left.displayName.localeCompare(right.displayName)
        );
      }
      return (
        left.order - right.order || left.displayName.localeCompare(right.displayName)
      );
    });
    return sorted;
  }, [branchFilter, deployableGroups, search, sortMode]);

  return (
    <div className={cn("space-y-4 sm:space-y-5", !embedded && "hng-page")}>
      {!embedded ? (
        <PageHeader
          eyebrow="War Database // Assault team catalogue"
          title="Assault Teams"
          description="Every assault-team type from the game's WarDatabase, grouped across all factions: level, speed, vision, command points, attack/transport radius, server Warfund and Gold buy/resupply costs, victory and participation bonuses, personnel and vehicle counts, composition, upgrade links, and raw template fields."
        />
      ) : null}

      <Alert>
        <span className="font-black">GAME FILES // WAR DATABASE + PRICING</span>
        <span className="ml-2 font-medium normal-case tracking-normal">
          Stats, composition, vision, names, descriptions, and prices come directly from the
          game's WarDatabase and Pricing tables plus the game text files. Buy and resupply
          figures are the server's base Gold/Warfund prices before active discounts or faction
          war-streak penalties.
        </span>
      </Alert>

      <StatGrid className="grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Assault team types"
          value={String(deployableGroups.length)}
          sublabel="Shared across all factions"
          markColor={palette.accent}
        />
        <StatCard
          label="Faction templates"
          value={String(deployableVariantCount)}
          sublabel={`${deployableGroups.length} types x ${catalogue.factions.length} factions`}
          markColor={palette.success}
        />
        <StatCard
          label="Support node types"
          value={String(supportGroups.length)}
          sublabel={`${supportVariantCount} faction templates`}
          markColor={palette.warning}
        />
        <StatCard
          label="Resource categories"
          value={String(catalogue.resourceCategories.length)}
          sublabel="Personnel and equipment"
          markColor={palette.neutral}
        />
      </StatGrid>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Catalogue filters</CardTitle>
            <span className="brut-tag-muted">
              {filteredGroups.length} / {deployableGroups.length} types
            </span>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <SectionTabs
            value={branchFilter}
            options={branchOptions}
            onChange={setBranchFilter}
            ariaLabel="Branch"
          />
          <div className="grid gap-2 sm:grid-cols-[1fr_240px]">
            <div className="relative min-w-0">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search teams, resources, or descriptions..."
                aria-label="Search assault teams"
                className="pl-8"
              />
            </div>
            <Select
              value={sortMode}
              onChange={(event) => setSortMode(event.target.value as SortMode)}
              aria-label="Sort assault teams"
            >
              <option value="catalogue">Sort: Catalogue order</option>
              <option value="name">Sort: Name</option>
              <option value="vision">Sort: Vision</option>
              <option value="speed">Sort: Speed</option>
              <option value="level">Sort: Level</option>
              <option value="resupply">Sort: Resupply cost (WF)</option>
            </Select>
          </div>
        </CardContent>
      </Card>

      {filteredGroups.length > 0 ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {filteredGroups.map((group) => (
            <AssaultTeamCard
              key={group.key}
              group={group}
              palette={palette}
              groupsByKey={groupsByKey}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          title="No assault teams match"
          description={cn(
            "Try a different branch or search term.",
            search ? ` Current search: "${search}".` : "",
          )}
        />
      )}

      {supportGroups.length > 0 ? (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Command and support nodes</CardTitle>
              <span className="brut-tag-muted">
                {supportGroups.length} non-deployable types // {supportVariantCount} templates
              </span>
            </div>
          </CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-3">
            {supportGroups.map((group) => (
              <SupportNodeCard key={group.key} group={group} palette={palette} />
            ))}
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Assault team progression levels</CardTitle>
              <span className="brut-tag-muted">AssaultTeamLevel + Pricing</span>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <TableWrap>
              <Table>
                <THead>
                  <TR>
                    <TH>Level</TH>
                    <TH>XP required</TH>
                    <TH>Instant buy Gold</TH>
                    <TH>Instant buy WF</TH>
                  </TR>
                </THead>
                <TBody>
                  {catalogue.levels.map((level) => (
                    <TR key={level.id}>
                      <TD className="font-mono font-black">{level.level}</TD>
                      <TD className="font-mono tabular-nums">
                        {formatNumber(level.xpRequired)}
                      </TD>
                      <TD className="font-mono tabular-nums">
                        {formatCost(level.buyPrice?.gold)}
                      </TD>
                      <TD className="font-mono tabular-nums">
                        {formatCost(level.buyPrice?.warfunds)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Army resource categories</CardTitle>
              <span className="brut-tag-muted">
                {catalogue.resourceCategories.length} categories
              </span>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <TableWrap>
              <Table>
                <THead>
                  <TR>
                    <TH>ID</TH>
                    <TH>Internal key</TH>
                    <TH>Class</TH>
                    <TH>Singular</TH>
                    <TH>Plural</TH>
                  </TR>
                </THead>
                <TBody>
                  {catalogue.resourceCategories.map((category) => (
                    <TR key={category.id}>
                      <TD className="font-mono font-black">{category.id}</TD>
                      <TD className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {category.name}
                      </TD>
                      <TD className="font-mono text-[10px] uppercase">
                        {category.personnel ? "Personnel" : "Equipment"}
                      </TD>
                      <TD>{category.singularName}</TD>
                      <TD>{category.displayName}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
