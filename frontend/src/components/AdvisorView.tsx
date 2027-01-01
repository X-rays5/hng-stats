import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Ban,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Eye,
  Plane,
  Shield,
  Target,
  Trash2,
} from "lucide-react";
import { DataErrorState } from "@/components/DataErrorState";
import { LoadingPanel } from "@/components/LoadingPanel";
import { PageHeader } from "@/components/PageHeader";
import { SectionTabs } from "@/components/SectionTabs";
import { StatusBanner } from "@/components/StatusBanner";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { MetricTile } from "@/components/ui/metric-tile";
import { CopyButton } from "@/components/ui/copy-button";
import { Select } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  ADVISOR_FOCUSES,
  ADVISOR_ROLES,
  ADVISOR_UNIT_TYPES,
  BUCKET_LABELS,
  POOL_CLASS_LABELS,
  VETERAN_WARFUND_MULTIPLIER,
  POOL_CLASS_ORDER,
  advisorCommitmentLiveInfo,
  advisorScoreWeights,
  buildAdvisorCandidates,
  buildAllocationPlan,
  createAdvisorCommitment,
  defaultUnitTypeForRole,
  poolClassForUnitType,
  resolveUnitType,
  unitCounterHighlights,
  unitEconomicsFor,
  unitTypesForRole,
  type AdvisorAllocationPlan,
  type AdvisorAllocationRow,
  type AdvisorCandidate,
  type AdvisorDeploymentCommitment,
  type AdvisorEngagementMode,
  type AdvisorFocus,
  type AdvisorPoolClass,
  type AdvisorRole,
  type AdvisorUnitType,
  type ResourceBucket,
  type ResourceLedgerRow,
  type SideLedger,
} from "@/lib/advisor";
import type { Snapshot } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { formatNumber } from "@/lib/format";
import { FACTIONS } from "@/lib/stats";
import { cn } from "@/lib/utils";
import { BATTLEFIELDS_BY_ID, buildSkirmishRows, factionColor, factionLabel } from "@/lib/warMap";

interface AdvisorViewProps {
  latest: Snapshot | null | undefined;
  latestError: string | null | undefined;
  latestLoading: boolean;
  palette: Palette;
}

const ROLE_ICONS: Record<AdvisorRole, typeof Crosshair> = {
  infantry: Crosshair,
  recon: Eye,
  armor: Shield,
  air: Plane,
};

const POOL_CLASS_ICONS: Record<AdvisorPoolClass, typeof Crosshair> = {
  infantry: Crosshair,
  recon: Eye,
  armor: Shield,
  pilot: Plane,
  paratrooper: Target,
};

const STATUS_COLORS: Record<
  AdvisorCandidate["status"],
  { background: string; color: string; border: string; label: string }
> = {
  running: {
    background: "var(--live-tint)",
    color: "var(--live)",
    border: "var(--live)",
    label: "BATTLE RUNNING",
  },
  starting: {
    background: "var(--starting-tint)",
    color: "var(--starting)",
    border: "var(--starting)",
    label: "BATTLE STARTING",
  },
  skirmish: {
    background: "var(--skirmish-tint)",
    color: "var(--skirmish)",
    border: "var(--skirmish)",
    label: "SKIRMISH",
  },
};

const TAG_DESCRIPTIONS: Record<string, string> = {
  RUNNING: "Action server is live with players in this battle.",
  SKIRMISH: "Supply-line skirmish between two battlefields.",
  "MATERIAL EDGE":
    "Friendly remaining resource WF value is at least 20% higher than the enemy's in this engagement.",
  UNDERDOG:
    "Friendly remaining resource WF value is at least 20% lower than the enemy's in this engagement. You are the underdog on remaining material.",
  "ARMOR-HEAVY": "Enemy armor resources are at least 45% of the enemy's remaining WF value.",
  "AIR PRESENT": "Enemy air resources are at least 15% of the enemy's remaining WF value.",
  "LOW INFANTRY POOL": "8 or fewer friendly infantry ATs are already in this mission.",
  "HEAVY INFANTRY POOL": "25 or more friendly infantry ATs are already in this mission.",
  "P COVERS RESUPPLY":
    "Estimated AT consumption is 100% (full bonus eligibility) and the flat participation bonus p (x1.75 if Veteran) is at least full resupply cost D before kill bounties (p eligibility not documented).",
  "LOW FRIENDLY RESOURCES":
    "Running or starting battle where your faction's remaining WF value is critically low (<=10,000 WF or <=25% of enemy WF), so the battle-state penalty is softened to 0.95x for emergency reinforcement.",
  "NEGATIVE NET":
    "Expected gross WF does not cover the auto-estimated resupply investment (estimated AT consumption x full resupply D).",
  DEFENDING:
    "Your faction owns this battlefield or line, so the win model gets a +20% defending adjustment.",
  ATTACKING:
    "The enemy owns this battlefield or line, so the win model gets a -20% attacking adjustment.",
  "TOP PICK": "Highest overall advisor score for the current faction, unit tier, and filters.",
};

const ENGAGEMENT_MODES: Array<{ value: AdvisorEngagementMode; label: string }> = [
  { value: "all", label: "All" },
  { value: "battle", label: "Battles" },
  { value: "skirmish", label: "Skirmishes" },
];

const DEPLOY_PRESETS = [1, 5, 10, 30];
const ADVISOR_STORAGE_KEY = "hng-stats-advisor-settings";
const ADVISOR_COMMITMENTS_STORAGE_KEY = "hng-stats-advisor-commitments";
const ADVISOR_LINE_EXCLUSIONS_STORAGE_KEY = "hng-stats-advisor-line-exclusions";
const ADVISOR_EXCLUDED_BATTLES_STORAGE_KEY = "hng-stats-advisor-excluded-battles";
type AdvisorLineExclusions = Record<string, string[]>;

type AdvisorSection = "board" | "commitments" | "manual";
const ADVISOR_FOCUS: AdvisorFocus = "warfounds";

const ADVISOR_SECTIONS: Array<{ value: AdvisorSection; label: string }> = [
  { value: "board", label: "Assault Board" },
  { value: "commitments", label: "Commitments" },
  { value: "manual", label: "Field Manual" },
];

function isAdvisorSection(value: string): value is AdvisorSection {
  return ADVISOR_SECTIONS.some((section) => section.value === value);
}

function advisorSectionFromLocation(): AdvisorSection {
  if (typeof window === "undefined") return "board";
  const segments = window.location.pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (segments[0]?.toLowerCase() === "advisor" && segments[1]) {
    const candidate = segments[1].toLowerCase();
    if (isAdvisorSection(candidate)) return candidate;
  }
  return "board";
}

interface StoredAdvisorSettings {
  factionId: number;
  role: AdvisorRole;
  unitTypeId: string;
  opponentFactionId: number;
  mode: AdvisorEngagementMode;
  deployCount: number;
  veteran: boolean;
}

function readStoredAdvisorSettings(): Partial<StoredAdvisorSettings> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(ADVISOR_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<StoredAdvisorSettings> = {};
    if (parsed.factionId === 1 || parsed.factionId === 2 || parsed.factionId === 3) {
      out.factionId = parsed.factionId;
    }
    if (
      typeof parsed.role === "string" &&
      ADVISOR_ROLES.some((entry) => entry.value === parsed.role)
    ) {
      const storedRole = parsed.role as AdvisorRole;
      out.role = storedRole;
      if (typeof parsed.unitTypeId === "string") {
        out.unitTypeId = resolveUnitType(storedRole, parsed.unitTypeId).id;
      }
    }
    if (
      typeof parsed.opponentFactionId === "number" &&
      [0, 1, 2, 3].includes(parsed.opponentFactionId)
    ) {
      out.opponentFactionId = parsed.opponentFactionId;
    }
    if (parsed.mode === "all" || parsed.mode === "battle" || parsed.mode === "skirmish") {
      out.mode = parsed.mode;
    }
    if (typeof parsed.deployCount === "number" && Number.isFinite(parsed.deployCount)) {
      out.deployCount = Math.min(999, Math.max(1, Math.round(parsed.deployCount)));
    }
    if (typeof parsed.veteran === "boolean") {
      out.veteran = parsed.veteran;
    }
    return out;
  } catch {
    return {};
  }
}

function readStoredCommitments(): AdvisorDeploymentCommitment[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(ADVISOR_COMMITMENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const byKey = new Map<string, AdvisorDeploymentCommitment>();
    const addAt = (
      factionTemplateId: number,
      candidateId: string,
      title: string,
      unitTypeId: string,
      requested: number,
      atCount: number,
      warId: unknown,
      createdAt: number,
      updatedAt: number,
    ) => {
      if (!ADVISOR_UNIT_TYPES.some((unit) => unit.id === unitTypeId)) return;
      const normalizedWarId =
        typeof warId === "string" && warId.length > 0 ? warId.slice(0, 200) : "live";
      const key = `${factionTemplateId}:${normalizedWarId}:${candidateId}`;
      let commitment = byKey.get(key);
      if (!commitment) {
        commitment = {
          key,
          factionTemplateId,
          candidateId,
          title,
          ats: [],
          warId: normalizedWarId,
          createdAt,
          updatedAt,
        };
        byKey.set(key, commitment);
      }
      const existing = commitment.ats.find((at) => at.unitTypeId === unitTypeId);
      if (existing) {
        existing.requested = Math.min(999, existing.requested + requested);
        existing.atCount = Math.max(existing.atCount, atCount);
      } else {
        commitment.ats.push({ unitTypeId, requested, atCount });
      }
      commitment.updatedAt = Math.max(commitment.updatedAt, updatedAt);
    };
    for (const entry of parsed.slice(0, 100)) {
      if (!entry || typeof entry !== "object") continue;
      const value = entry as Record<string, unknown>;
      if (
        value.factionTemplateId !== 1 &&
        value.factionTemplateId !== 2 &&
        value.factionTemplateId !== 3
      ) {
        continue;
      }
      if (typeof value.candidateId !== "string" || value.candidateId.length === 0) continue;
      if (value.candidateId.length > 300) continue;
      if (typeof value.title !== "string" || value.title.length === 0) continue;
      const title = value.title.slice(0, 240);
      const createdAt =
        typeof value.createdAt === "number" && Number.isFinite(value.createdAt)
          ? value.createdAt
          : Date.now();
      const updatedAt =
        typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt)
          ? value.updatedAt
          : createdAt;
      if (Array.isArray(value.ats)) {
        for (const rawAt of value.ats.slice(0, 50)) {
          if (!rawAt || typeof rawAt !== "object") continue;
          const at = rawAt as Record<string, unknown>;
          if (typeof at.unitTypeId !== "string") continue;
          const requestedValue =
            typeof at.requested === "number" && Number.isFinite(at.requested) ? at.requested : 1;
          const requested = Math.min(999, Math.max(1, Math.round(requestedValue)));
          const atCount =
            typeof at.atCount === "number" && Number.isFinite(at.atCount)
              ? Math.min(999, Math.max(0, Math.round(at.atCount)))
              : 0;
          addAt(
            value.factionTemplateId,
            value.candidateId,
            title,
            at.unitTypeId,
            requested,
            atCount,
            value.warId,
            createdAt,
            updatedAt,
          );
        }
      } else if (typeof value.unitTypeId === "string") {
        const requestedValue =
          typeof value.requested === "number" && Number.isFinite(value.requested)
            ? value.requested
            : 1;
        const requested = Math.min(999, Math.max(1, Math.round(requestedValue)));
        const rawAtCount =
          typeof value.atCount === "number"
            ? value.atCount
            : typeof value.manualObservedCount === "number"
              ? value.manualObservedCount
              : typeof value.observed === "number"
                ? value.observed
                : 0;
        const atCount = Number.isFinite(rawAtCount)
          ? Math.min(999, Math.max(0, Math.round(rawAtCount)))
          : 0;
        addAt(
          value.factionTemplateId,
          value.candidateId,
          title,
          value.unitTypeId,
          requested,
          atCount,
          value.warId,
          createdAt,
          updatedAt,
        );
      }
    }
    return [...byKey.values()];
  } catch {
    return [];
  }
}

function readStoredLineExclusions(): AdvisorLineExclusions {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(ADVISOR_LINE_EXCLUSIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: AdvisorLineExclusions = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>).slice(0, 500)) {
      if (!Array.isArray(value)) continue;
      if (key.length > 400) continue;
      const ids = value.filter(
        (entry): entry is string =>
          typeof entry === "string" && entry.length > 0 && entry.length <= 120,
      );
      if (ids.length > 0) out[key] = [...new Set(ids)].slice(0, 50);
    }
    return out;
  } catch {
    return {};
  }
}

function readStoredExcludedBattles(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(ADVISOR_EXCLUDED_BATTLES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed
          .filter(
            (entry): entry is string =>
              typeof entry === "string" && entry.length > 0 && entry.length <= 300,
          )
          .slice(0, 500),
      ),
    ];
  } catch {
    return [];
  }
}

function formatSignedNumber(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${formatNumber(rounded)}`;
}

function formatSignedPctValue(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return `${value > 0 ? "+" : ""}${Math.round(value)}%`;
}

function formatSignedDecimal(value: number, digits = 2): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;
}

function formatWarfunds(value: number): string {
  if (!Number.isFinite(value)) return "-";
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 100_000) return `${(value / 1_000).toFixed(0)}K`;
  return formatNumber(value);
}

function formatSignedPct(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

function formatMinutes(minutes: number): string {
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded}m`;
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function bucketCount(ledger: SideLedger, bucket: ResourceBucket): number {
  return ledger.bucketTotals[bucket].count;
}

function mergeLedgerRows(
  friendly: SideLedger,
  enemy: SideLedger,
): Array<{
  id: string;
  label: string;
  bucket: ResourceBucket;
  warfundValue: number;
  friendlyCount: number;
  enemyCount: number;
  enemyValue: number;
  counterWeight: number;
  weightedEnemyValue: number;
}> {
  const map = new Map<
    string,
    {
      id: string;
      label: string;
      bucket: ResourceBucket;
      warfundValue: number;
      friendlyCount: number;
      enemyCount: number;
      enemyValue: number;
      counterWeight: number;
      weightedEnemyValue: number;
    }
  >();
  const ensure = (row: ResourceLedgerRow) => {
    let entry = map.get(row.id);
    if (!entry) {
      entry = {
        id: row.id,
        label: row.label,
        bucket: row.bucket,
        warfundValue: row.warfundValue,
        friendlyCount: 0,
        enemyCount: 0,
        enemyValue: 0,
        counterWeight: row.counterWeight,
        weightedEnemyValue: 0,
      };
      map.set(row.id, entry);
    }
    return entry;
  };
  for (const row of friendly.resources) {
    const entry = ensure(row);
    entry.friendlyCount += row.count;
  }
  for (const row of enemy.resources) {
    const entry = ensure(row);
    entry.enemyCount += row.count;
    entry.enemyValue += row.totalWarfundValue;
    entry.weightedEnemyValue += row.weightedWarfundValue;
  }
  return [...map.values()].sort(
    (a, b) =>
      b.weightedEnemyValue - a.weightedEnemyValue ||
      b.enemyValue - a.enemyValue ||
      a.label.localeCompare(b.label),
  );
}

type OpsTagTone = "solid" | "muted" | "cyan" | "yellow" | "outline" | "surface";

function OpsTag({
  children,
  tone = "muted",
  title,
  className,
}: {
  children: ReactNode;
  tone?: OpsTagTone;
  title?: string;
  className?: string;
}) {
  const tones: Record<OpsTagTone, string> = {
    solid: "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]",
    muted: "border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]",
    cyan: "border-[var(--live)]/60 bg-[var(--live-tint)] text-[var(--live)]",
    yellow: "border-[var(--skirmish)]/60 bg-[var(--skirmish-tint)] text-[var(--skirmish)]",
    outline: "border-[var(--border-hard)] bg-[var(--surface)] text-[var(--text)]",
    surface: "border-[var(--border-hard)] bg-[var(--surface-muted)] text-[var(--text)]",
  };
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center whitespace-nowrap border px-2 py-1 font-mono text-[10px] font-bold uppercase leading-none tracking-[0.04em]",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

function DetailRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[12px] leading-snug text-[var(--text-secondary)]">{label}</span>
      <span
        className={cn(
          "text-right font-mono text-[12px] tabular-nums text-[var(--text)]",
          strong ? "font-black" : "font-bold",
        )}
      >
        {value}
      </span>
    </div>
  );
}

function DetailPanel({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("border-2 border-[var(--border-hard)] bg-[var(--surface)]", className)}>
      <h3 className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5 font-mono text-[10px] font-black uppercase tracking-[0.08em] text-[var(--text)]">
        {title}
      </h3>
      <div className="space-y-1.5 p-4">{children}</div>
    </div>
  );
}

function ScoreBar({ value }: { value: number }) {
  return (
    <div className="h-1.5 w-full border border-[var(--border-hard)] bg-[var(--surface-muted)]">
      <div
        className="hng-bar-grow h-full bg-[var(--accent)]"
        style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </div>
  );
}

function Panel({
  title,
  meta,
  children,
  className,
  bodyClassName,
}: {
  title: string;
  meta?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <div
      className={cn(
        "border-2 border-[var(--border-hard)] bg-[var(--surface)] shadow-[4px_4px_0_var(--shadow-hard)]",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-3.5 sm:px-5">
        <h2 className="font-sans text-[14px] font-black uppercase tracking-[-0.01em] text-[var(--text)] sm:text-[15px]">
          {title}
        </h2>
        {meta ? <div className="flex flex-wrap items-center gap-2">{meta}</div> : null}
      </div>
      <div className={bodyClassName}>{children}</div>
    </div>
  );
}

function ControlGroup({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-black uppercase tracking-[0.08em] text-[var(--text-secondary)]">
          {label}
        </span>
        {hint ? (
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.03em] text-[var(--text-muted)]">
            {hint}
          </span>
        ) : null}
      </div>
      {children}
    </div>
  );
}

function StatusTag({ candidate }: { candidate: AdvisorCandidate }) {
  // "Starting" is the default state for any battle that is not running or a skirmish.
  // Showing a BATTLE STARTING tag on every such row adds noise without information.
  if (candidate.status === "starting") return null;
  const status = STATUS_COLORS[candidate.status];
  return (
    <span
      title={TAG_DESCRIPTIONS[candidate.status === "running" ? "RUNNING" : "SKIRMISH"]}
      className="inline-flex items-center whitespace-nowrap border px-2 py-1 font-mono text-[10px] font-black uppercase leading-none tracking-[0.04em]"
      style={{
        backgroundColor: status.background,
        color: status.color,
        borderColor: status.border,
      }}
    >
      {status.label}
    </span>
  );
}

interface MissionControlPanelProps {
  factionId: number;
  role: AdvisorRole;
  unitTypeId: string;
  opponentFactionId: number;
  mode: AdvisorEngagementMode;
  deployCount: number;
  veteran: boolean;
  palette: Palette;
  unitType: AdvisorUnitType;
  unitTypeOptions: AdvisorUnitType[];
  roleMeta: (typeof ADVISOR_ROLES)[number];
  opponentOptions: typeof FACTIONS;
  onFactionChange: (value: string) => void;
  onRoleChange: (value: string) => void;
  onUnitTypeChange: (value: string) => void;
  onOpponentChange: (value: string) => void;
  onModeChange: (value: string) => void;
  onDeployCountChange: (value: string) => void;
  onDeployPreset: (value: number) => void;
  onVeteranChange: (value: boolean) => void;
}

function MissionControlPanel({
  factionId,
  role,
  unitTypeId: _unitTypeId,
  opponentFactionId,
  mode,
  deployCount,
  veteran,
  palette,
  unitType,
  unitTypeOptions,
  roleMeta,
  opponentOptions,
  onFactionChange,
  onRoleChange,
  onUnitTypeChange,
  onOpponentChange,
  onModeChange,
  onDeployCountChange,
  onDeployPreset,
  onVeteranChange,
}: MissionControlPanelProps) {
  const toggleItemClass = "ml-0 h-10 w-full justify-center px-2 text-[10px] tracking-[0.03em]";
  const compactToggleClass = "ml-0 h-9 w-full justify-center px-1 text-[10px] tracking-[0.01em]";

  return (
    <Panel
      title="Mission Setup"
      meta={<OpsTag tone="surface">Controls</OpsTag>}
      bodyClassName="space-y-4 p-4"
    >
      <ControlGroup label="Your faction">
        <ToggleGroup
          type="single"
          value={String(factionId)}
          onValueChange={onFactionChange}
          className="grid w-full grid-cols-3 gap-1.5"
          aria-label="Faction"
        >
          {FACTIONS.map((faction) => (
            <ToggleGroupItem
              key={faction.key}
              value={String(faction.templateId)}
              title={faction.label}
              aria-label={faction.label}
              className="ml-0 h-9 w-full justify-center gap-1.5 px-1 text-[10px] tracking-[0.03em]"
            >
              <span
                className="inline-block h-2 w-2 shrink-0 border border-[var(--border-hard)]"
                style={{ backgroundColor: factionColor(palette, faction.templateId) }}
              />
              <span>{faction.short}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </ControlGroup>

      <ControlGroup label="Unit class" hint={roleMeta.label}>
        <ToggleGroup
          type="single"
          value={role}
          onValueChange={onRoleChange}
          className="grid w-full grid-cols-2 gap-1.5"
          aria-label="Assault team role"
        >
          {ADVISOR_ROLES.map((entry) => {
            const Icon = ROLE_ICONS[entry.value];
            return (
              <ToggleGroupItem
                key={entry.value}
                value={entry.value}
                className={cn(toggleItemClass, "justify-start gap-1.5 px-2.5")}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{entry.label}</span>
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      </ControlGroup>

      <ControlGroup label="Unit tier" hint={`${unitTypeOptions.length} options`}>
        <ToggleGroup
          type="single"
          value={unitType.id}
          onValueChange={onUnitTypeChange}
          className="grid w-full grid-cols-2 gap-1.5"
          aria-label="Unit tier"
        >
          {unitTypeOptions.map((unit) => (
            <ToggleGroupItem
              key={unit.id}
              value={unit.id}
              title={unit.label}
              className={cn(compactToggleClass, "px-1")}
            >
              <span className="truncate">{unit.shortLabel}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </ControlGroup>

      <ControlGroup label="Opponent filter">
        <ToggleGroup
          type="single"
          value={String(opponentFactionId)}
          onValueChange={onOpponentChange}
          className="grid w-full grid-cols-3 gap-1.5"
          aria-label="Opponent filter"
        >
          <ToggleGroupItem value="0" className={compactToggleClass}>
            Any
          </ToggleGroupItem>
          {opponentOptions.map((faction) => (
            <ToggleGroupItem
              key={faction.key}
              value={String(faction.templateId)}
              title={faction.label}
              aria-label={faction.label}
              className={cn(compactToggleClass, "gap-1.5")}
            >
              <span
                className="inline-block h-2 w-2 shrink-0 border border-[var(--border-hard)]"
                style={{ backgroundColor: factionColor(palette, faction.templateId) }}
              />
              <span>{faction.short}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </ControlGroup>

      <ControlGroup label="Engagement type">
        <ToggleGroup
          type="single"
          value={mode}
          onValueChange={onModeChange}
          className="grid w-full grid-cols-3 gap-1.5"
          aria-label="Engagement type"
        >
          {ENGAGEMENT_MODES.map((entry) => {
            const airSkirmishBlocked = role === "air" && entry.value === "skirmish";
            return (
              <ToggleGroupItem
                key={entry.value}
                value={entry.value}
                disabled={airSkirmishBlocked}
                title={
                  airSkirmishBlocked
                    ? "Aircraft and paratroopers cannot join supply-line skirmishes."
                    : undefined
                }
                className={cn(
                  compactToggleClass,
                  airSkirmishBlocked && "cursor-not-allowed opacity-40",
                )}
              >
                {entry.label}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
        {role === "air" ? (
          <p className="mt-1.5 font-mono text-[10px] font-bold uppercase leading-relaxed tracking-[0.03em] text-[var(--text-muted)]">
            Air units cannot join supply-line skirmishes.
          </p>
        ) : null}
      </ControlGroup>

      <div className="border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] p-3">
        <ControlGroup label="ATs to deploy" hint={`${formatNumber(deployCount)} planned`}>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={1}
              max={999}
              value={deployCount}
              onChange={(event) => onDeployCountChange(event.target.value)}
              aria-label="Number of ATs to deploy"
              className="w-[76px] shrink-0 px-2 text-[16px] font-black tabular-nums"
            />
            <div className="grid min-w-0 flex-1 grid-cols-4 gap-1">
              {DEPLOY_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onDeployPreset(preset)}
                  aria-pressed={deployCount === preset}
                  className={cn(
                    "inline-flex h-10 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] font-mono text-[11px] font-black uppercase tracking-[0.02em] transition-colors",
                    deployCount === preset
                      ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                      : "bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-muted)]",
                  )}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
        </ControlGroup>
      </div>

      <label className="flex cursor-pointer items-start gap-2.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 py-2.5 transition-colors hover:bg-[var(--surface-muted)]">
        <input
          type="checkbox"
          checked={veteran}
          onChange={(event) => onVeteranChange(event.target.checked)}
          aria-label="Veteran membership active"
          className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
        />
        <span className="min-w-0">
          <span className="block font-mono text-[10px] font-black uppercase tracking-[0.04em] text-[var(--text)]">
            Veteran active // x{VETERAN_WARFUND_MULTIPLIER} Warfunds
          </span>
          <span className="mt-1 block font-mono text-[10px] font-bold uppercase leading-relaxed tracking-[0.02em] text-[var(--text-muted)]">
            Participation, victory, and kill bounties. Resupply unchanged.
          </span>
        </span>
      </label>
    </Panel>
  );
}

function LoadoutCard({
  unitType,
  roleMeta,
  focusMeta,
  poolLabel,
  weightPct,
  unitEcon,
  veteranMultiplier,
}: {
  unitType: AdvisorUnitType;
  roleMeta: (typeof ADVISOR_ROLES)[number];
  focusMeta: (typeof ADVISOR_FOCUSES)[number];
  poolLabel: string;
  weightPct: { warfund: number; material: number; activity: number };
  unitEcon: ReturnType<typeof unitEconomicsFor>;
  veteranMultiplier: number;
}) {
  const RoleIcon = ROLE_ICONS[roleMeta.value];
  return (
    <div className="relative overflow-hidden border-2 border-[var(--border-hard)] bg-[var(--surface)] p-4 pt-5 shadow-[4px_4px_0_var(--shadow-hard)]">
      <span className="absolute inset-x-0 top-0 h-[3px] bg-[var(--accent)]" aria-hidden="true" />
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-black uppercase tracking-[0.08em] text-[var(--text-muted)]">
          Active loadout
        </span>
        <OpsTag tone="outline">{roleMeta.label}</OpsTag>
      </div>
      <div className="mt-3 flex items-center gap-2.5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface-muted)]">
          <RoleIcon className="h-5 w-5 text-[var(--text)]" />
        </div>
        <div className="min-w-0">
          <div className="truncate font-sans text-[16px] font-black uppercase leading-tight tracking-[-0.01em] text-[var(--text)]">
            {unitType.label}
          </div>
          <div className="mt-1 font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
            {poolLabel} pool // {focusMeta.label}
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-px border border-[var(--border)] bg-[var(--border)]">
        {[
          { label: "WF", value: `${weightPct.warfund}%` },
          { label: "Material", value: `${weightPct.material}%` },
          { label: "Activity", value: `${weightPct.activity}%` },
        ].map((item) => (
          <div key={item.label} className="min-w-0 bg-[var(--surface-muted)] px-2 py-1.5">
            <div className="font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
              {item.label}
            </div>
            <div className="mt-0.5 font-mono text-[12px] font-black tabular-nums text-[var(--text)]">
              {item.value}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 font-mono text-[10px] font-bold uppercase tracking-[0.02em]">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[var(--text-muted)]">Flat p</span>
          <span className="tabular-nums text-[var(--text)]">
            {formatNumber(unitEcon.participationBonus)}
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[var(--text-muted)]">Victory v</span>
          <span className="tabular-nums text-[var(--text)]">
            {formatNumber(unitEcon.victoryBonus)}
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[var(--text-muted)]">Full resupply</span>
          <span className="tabular-nums text-[var(--text)]">
            {formatNumber(unitEcon.fullResupplyCost)}
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[var(--text-muted)]">Veteran</span>
          <span className="tabular-nums text-[var(--text)]">x{veteranMultiplier}</span>
        </div>
      </div>
    </div>
  );
}

interface ReferenceSectionData {
  title: string;
  tag: string;
  items: Array<{ label: string; body: string }>;
}

function ReferenceSection({
  section,
  defaultOpen = false,
}: {
  section: ReferenceSectionData;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-[var(--border)] first:border-t-0">
      <div className="flex items-start justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <h3 className="font-sans text-[12px] font-black uppercase tracking-[0.01em] text-[var(--text)]">
            {section.title}
          </h3>
          <div className="mt-1 font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
            {section.tag}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 font-mono text-[10px] font-black uppercase tracking-[0.04em] text-[var(--text)] hover:bg-[var(--surface-muted)]"
        >
          {open ? "Hide" : "Read"}
          <ChevronDown className={cn("h-3 w-3 transition-transform", open && "rotate-180")} />
        </button>
      </div>
      {open ? (
        <div className="hng-detail-in space-y-3 border-t border-[var(--border)] bg-[var(--surface-muted)] px-4 py-3.5">
          {section.items.map((item) => (
            <div key={item.label} className="border-l-2 border-[var(--border-hard)] pl-2.5">
              <div className="font-mono text-[10px] font-black uppercase leading-relaxed tracking-[0.04em] text-[var(--text)]">
                {item.label}
              </div>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {item.body}
              </p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FieldManualPanel({
  sections,
  defaultOpen = false,
}: {
  sections: ReferenceSectionData[];
  defaultOpen?: boolean;
}) {
  return (
    <Panel title="Field Manual" meta={<OpsTag tone="surface">Reference</OpsTag>} bodyClassName="">
      <p className="border-b border-[var(--border)] bg-[var(--surface-muted)] px-4 py-3.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
        Reference for the selected unit, the fixed Warfund-farm score model, and every tag used on
        the board. Counts and coefficients update automatically with your faction, unit tier, and
        Veteran toggle.
      </p>
      {sections.map((section) => (
        <ReferenceSection key={section.title} section={section} defaultOpen={defaultOpen} />
      ))}
    </Panel>
  );
}

function RowMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="truncate font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
        {label}
      </div>
      <div
        className="mt-1 truncate font-mono text-[13px] font-black tabular-nums text-[var(--text)]"
        title={value}
      >
        {value}
      </div>
    </div>
  );
}

interface CandidateRowProps {
  candidate: AdvisorCandidate;
  rank: number;
  palette: Palette;
  role: AdvisorRole;
  unitType: AdvisorUnitType;
  focus: AdvisorFocus;
  plannedCount: number;
  planRow?: AdvisorAllocationRow;
  expanded: boolean;
  onToggle: () => void;
  onCommit: (count: number) => void;
  onToggleExcludedLine: (candidateId: string, accessPointTemplateId: string) => void;
  onExcludeBattle: (candidateId: string) => void;
}

function CandidateRow({
  candidate,
  rank,
  palette,
  role,
  unitType,
  focus,
  plannedCount,
  planRow,
  expanded,
  onToggle,
  onCommit,
  onToggleExcludedLine,
  onExcludeBattle,
}: CandidateRowProps) {
  const poolClass = poolClassForUnitType(unitType.id);
  const poolLabel = POOL_CLASS_LABELS[poolClass];
  const visibleTags = candidate.tags.filter(
    (tag) => !["RUNNING", "STARTING", "SKIRMISH"].includes(tag),
  );
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const commitCount = Math.max(1, plannedCount);

  return (
    <div
      className={cn(
        "border-t-2 border-[var(--border-hard)] first:border-t-0",
        rank === 1 && "bg-[var(--accent-soft)]",
      )}
    >
      <div className="flex flex-col items-stretch sm:flex-row">
        <div className="flex shrink-0 flex-row items-center justify-between gap-2 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-3 py-2.5 sm:w-[116px] sm:flex-col sm:items-stretch sm:justify-between sm:border-r-2 sm:border-b-0 sm:px-3 sm:py-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
              Rank
            </span>
            <span className="font-sans text-[20px] font-black leading-none tracking-[-0.04em] tabular-nums text-[var(--text)]">
              #{rank}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onCommit(commitCount)}
            title={`I will put ${formatNumber(commitCount)} ${unitType.label} AT(s) into this engagement. Set your existing AT count manually in Your Deployment Commitments.`}
            className="h-8 cursor-pointer whitespace-nowrap border-2 border-[var(--border-hard)] bg-[var(--accent)] px-2.5 font-mono text-[10px] font-black uppercase leading-none tracking-[0.02em] text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-strong)] sm:h-auto sm:w-full sm:px-1 sm:py-2"
          >
            Send x{formatNumber(commitCount)}
          </button>
        </div>

        <div className="relative flex min-w-0 flex-1 flex-col gap-3 px-4 py-4 transition-colors hover:bg-[var(--surface-muted)] sm:flex-row sm:items-stretch">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-label={`${expanded ? "Hide" : "Show"} details for ${candidate.title}`}
            className="absolute inset-0 z-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--focus)]"
          />
          <div className="pointer-events-none relative z-10 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-sans text-[15px] font-black uppercase leading-tight tracking-[-0.01em] text-[var(--text)]">
                {candidate.title}
              </span>
              <CopyButton
                value={candidate.title}
                label={`town name ${candidate.title}`}
                className="pointer-events-auto"
              />
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onExcludeBattle(candidate.id);
                }}
                aria-label={`Exclude ${candidate.title} from advisor`}
                title="Exclude this battle from advisor rankings and plans"
                className="pointer-events-auto inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] text-[var(--text-secondary)] shadow-[2px_2px_0_var(--shadow-hard)] transition-[background-color,color,transform,box-shadow] duration-150 ease-out hover:-translate-y-px hover:bg-[var(--error-tint)] hover:text-[var(--error)] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                <Ban className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <StatusTag candidate={candidate} />
              {rank === 1 ? (
                <OpsTag tone="solid" title={TAG_DESCRIPTIONS["TOP PICK"]}>
                  Top pick
                </OpsTag>
              ) : null}
              {candidate.actionGame ? (
                <OpsTag tone="muted" title={TAG_DESCRIPTIONS.RUNNING}>
                  {formatNumber(candidate.actionGame.players)} players
                </OpsTag>
              ) : null}
            </div>

            <div className="mt-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.05em] text-[var(--text-muted)]">
              {candidate.subtitle}
              {candidate.kind === "skirmish" && candidate.excludedFactionTemplateId > 0
                ? ` // EXCLUDES ${factionLabel(candidate.excludedFactionTemplateId).toUpperCase()}`
                : ""}
            </div>

            {plannedCount > 0 ||
            candidate.ownedAts > 0 ||
            candidate.recommendedLines.length > 0 ||
            visibleTags.length > 0 ? (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {plannedCount > 0 ? (
                  <OpsTag
                    tone="yellow"
                    title={`Distribution plan assigns ${formatNumber(plannedCount)} ${unitType.label} AT(s) to this engagement.`}
                  >
                    Plan x{formatNumber(plannedCount)}
                  </OpsTag>
                ) : null}
                {candidate.ownedAts > 0 ? (
                  <OpsTag
                    tone="solid"
                    title={`Your deployment commitments credit ${formatNumber(candidate.ownedAts)} ${poolLabel} AT(s) to you in this engagement. The battle stays eligible for adding more.`}
                  >
                    Your x{formatNumber(candidate.ownedAts)}
                  </OpsTag>
                ) : null}
                {candidate.recommendedLines.length > 0 && !planRow
                  ? candidate.recommendedLines.map((line) => (
                      <OpsTag
                        key={line.accessPointTemplateId}
                        tone="cyan"
                        title={`Recommended existing attack line: ${line.abbr} from ${line.neighborName}. ${formatNumber(line.friendlyPool)} ${poolLabel} pool AT(s), ${formatNumber(line.friendlyATs)} friendly AT(s) on this line; next AT share ${line.nextAtSharePct.toFixed(1)}%.`}
                      >
                        LINE {line.abbr} ← {line.neighborName}
                      </OpsTag>
                    ))
                  : null}
                {visibleTags.slice(0, 4).map((tag) => (
                  <OpsTag key={tag} title={TAG_DESCRIPTIONS[tag] ?? tag}>
                    {tag}
                  </OpsTag>
                ))}
              </div>
            ) : null}

            <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-[var(--border)] pt-3 sm:grid-cols-3 xl:grid-cols-5">
              <RowMetric
                label="Enemy WF"
                value={formatWarfunds(candidate.enemy.totalWarfundValue)}
              />
              <RowMetric label={`${poolLabel} pool`} value={formatNumber(candidate.rolePool)} />
              <RowMetric label="1-AT kill share" value={`${candidate.sharePct.toFixed(1)}%`} />
              <RowMetric
                label="Net WF / AT"
                value={formatSignedNumber(candidate.economics.expectedNetWarfund)}
              />
              <RowMetric
                label="Material edge"
                value={formatSignedPct(candidate.materialBalancePct)}
              />
            </div>

            {planRow ? (
              <div className="mt-3 flex flex-wrap items-center gap-x-3.5 gap-y-2 border-2 border-[var(--skirmish)] bg-[var(--skirmish-tint)] px-3 py-2.5 font-mono text-[10px] font-bold uppercase tracking-[0.02em] text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1.5 font-black text-[var(--skirmish)]">
                  <span className="inline-block h-2.5 w-2.5 border border-[var(--skirmish)] bg-[var(--skirmish)]" />
                  Plan x{formatNumber(planRow.count)}
                </span>
                {planRow.linesToUse.length > 0 ? (
                  planRow.linesToUse.map((value) => <PlanLineBadge key={value} value={value} />)
                ) : (
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">-</span>
                )}
                <span>
                  Class pool{" "}
                  <span className="font-black tabular-nums text-[var(--text)]">
                    {formatNumber(planRow.poolBefore)} → {formatNumber(planRow.poolAfter)}
                  </span>
                </span>
                <span>
                  Your share{" "}
                  <span className="font-black tabular-nums text-[var(--text)]">
                    {planRow.capturedPct.toFixed(1)}%
                  </span>
                </span>
                <span>
                  Net WF{" "}
                  <span className="font-black tabular-nums text-[var(--text)]">
                    {formatSignedNumber(planRow.expectedNetWarfund)}
                  </span>
                </span>
                <span>
                  Morale{" "}
                  <span className="font-black tabular-nums text-[var(--text)]">
                    -{planRow.expectedNetMoraleLoss.toFixed(1)}
                  </span>{" "}
                  (~{formatMinutes(planRow.moraleRecoveryMinutes)} recovery)
                </span>
                {planRow.ownedAts > 0 ? (
                  <OpsTag
                    tone="solid"
                    title={`${formatNumber(planRow.ownedAts)} existing AT(s) are already included as yours in this battle.`}
                  >
                    Includes your x{formatNumber(planRow.ownedAts)}
                  </OpsTag>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="pointer-events-none relative z-10 flex w-full shrink-0 flex-row items-center justify-between gap-3 border-t border-[var(--border)] pt-3 sm:w-[92px] sm:flex-col sm:items-end sm:justify-center sm:border-t-0 sm:border-l sm:pt-0 sm:pl-3">
            <div className="flex items-baseline gap-2 sm:flex-col sm:items-end sm:gap-1">
              <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                Score
              </span>
              <span className="font-sans text-[28px] font-black leading-none tracking-[-0.05em] tabular-nums text-[var(--text)]">
                {Math.round(candidate.scores.overall)}
              </span>
            </div>
            <div className="w-20 sm:w-full">
              <ScoreBar value={candidate.scores.overall} />
            </div>
            <span className="flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-[0.05em] text-[var(--text-muted)]">
              {expanded ? "Close" : "Details"}
              <Chevron className="h-3.5 w-3.5" />
            </span>
          </div>
        </div>
      </div>

      {expanded ? (
        <CandidateDetails
          candidate={candidate}
          palette={palette}
          role={role}
          unitType={unitType}
          focus={focus}
          plannedCount={plannedCount}
          onCommit={onCommit}
          onToggleExcludedLine={onToggleExcludedLine}
        />
      ) : null}
    </div>
  );
}

function BalanceRow({
  label,
  friendly,
  enemy,
  suffix = "WF",
}: {
  label: string;
  friendly: string;
  enemy: string;
  suffix?: string;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-3 text-[10px]">
      <span className="text-[var(--text-secondary)]">{label}</span>
      <span className="font-mono font-black tabular-nums text-[var(--text)]">
        {friendly} <span className="font-bold text-[var(--text-muted)]">{suffix}</span>
      </span>
      <span className="font-mono font-black tabular-nums text-[var(--text-secondary)]">
        {enemy} <span className="font-bold text-[var(--text-muted)]">{suffix}</span>
      </span>
    </div>
  );
}

type AdvisorDetailTab = "overview" | "lines" | "math" | "ledger";

function CandidateDetails({
  candidate,
  palette,
  role,
  unitType,
  focus,
  plannedCount,
  onCommit,
  onToggleExcludedLine,
}: {
  candidate: AdvisorCandidate;
  palette: Palette;
  role: AdvisorRole;
  unitType: AdvisorUnitType;
  focus: AdvisorFocus;
  plannedCount: number;
  onCommit: (count: number) => void;
  onToggleExcludedLine: (candidateId: string, accessPointTemplateId: string) => void;
}) {
  const [commitInput, setCommitInput] = useState(() => String(Math.max(1, plannedCount)));
  const [activeTab, setActiveTab] = useState<AdvisorDetailTab>("overview");
  const tabUid = useId().replace(/:/g, "");
  const tabPanelId = `advisor-tabpanel-${tabUid}`;
  const tabIdPrefix = `advisor-tab-${tabUid}`;
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const commitValue = Math.min(
    999,
    Math.max(1, Math.round(Number.isFinite(Number(commitInput)) ? Number(commitInput) : 1)),
  );
  useEffect(() => {
    setCommitInput(String(Math.max(1, plannedCount)));
  }, [plannedCount]);
  const poolClass = poolClassForUnitType(unitType.id);
  const poolLabel = POOL_CLASS_LABELS[poolClass];
  const econ = candidate.economics;
  const ledgerRows = mergeLedgerRows(candidate.friendly, candidate.enemy);
  const totalValue = candidate.friendly.totalWarfundValue + candidate.enemy.totalWarfundValue;
  const friendlyPct =
    totalValue > 0 ? (candidate.friendly.totalWarfundValue / totalValue) * 100 : 50;
  const rawWeights = advisorScoreWeights(role, focus);
  const weights = {
    warfund: Math.round(rawWeights.warfund * 100),
    material: Math.round(rawWeights.material * 100),
    activity: Math.round(rawWeights.activity * 100),
  };
  const buckets: ResourceBucket[] = ["infantry", "armor", "air"];
  const totalShareAfterOne = Math.min(
    100,
    ((candidate.ownedAts + 1) / candidate.poolWithYou) * 100,
  );
  const tabs: Array<{ id: AdvisorDetailTab; label: string }> = [
    { id: "overview", label: "Overview" },
    ...(candidate.kind === "battle" && role !== "air"
      ? [{ id: "lines" as const, label: "Battle lines" }]
      : []),
    { id: "math", label: "Warfund math" },
    { id: "ledger", label: "Force & ledger" },
  ];
  const effectiveTab: AdvisorDetailTab = tabs.some((tab) => tab.id === activeTab)
    ? activeTab
    : "overview";
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = tabs.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = tabs[nextIndex];
    setActiveTab(nextTab.id);
    tabRefs.current[nextTab.id]?.focus();
  };

  return (
    <div className="hng-detail-in border-t-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Recommendation details"
          className="flex flex-wrap items-center gap-1.5"
        >
          {tabs.map((tab, index) => (
            <button
              key={tab.id}
              ref={(node) => {
                tabRefs.current[tab.id] = node;
              }}
              type="button"
              role="tab"
              id={`${tabIdPrefix}-${tab.id}`}
              aria-selected={effectiveTab === tab.id}
              aria-controls={tabPanelId}
              tabIndex={effectiveTab === tab.id ? 0 : -1}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "inline-flex h-9 cursor-pointer items-center border-2 border-[var(--border-hard)] px-3 font-mono text-[10px] font-black uppercase tracking-[0.04em] transition-colors",
                effectiveTab === tab.id
                  ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                  : "bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-muted)]",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <span className="font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
          {unitType.label} // {poolLabel} pool
        </span>
      </div>

      <div
        id={tabPanelId}
        role="tabpanel"
        aria-labelledby={`${tabIdPrefix}-${effectiveTab}`}
        className="mt-4"
      >
        {effectiveTab === "overview" ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-3">
              <div className="min-w-[200px] flex-1">
                <div className="font-mono text-[10px] font-black uppercase tracking-[0.06em] text-[var(--text)]">
                  I will put troops in
                </div>
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  Mark this engagement as yours; set your existing AT count manually in Deployment
                  Commitments.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                <Input
                  type="number"
                  min={1}
                  max={999}
                  value={commitInput}
                  onChange={(event) => setCommitInput(event.target.value)}
                  aria-label="ATs I will put into this engagement"
                  className="w-16 px-1.5 text-center font-black tabular-nums"
                />
                <span>{unitType.label} AT(s)</span>
                <button
                  type="button"
                  onClick={() => onCommit(commitValue)}
                  className="inline-flex h-8 items-center border-2 border-[var(--border-hard)] bg-[var(--accent)] px-3 font-mono text-[10px] font-black uppercase tracking-[0.04em] text-[var(--accent-fg)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
                >
                  Mark as my deployment
                </button>
              </div>
            </div>

            {candidate.kind === "battle" && role !== "air" ? (
              <div className="flex flex-wrap items-start justify-between gap-3 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-muted)]">
                    {candidate.recommendedLines.length > 0
                      ? `Recommended existing line${candidate.recommendedLines.length === 1 ? "" : "s"}`
                      : "Recommended existing lines"}
                  </div>
                  {candidate.recommendedLines.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      {candidate.recommendedLines.map((line) => (
                        <div
                          key={line.accessPointTemplateId}
                          className="border-2 border-[var(--live)]/50 bg-[var(--live-tint)] px-2.5 py-2"
                        >
                          <div className="font-sans text-[13px] font-black uppercase tracking-[-0.01em] text-[var(--text)]">
                            LINE {line.abbr} ← {line.neighborName}
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.03em] text-[var(--text-secondary)]">
                            {formatNumber(line.friendlyPool)} {poolLabel} pool ATs // next share{" "}
                            {line.nextAtSharePct.toFixed(1)}%
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                      No existing friendly attack lines are currently recommended. Open Battle lines
                      to re-enable excluded lines or review the full list.
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab("lines")}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-3 font-mono text-[10px] font-black uppercase tracking-[0.06em] text-[var(--text)] hover:bg-[var(--surface)]"
                >
                  View battle lines
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : null}
            {candidate.kind === "battle" && role === "air" ? (
              <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                Battle line assignment is random for air units; specific lines cannot be selected.
              </div>
            ) : null}

            <div className="grid gap-3 lg:grid-cols-3">
              <DetailPanel title="Score breakdown">
                <DetailRow
                  label="Warfund score"
                  value={`${candidate.scores.warfund} x ${weights.warfund}%`}
                />
                <DetailRow
                  label="Material score"
                  value={`${candidate.scores.material} x ${weights.material}%`}
                />
                <DetailRow
                  label="Activity score"
                  value={`${candidate.scores.activity} x ${weights.activity}%`}
                />
                <DetailRow label="State factor" value={`x${candidate.adviceFactor.toFixed(2)}`} />
                <DetailRow label="Morale factor" value={`x${econ.moraleScorePenalty.toFixed(2)}`} />
                <div className="border-t border-[var(--border)] pt-2">
                  <DetailRow label="Overall score" value={`${candidate.scores.overall}`} strong />
                </div>
              </DetailPanel>

              <DetailPanel title="Pool & share">
                <DetailRow
                  label={`Friendly ${poolLabel} pool ATs`}
                  value={formatNumber(candidate.rolePool)}
                />
                <DetailRow
                  label={`Your existing ${poolLabel} ATs`}
                  value={formatNumber(candidate.ownedAts)}
                />
                <DetailRow
                  label="Pool after you deploy"
                  value={formatNumber(candidate.poolWithYou)}
                />
                <DetailRow
                  label="Next AT bounty share"
                  value={`1 / ${formatNumber(candidate.poolWithYou)} = ${candidate.sharePct.toFixed(1)}%`}
                />
                {candidate.ownedAts > 0 ? (
                  <DetailRow
                    label="Your total share after adding one"
                    value={`${totalShareAfterOne.toFixed(1)}%`}
                    strong
                  />
                ) : null}
                <DetailRow
                  label={`Per 1,000 WF of ${poolLabel} kills`}
                  value={`${formatNumber(candidate.wfPer1000KillRewards * econ.veteranMultiplier)} WF`}
                />
              </DetailPanel>

              <DetailPanel title="Expected outcome">
                <DetailRow
                  label="Expected gross WF / AT"
                  value={formatNumber(econ.expectedGrossWarfund)}
                />
                <DetailRow
                  label="Expected resupply cost"
                  value={`-${formatNumber(econ.expectedResupplyCost)}`}
                />
                <DetailRow
                  label="Expected net WF / AT"
                  value={formatSignedNumber(econ.expectedNetWarfund)}
                  strong
                />
                <DetailRow label="Expected ROI" value={formatSignedPctValue(econ.expectedRoiPct)} />
                <DetailRow
                  label="Win probability"
                  value={`${econ.winProbabilityPct.toFixed(0)}%`}
                />
                <DetailRow
                  label="Expected morale"
                  value={`-${econ.expectedNetMoraleLoss.toFixed(1)} (~${formatMinutes(econ.moraleRecoveryMinutes)})`}
                />
              </DetailPanel>
            </div>
          </div>
        ) : null}

        {effectiveTab === "lines" ? (
          role === "air" ? (
            <div className="mt-4 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-4 text-[12px] leading-relaxed text-[var(--text-secondary)]">
              Air units cannot choose specific lines; they are assigned randomly.
            </div>
          ) : candidate.battleLines.length === 0 ? (
            <div className="mt-4 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-5 text-center text-[11px] text-[var(--text-muted)]">
              No per-line AT breakdown is available for this battle yet. Live battle details refresh
              every 10 seconds.
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-3">
                <div className="min-w-0">
                  <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-muted)]">
                    Battle Lines // Which ATs Are On Each Line
                  </div>
                  <div className="mt-1 font-sans text-[16px] font-black uppercase tracking-[-0.01em] text-[var(--text)]">
                    {candidate.recommendedLines.length > 0
                      ? candidate.recommendedLines
                          .map((line) => `LINE ${line.abbr} ← ${line.neighborName}`)
                          .join(" // ")
                      : candidate.side === "defender"
                        ? "Defense pool // no attack line choice"
                        : "No recommended existing lines"}
                  </div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                    {candidate.recommendedLines.length > 0
                      ? `Recommended lines are existing friendly attack lines whose next-AT share is within 65% of the best available line (up to 2). Current next-AT share: ${candidate.recommendedLines
                          .map(
                            (line) =>
                              `LINE ${line.abbr} ${line.nextAtSharePct.toFixed(1)}% (${formatNumber(line.friendlyPool)} ${poolLabel} pool ATs)`,
                          )
                          .join(", ")}. Excluded lines are ignored and remembered for this battle.`
                      : candidate.side === "defender"
                        ? "Defenders share the objective pool and do not pick an attack line; enemy attack lines are listed below."
                        : "Only existing friendly attack lines are recommended. Exclude lines below to remove them from advice, or re-enable previously excluded lines. Quiet lines with no friendly ATs are never suggested because joining one would open a new line."}
                  </p>
                </div>
                {candidate.recommendedLines.length > 0 ? (
                  <OpsTag tone="solid">
                    {candidate.recommendedLines.length} line
                    {candidate.recommendedLines.length === 1 ? "" : "s"} recommended
                  </OpsTag>
                ) : null}
              </div>

              <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)]">
                <TableWrap>
                  <Table className="min-w-[900px]">
                    <THead>
                      <TR>
                        <TH>Line into town</TH>
                        <TH>Friendly ATs on line</TH>
                        <TH className="text-right">{poolLabel} pool</TH>
                        <TH className="text-right">1-AT share</TH>
                        <TH>Enemy ATs on line</TH>
                        <TH className="text-right">Line advice</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {candidate.battleLines.map((line) => (
                        <TR
                          key={line.accessPointTemplateId}
                          className={cn(
                            line.isRecommended && "bg-[var(--live-tint)]/45",
                            line.isExcluded && "bg-[var(--surface-muted)]",
                          )}
                        >
                          <TD className="align-top">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-sans text-[12px] font-black uppercase text-[var(--text)]">
                                {line.isDefensePool
                                  ? "Defense pool"
                                  : `Line ${line.abbr} ← ${line.neighborName}`}
                              </span>
                              {line.isRecommended ? <OpsTag tone="cyan">Recommended</OpsTag> : null}
                              {line.isExcluded ? <OpsTag tone="muted">Excluded</OpsTag> : null}
                            </div>
                            <div className="mt-1 font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                              {line.isDefensePool
                                ? "Objectives pool"
                                : `Existing supply line ${line.lineId ?? "?"}`}
                            </div>
                          </TD>
                          <TD className="align-top">
                            {line.friendly ? (
                              <>
                                <div className="font-mono text-[12px] font-black tabular-nums text-[var(--text)]">
                                  {formatNumber(line.friendlyATs)} AT(s)
                                </div>
                                <AssaultTeamChips teams={line.friendly.assaultTeams} />
                              </>
                            ) : (
                              <span className="text-[var(--text-muted)]">-</span>
                            )}
                          </TD>
                          <TD className="text-right align-top font-mono text-[12px] font-black tabular-nums text-[var(--text)]">
                            {formatNumber(line.friendlyPool)}
                          </TD>
                          <TD className="text-right align-top font-mono text-[12px] tabular-nums text-[var(--text-secondary)]">
                            {line.friendlyPresent ? `${line.nextAtSharePct.toFixed(1)}%` : "-"}
                          </TD>
                          <TD className="align-top">
                            {line.enemy ? (
                              <>
                                <div className="font-mono text-[12px] font-black tabular-nums text-[var(--text)]">
                                  {formatNumber(line.enemyATs)} AT(s)
                                </div>
                                <AssaultTeamChips teams={line.enemy.assaultTeams} />
                              </>
                            ) : (
                              <span className="text-[var(--text-muted)]">-</span>
                            )}
                          </TD>
                          <TD className="text-right align-top">
                            {!line.isDefensePool && line.friendlyPresent ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onToggleExcludedLine(candidate.id, line.accessPointTemplateId)
                                }
                                aria-pressed={line.isExcluded}
                                aria-label={
                                  line.isExcluded
                                    ? `Allow Line ${line.abbr} for this battle`
                                    : `Exclude Line ${line.abbr} for this battle`
                                }
                                title={
                                  line.isExcluded
                                    ? "Re-enable this line for recommendations in this battle."
                                    : "Exclude this line from recommendations for this battle."
                                }
                                className={cn(
                                  "inline-flex h-8 cursor-pointer items-center whitespace-nowrap border-2 border-[var(--border-hard)] px-2.5 font-mono text-[10px] font-black uppercase tracking-[0.03em] transition-colors",
                                  line.isExcluded
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90"
                                    : "bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-muted)]",
                                )}
                              >
                                {line.isExcluded ? "Allow line" : "Exclude line"}
                              </button>
                            ) : (
                              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                -
                              </span>
                            )}
                          </TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </TableWrap>
                <p className="border-t border-[var(--border)] px-4 py-2.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  The advisor recommends up to two existing friendly attack lines whose next-AT
                  share is within 65% of the best available line, preferring smaller {poolLabel}{" "}
                  pools and fewer friendly ATs. Excluded lines are ignored for advice and remembered
                  for this battle in your browser. Quiet lines with no friendly ATs are never
                  suggested because joining one would open a new line. Defenders share the objective
                  pool.
                </p>
              </div>
            </div>
          )
        ) : null}

        {effectiveTab === "math" ? (
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            <DetailPanel title="Bounty & share">
              <DetailRow
                label="Enemy remaining WF"
                value={formatNumber(candidate.enemy.totalWarfundValue)}
              />
              <DetailRow
                label={`${unitType.label} counter-weighted enemy WF`}
                value={formatNumber(candidate.enemy.counterWeightedValue)}
              />
              <DetailRow
                label={`Friendly ${poolLabel} pool ATs`}
                value={formatNumber(candidate.rolePool)}
              />
              {candidate.ownedAts > 0 ? (
                <DetailRow
                  label={`Your existing ${poolLabel} ATs`}
                  value={formatNumber(candidate.ownedAts)}
                />
              ) : null}
              <DetailRow
                label="Pool after you deploy"
                value={formatNumber(candidate.poolWithYou)}
              />
              <DetailRow
                label="Next AT kill-bounty share"
                value={`1 / ${formatNumber(candidate.poolWithYou)} = ${candidate.sharePct.toFixed(1)}%`}
              />
              {candidate.ownedAts > 0 ? (
                <DetailRow
                  label="Your total share after adding one"
                  value={`${totalShareAfterOne.toFixed(1)}%`}
                  strong
                />
              ) : null}
              <DetailRow
                label={`Per 1,000 WF of ${poolLabel} kills`}
                value={`${formatNumber(candidate.wfPer1000KillRewards * econ.veteranMultiplier)} WF`}
              />
              {econ.airborneRiskFactor < 1 ? (
                <DetailRow
                  label="Airborne attrition risk factor"
                  value={`x${econ.airborneRiskFactor}`}
                />
              ) : null}
              <DetailRow
                label="Calibrated bounty parity"
                value={formatNumber(econ.kdBountyParity)}
              />
              <DetailRow
                label={`Expected bounty (veteran x${econ.veteranMultiplier})`}
                value={formatNumber(econ.expectedBounty)}
              />
            </DetailPanel>

            <DetailPanel title="Win probability & bonuses">
              <DetailRow
                label="Faction war win rate"
                value={`${econ.factionWinRatePct.toFixed(0)}%`}
              />
              <DetailRow
                label={`Equipment favor (${candidate.side})`}
                value={formatSignedDecimal(econ.equipmentFavor)}
              />
              <DetailRow
                label="Side adjustment"
                value={`${formatSignedDecimal(econ.sideWinAdjustmentPct, 0)}%`}
              />
              <DetailRow
                label="Estimated win probability"
                value={`${econ.winProbabilityPct.toFixed(0)}%`}
              />
              <DetailRow label="Veteran multiplier" value={`x${econ.veteranMultiplier}`} />
              <DetailRow
                label="Bonus eligibility (min(1, use / 100%))"
                value={`${Math.round(econ.participationFactor * 100)}%`}
              />
              <DetailRow
                label={`Flat p + v x win x eligibility (${formatNumber(econ.participationBonus)} + ${formatNumber(econ.victoryBonus)} x ${econ.winProbabilityPct.toFixed(0)}%)`}
                value={formatNumber(econ.expectedFlatBonus)}
              />
              <DetailRow
                label="Expected gross WF / AT"
                value={formatNumber(econ.expectedGrossWarfund)}
              />
            </DetailPanel>

            <DetailPanel title="Resupply & ROI">
              <DetailRow
                label="Estimated AT consumption"
                value={`${Math.round(econ.expectedResourceUsePct)}%`}
              />
              <DetailRow
                label={`Expected resupply cost (${Math.round(econ.expectedResourceUsePct)}% x D)`}
                value={`-${formatNumber(econ.expectedResupplyCost)}`}
              />
              <DetailRow
                label="Expected net WF / AT"
                value={formatSignedNumber(econ.expectedNetWarfund)}
                strong
              />
              <DetailRow
                label="Expected ROI on resupply cost"
                value={formatSignedPctValue(econ.expectedRoiPct)}
              />
              <DetailRow
                label="Full resupply cost (template)"
                value={formatNumber(econ.fullResupplyCost)}
              />
              <DetailRow
                label="Break-even bounty at full use (loss / win)"
                value={`${formatNumber(econ.breakEvenBountyLoss)} / ${formatNumber(econ.breakEvenBountyWin)}`}
              />
              <p className="border-t border-[var(--border)] pt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                {econ.flatCoversFullResupply
                  ? `Participation bonus p=${formatNumber(econ.participationBonus)} covers full resupply D=${formatNumber(econ.fullResupplyCost)} if p is paid.`
                  : econ.winCoversFullResupply
                    ? `Win bonus p+v=${formatNumber(econ.participationBonus + econ.victoryBonus)} covers full resupply D=${formatNumber(econ.fullResupplyCost)}; bounties add upside.`
                    : `Bounties must cover the resupply gap: p ${formatNumber(econ.participationBonus)} / v ${formatNumber(econ.victoryBonus)}.`}
              </p>
            </DetailPanel>

            <DetailPanel title="Morale & tempo">
              <DetailRow
                label="Morale change (win / loss)"
                value={`-${econ.moraleNetLossOnWin} / -${econ.moraleNetLossOnLoss}`}
              />
              <DetailRow
                label={`Expected morale (${econ.winProbabilityPct.toFixed(0)}% win chance)`}
                value={`-${econ.expectedNetMoraleLoss.toFixed(1)} (~${formatMinutes(econ.moraleRecoveryMinutes)})`}
              />
              <DetailRow
                label="Recovery at 0.15/min (win / loss)"
                value={`~${formatMinutes(econ.moraleRecoveryMinutesOnWin)} / ~${formatMinutes(econ.moraleRecoveryMinutesOnLoss)}`}
              />
              <DetailRow label="Activity score" value={`${candidate.scores.activity}`} />
              <DetailRow label="State factor" value={`x${candidate.adviceFactor.toFixed(2)}`} />
              <DetailRow
                label="Morale score penalty"
                value={`x${econ.moraleScorePenalty.toFixed(2)}`}
              />
              <p className="border-t border-[var(--border)] pt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                Equal 1/N bounty share assumed, assigned by killer class. Morale: 20 spent entering,
                10 recovered on a win (-10 net), 0 on a loss (-20 net); recovery at 0.15/min with no
                badges assumed.
              </p>
            </DetailPanel>
          </div>
        ) : null}

        {effectiveTab === "ledger" ? (
          <div className="mt-4 space-y-3">
            <div className="grid gap-3 lg:grid-cols-2">
              <DetailPanel title="Remaining force balance">
                <div className="flex items-baseline justify-between gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.06em]">
                  <span
                    style={{ color: factionColor(palette, candidate.friendly.factionTemplateId) }}
                  >
                    {factionLabel(candidate.friendly.factionTemplateId)} (
                    {candidate.side === "defender" ? "DEF" : "ATK"})
                  </span>
                  <span className="text-[var(--text-muted)]">VS</span>
                  <span className="text-[var(--text-secondary)]">
                    {candidate.enemyFactionIds.map((id) => factionLabel(id)).join(" + ")} (
                    {candidate.side === "defender" ? "ATK" : "DEF"})
                  </span>
                </div>
                <div className="mt-2 flex h-2.5 w-full overflow-hidden border border-[var(--border-hard)] bg-[var(--surface-muted)]">
                  <div
                    style={{
                      width: `${friendlyPct}%`,
                      backgroundColor: factionColor(palette, candidate.friendly.factionTemplateId),
                    }}
                  />
                  <div className="flex-1 bg-[var(--text-muted)]" />
                </div>
                <div className="mt-1 flex items-center justify-between font-mono text-[10px] font-black tabular-nums">
                  <span>{formatNumber(candidate.friendly.totalWarfundValue)} WF</span>
                  <span>{formatNumber(candidate.enemy.totalWarfundValue)} WF</span>
                </div>
                <div className="mt-3 space-y-1.5">
                  {buckets.map((bucket) => (
                    <BalanceRow
                      key={bucket}
                      label={BUCKET_LABELS[bucket]}
                      friendly={`${formatNumber(candidate.friendly.bucketTotals[bucket].warfundValue)} WF (${formatNumber(bucketCount(candidate.friendly, bucket))})`}
                      enemy={`${formatNumber(candidate.enemy.bucketTotals[bucket].warfundValue)} WF (${formatNumber(bucketCount(candidate.enemy, bucket))})`}
                      suffix=""
                    />
                  ))}
                </div>
              </DetailPanel>

              <DetailPanel title="Warfund pool classes">
                <div className="space-y-1.5">
                  {POOL_CLASS_ORDER.map((pool) => {
                    const Icon = POOL_CLASS_ICONS[pool];
                    const active = pool === poolClass;
                    return (
                      <div
                        key={pool}
                        className={cn(
                          "flex items-center justify-between gap-2 border px-2.5 py-1.5 font-mono text-[10px]",
                          active
                            ? "border-[var(--border-hard)] bg-[var(--surface-muted)] font-black text-[var(--text)]"
                            : "border-transparent text-[var(--text-secondary)]",
                        )}
                      >
                        <span className="flex items-center gap-1.5">
                          <Icon className="h-3.5 w-3.5" />
                          {POOL_CLASS_LABELS[pool]}
                        </span>
                        <span className="tabular-nums">
                          <span className="text-[var(--text)]">
                            {formatNumber(candidate.friendly.branchCounts[pool])}
                          </span>
                          <span className="text-[var(--text-muted)]"> friendly / </span>
                          <span className="text-[var(--text-secondary)]">
                            {formatNumber(candidate.enemy.branchCounts[pool])}
                          </span>
                          <span className="text-[var(--text-muted)]"> enemy</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {candidate.friendly.assaultTeams.slice(0, 8).map((team) => (
                    <OpsTag key={team.commandNodeTemplateId}>
                      {team.name} x{formatNumber(team.count)}
                    </OpsTag>
                  ))}
                </div>
                <p className="border-t border-[var(--border)] pt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {unitType.label} uses the {poolLabel} pool.{" "}
                  {formatNumber(candidate.friendly.totalBranchATs)} friendly vs{" "}
                  {formatNumber(candidate.enemy.totalBranchATs)} enemy combat ATs.
                </p>
              </DetailPanel>
            </div>

            <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
                <h3 className="font-mono text-[10px] font-black uppercase tracking-[0.12em] text-[var(--text)]">
                  Resource ledger
                </h3>
                <span className="font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                  Weights: WF {weights.warfund}% / Material {weights.material}% / Activity{" "}
                  {weights.activity}%
                </span>
              </div>
              <TableWrap>
                <Table className="hng-table-compact min-w-[680px]">
                  <THead>
                    <TR>
                      <TH>Resource</TH>
                      <TH className="text-right">WF / unit</TH>
                      <TH className="text-right">Friendly</TH>
                      <TH className="text-right">Enemy</TH>
                      <TH className="text-right">Enemy WF</TH>
                      <TH className="text-right">Counter weight</TH>
                      <TH className="text-right">Weighted enemy WF</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {ledgerRows.map((row) => (
                      <TR key={row.id}>
                        <TD>
                          <div className="font-medium text-[var(--text)]">{row.label}</div>
                          <div className="font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                            {BUCKET_LABELS[row.bucket] ?? row.bucket}
                          </div>
                        </TD>
                        <TD className="text-right font-mono tabular-nums text-[var(--text-secondary)]">
                          {row.warfundValue > 0 ? formatNumber(row.warfundValue) : "-"}
                        </TD>
                        <TD className="text-right font-mono font-black tabular-nums text-[var(--text)]">
                          {formatNumber(row.friendlyCount)}
                        </TD>
                        <TD className="text-right font-mono font-black tabular-nums text-[var(--text)]">
                          {formatNumber(row.enemyCount)}
                        </TD>
                        <TD className="text-right font-mono tabular-nums text-[var(--text-secondary)]">
                          {row.enemyCount > 0 ? formatNumber(row.enemyValue) : "-"}
                        </TD>
                        <TD className="text-right font-mono tabular-nums text-[var(--text-secondary)]">
                          x{row.counterWeight}
                        </TD>
                        <TD className="text-right font-mono font-black tabular-nums text-[var(--text)]">
                          {row.weightedEnemyValue > 0 ? formatNumber(row.weightedEnemyValue) : "-"}
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </TableWrap>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AssaultTeamChips({
  teams,
}: {
  teams: Array<{ commandNodeTemplateId: number; name: string; count: number }>;
}) {
  if (teams.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {teams.map((team) => (
        <OpsTag key={team.commandNodeTemplateId}>
          {team.name} x{formatNumber(team.count)}
        </OpsTag>
      ))}
    </div>
  );
}

function PlanLineBadge({ value }: { value: string | null }) {
  if (!value) return <span className="font-mono text-[11px] text-[var(--text-muted)]">-</span>;
  const isRecommendedLine = value.startsWith("LINE ");
  const isSupplyLine = value === "SUPPLY LINE";
  const isDefensePool = value === "DEFENSE POOL";
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap border px-2 py-1 font-mono text-[10px] font-black uppercase leading-none tracking-[0.03em]",
        isRecommendedLine && "border-[var(--live)]/60 bg-[var(--live-tint)] text-[var(--live)]",
        isSupplyLine &&
          "border-[var(--skirmish)]/60 bg-[var(--skirmish-tint)] text-[var(--skirmish)]",
        isDefensePool && "border-[var(--border-hard)] bg-[var(--surface-muted)] text-[var(--text)]",
        !isRecommendedLine &&
          !isSupplyLine &&
          !isDefensePool &&
          "border-[var(--border)] text-[var(--text-secondary)]",
      )}
    >
      {value}
    </span>
  );
}

type AdvisorPlanFilter = "all" | "planned";

function AssaultBoardPanel({
  candidates,
  plan,
  unitType,
  role,
  focus,
  palette,
  expandedId,
  onToggleCandidate,
  onCommit,
  onToggleExcludedLine,
  excludedCandidates,
  onToggleExcludedBattle,
  ownedAtsTotal,
  excludedEnding,
  excludedUnreachable,
  emptyLabel,
}: {
  candidates: AdvisorCandidate[];
  plan: AdvisorAllocationPlan;
  unitType: AdvisorUnitType;
  role: AdvisorRole;
  focus: AdvisorFocus;
  palette: Palette;
  expandedId: string | null;
  onToggleCandidate: (candidateId: string) => void;
  onCommit: (candidateId: string, title: string, count: number) => void;
  onToggleExcludedLine: (candidateId: string, accessPointTemplateId: string) => void;
  excludedCandidates: AdvisorCandidate[];
  onToggleExcludedBattle: (candidateId: string) => void;
  ownedAtsTotal: number;
  excludedEnding: number;
  excludedUnreachable: number;
  emptyLabel: string;
}) {
  const [planFilter, setPlanFilter] = useState<AdvisorPlanFilter>("all");
  const [showAll, setShowAll] = useState(false);
  const planRowById = useMemo(
    () => new Map(plan.rows.map((row) => [row.candidateId, row])),
    [plan.rows],
  );
  const rankedById = useMemo(
    () =>
      new Map(candidates.map((candidate, index) => [candidate.id, { candidate, rank: index + 1 }])),
    [candidates],
  );
  const plannedEntries = useMemo(
    () =>
      plan.rows
        .map((row) => {
          const ranked = rankedById.get(row.candidateId);
          return ranked ? { candidate: ranked.candidate, rank: ranked.rank, planRow: row } : null;
        })
        .filter(
          (
            entry,
          ): entry is {
            candidate: AdvisorCandidate;
            rank: number;
            planRow: AdvisorAllocationRow;
          } => entry !== null,
        ),
    [plan.rows, rankedById],
  );
  const allEntries = useMemo(() => {
    const list = showAll ? candidates : candidates.slice(0, 12);
    return list.map((candidate, index) => ({
      candidate,
      rank: index + 1,
      planRow: planRowById.get(candidate.id),
    }));
  }, [candidates, planRowById, showAll]);
  const displayEntries = planFilter === "planned" ? plannedEntries : allEntries;
  const avgNetPerAt = plan.allocatedAts > 0 ? plan.expectedNetWarfund / plan.allocatedAts : 0;
  const stats = [
    {
      label: "ATs allocated",
      value: formatNumber(plan.allocatedAts),
      sub:
        plan.unallocatedAts > 0
          ? `${formatNumber(plan.totalAts)} requested // ${formatNumber(plan.unallocatedAts)} unallocated`
          : `${formatNumber(plan.totalAts)} requested`,
    },
    {
      label: "Engagements used",
      value: formatNumber(plan.battleCount),
      sub: plan.battleCount <= 1 ? "single engagement" : "spread across battles",
    },
    {
      label: "Expected gross WF",
      value: formatWarfunds(plan.expectedTotalWarfund),
      sub: `flat ${formatWarfunds(plan.expectedFlatWarfund)} + bounty ${formatWarfunds(plan.expectedBountyWarfund)}`,
    },
    {
      label: "Resupply investment",
      value: formatWarfunds(plan.expectedResupplyCost),
      sub: "pool-based use% x full resupply D",
    },
    {
      label: "Expected net WF",
      value: formatWarfunds(plan.expectedNetWarfund),
      sub: `ROI ${formatSignedPctValue(plan.expectedRoiPct)} // avg ${formatSignedNumber(avgNetPerAt)} per AT`,
    },
  ];

  return (
    <Panel
      title={`Assault Board // ${unitType.label}`}
      meta={
        <span className="font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
          {formatNumber(ownedAtsTotal)} committed by you // click a row for the full ledger
        </span>
      }
      bodyClassName=""
    >
      <div className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-sans text-[14px] font-black uppercase tracking-[0.01em] text-[var(--text)]">
              Distribution Plan
            </h3>
            <p className="mt-1.5 max-w-2xl text-[12px] leading-relaxed text-[var(--text-secondary)]">
              Greedy marginal allocation by expected net WF. Planned battles are marked inside the
              ranked list with their line, pool shift, captured share, net WF, and morale cost.
            </p>
          </div>
          <div className="inline-flex shrink-0 items-center border-2 border-[var(--border-hard)] bg-[var(--surface)]">
            <button
              type="button"
              aria-pressed={planFilter === "all"}
              onClick={() => setPlanFilter("all")}
              className={cn(
                "inline-flex h-9 cursor-pointer items-center gap-1.5 px-3 font-mono text-[10px] font-black uppercase tracking-[0.03em] transition-colors",
                planFilter === "all"
                  ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                  : "text-[var(--text)] hover:bg-[var(--surface-muted)]",
              )}
            >
              All ranked
              <span className="tabular-nums opacity-70">{formatNumber(candidates.length)}</span>
            </button>
            <button
              type="button"
              aria-pressed={planFilter === "planned"}
              onClick={() => setPlanFilter("planned")}
              className={cn(
                "inline-flex h-9 cursor-pointer items-center gap-1.5 border-l-2 border-[var(--border-hard)] px-3 font-mono text-[10px] font-black uppercase tracking-[0.03em] transition-colors",
                planFilter === "planned"
                  ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                  : "text-[var(--text)] hover:bg-[var(--surface-muted)]",
              )}
            >
              Planned only
              <span className="tabular-nums opacity-70">{formatNumber(plan.rows.length)}</span>
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-px border border-[var(--border)] bg-[var(--border)] sm:grid-cols-2 xl:grid-cols-5">
          {stats.map((stat) => (
            <MetricTile key={stat.label} label={stat.label} value={stat.value} hint={stat.sub} />
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
        <h3 className="font-sans text-[13px] font-black uppercase tracking-[0.01em] text-[var(--text)]">
          {planFilter === "planned"
            ? `Planned Deployments // ${unitType.label}`
            : `Ranked Battles // ${unitType.label}`}
        </h3>
        <span className="font-mono text-[10px] font-bold uppercase tracking-[0.03em] text-[var(--text-muted)]">
          {planFilter === "planned"
            ? `${formatNumber(plannedEntries.length)} PLANNED // SORTED BY EXPECTED NET WF`
            : `${formatNumber(candidates.length)} ELIGIBLE // ${showAll ? "ALL SHOWN" : "TOP 12 SHOWN"}`}
        </span>
      </div>

      {excludedEnding > 0 || excludedUnreachable > 0 ? (
        <div className="border-b border-[var(--border)] bg-[var(--surface-muted)] px-4 py-2.5 font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
          HIDDEN // {formatNumber(excludedEnding)} ENDING // {formatNumber(excludedUnreachable)}{" "}
          UNREACHABLE BY SUPPLY NETWORK
        </div>
      ) : null}
      {role === "air" ? (
        <div className="border-b border-[var(--border)] bg-[var(--surface-muted)] px-4 py-2.5 font-mono text-[10px] font-bold uppercase tracking-[0.03em] text-[var(--text-secondary)]">
          Battle line advice // Air units cannot choose specific lines; they are assigned randomly.
        </div>
      ) : null}

      {candidates.length === 0 ? (
        <div className="px-4 py-10 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
          {emptyLabel}
        </div>
      ) : displayEntries.length === 0 ? (
        <div className="px-4 py-10 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
          NO PLANNED DEPLOYMENTS FOR CURRENT FILTERS // SWITCH TO ALL RANKED
        </div>
      ) : (
        <>
          {displayEntries.map(({ candidate, rank, planRow }) => (
            <CandidateRow
              key={candidate.id}
              candidate={candidate}
              rank={rank}
              palette={palette}
              role={role}
              unitType={unitType}
              focus={focus}
              plannedCount={planRow?.count ?? 0}
              planRow={planRow}
              expanded={expandedId === candidate.id}
              onToggle={() => onToggleCandidate(candidate.id)}
              onCommit={(count) => onCommit(candidate.id, candidate.title, count)}
              onToggleExcludedLine={onToggleExcludedLine}
              onExcludeBattle={onToggleExcludedBattle}
            />
          ))}
          {planFilter === "all" && candidates.length > 12 ? (
            <div className="border-t-2 border-[var(--border-hard)] p-3">
              <button
                type="button"
                onClick={() => setShowAll((current) => !current)}
                className="inline-flex h-10 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 font-mono text-[10px] font-black uppercase tracking-[0.04em] text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
              >
                {showAll ? "SHOW TOP 12" : `SHOW ALL ${formatNumber(candidates.length)}`}
              </button>
            </div>
          ) : null}
        </>
      )}

      {excludedCandidates.length > 0 ? (
        <details className="group border-t-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-1 font-mono text-[11px] font-bold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
            <span>
              Excluded battles // {formatNumber(excludedCandidates.length)} // show to restore
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-2.5 space-y-2 border-t border-[var(--border)] pt-2.5">
            <p className="font-mono text-[10px] font-bold uppercase leading-relaxed tracking-[0.03em] text-[var(--text-muted)]">
              Excluded battles are removed from advisor rankings and plans for this war. Restore any
              battle below.
            </p>
            {excludedCandidates.map((candidate) => (
              <div
                key={candidate.id}
                className="flex flex-wrap items-center justify-between gap-3 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 py-2.5"
              >
                <div className="min-w-0">
                  <div className="truncate font-sans text-[13px] font-black uppercase leading-tight tracking-[-0.01em] text-[var(--text)]">
                    {candidate.title}
                  </div>
                  <div className="mt-1 font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                    {candidate.subtitle}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onToggleExcludedBattle(candidate.id)}
                  aria-label={`Include ${candidate.title} in advisor recommendations`}
                  title="Restore this battle to advisor rankings and plans"
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[10px] font-black uppercase tracking-[0.03em] text-[var(--text)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                >
                  Include battle
                </button>
              </div>
            ))}
          </div>
        </details>
      ) : null}

      <details className="group border-t-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-1 font-mono text-[11px] font-bold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
          <span>How this plan is calculated</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" />
        </summary>
        <div className="mt-2.5 space-y-2 border-t border-[var(--border)] pt-2.5 font-mono text-[11px] font-bold uppercase leading-relaxed tracking-[0.02em] text-[var(--text-muted)]">
          <p>
            Greedy marginal allocation: each AT goes where the next expected WF gain is highest.
            Marginal gain = flat p + win% x v (per AT, undiluted) + the next bounty share slice.
          </p>
          <p>
            Adding x ATs enlarges the friendly resource pool, so per-AT consumption falls as x
            grows. Expected bounty is tied to the group&apos;s own expected resupply loss x
            calibrated class parity (KD and matchup); flat bonuses scale with the group&apos;s
            expected use fraction. Greedy allocation maximises expected net WF, prefers starting
            battles / skirmishes / emergency running battles, and uses non-emergency running battles
            only as a fallback when no other positive placement remains.
          </p>
          <p>
            Every allocated AT spends 20 morale on entry in skirmish or assault; net result is -10
            on a win and -20 on a loss, so expected net is 10 x win% + 20 x (1 - win%), with
            recovery shown at 0.15 morale/min.
          </p>
          <p>
            Resupply investment = auto-estimated AT consumption x full resupply D per AT; net WF =
            gross WF - resupply investment.
          </p>
          <p>
            Specialist stacking caps per battle: recon 2, paratroopers 2, pilots 3, armor 4 (6 if no
            friendly infantry AT is present); infantry is uncapped. Extra ATs beyond caps stay
            unallocated instead of being stacked into one match.
          </p>
          {plan.unallocatedAts > 0 ? (
            <p className="text-[var(--text-secondary)]">
              Unallocated: {formatNumber(plan.unallocatedAts)} ATs had no positive expected WF gain
              in current filters.
            </p>
          ) : null}
        </div>
      </details>
    </Panel>
  );
}

function CommitmentCountCell({
  count,
  requested,
  onSetCount,
}: {
  count: number;
  requested: number;
  onSetCount: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(count));
  useEffect(() => {
    setDraft(String(count));
  }, [count]);
  const applyDraft = () => {
    if (draft.trim() === "") {
      onSetCount(0);
      setDraft("0");
      return;
    }
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(count));
      return;
    }
    const clamped = Math.min(999, Math.max(0, Math.round(parsed)));
    onSetCount(clamped);
    setDraft(String(clamped));
  };
  return (
    <div className="flex items-center justify-end gap-1">
      <Input
        type="number"
        min={0}
        max={999}
        step={1}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={applyDraft}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        aria-label="Your AT count for this unit type"
        title="Manually set how many ATs of this unit type are yours in this engagement."
        className="h-9 w-16 px-1.5 text-right font-black tabular-nums"
      />
      <span className="font-mono text-[10px] font-bold text-[var(--text-muted)]">
        / {formatNumber(requested)}
      </span>
    </div>
  );
}

function DeploymentCommitmentsCard({
  commitments,
  snapshot,
  engagementOptions,
  onClear,
  onRemoveAt,
  onSetCount,
  onAddManual,
}: {
  commitments: AdvisorDeploymentCommitment[];
  snapshot: Snapshot | null | undefined;
  engagementOptions: Array<{ id: string; title: string; label: string }>;
  onClear: (key: string) => void;
  onRemoveAt: (key: string, unitTypeId: string) => void;
  onSetCount: (key: string, unitTypeId: string, value: number) => void;
  onAddManual: (candidateId: string, title: string, unitTypeId: string, requested: number) => void;
}) {
  const [manualEngagementId, setManualEngagementId] = useState(engagementOptions[0]?.id ?? "");
  const [manualUnitTypeId, setManualUnitTypeId] = useState(defaultUnitTypeForRole("infantry").id);
  const [manualCount, setManualCount] = useState("1");
  useEffect(() => {
    if (
      engagementOptions.length > 0 &&
      !engagementOptions.some((option) => option.id === manualEngagementId)
    ) {
      setManualEngagementId(engagementOptions[0].id);
    }
  }, [engagementOptions, manualEngagementId]);
  const manualCountValue = Math.min(
    999,
    Math.max(1, Math.round(Number.isFinite(Number(manualCount)) ? Number(manualCount) : 1)),
  );
  const addManual = () => {
    const engagement = engagementOptions.find((option) => option.id === manualEngagementId);
    if (!engagement) return;
    onAddManual(engagement.id, engagement.title, manualUnitTypeId, manualCountValue);
  };
  const sortedCommitments = [...commitments].sort((a, b) => a.title.localeCompare(b.title));
  const totalAtsCommitted = commitments.reduce((sum, commitment) => sum + commitment.ats.length, 0);

  return (
    <Panel
      title="Your Deployment Commitments"
      meta={
        <>
          <OpsTag tone="solid">Yours</OpsTag>
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
            {formatNumber(commitments.length)} cities // {formatNumber(totalAtsCommitted)} AT types
          </span>
        </>
      }
      bodyClassName=""
    >
      <div className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-4 sm:px-5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[11px] font-black uppercase tracking-[0.06em] text-[var(--text)]">
            Add any AT type manually
          </span>
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.03em] text-[var(--text-muted)]">
            One combined entry per city
          </span>
        </div>
        <div className="grid gap-2 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_78px_auto] md:items-end">
          <label className="flex min-w-0 flex-col gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.04em]">
            <span className="text-[var(--text-secondary)]">Engagement</span>
            <Select
              value={manualEngagementId}
              onChange={(event) => setManualEngagementId(event.target.value)}
              aria-label="Manual commitment engagement"
            >
              {engagementOptions.length === 0 ? (
                <option value="">No active engagements</option>
              ) : null}
              {engagementOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex min-w-0 flex-col gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.04em]">
            <span className="text-[var(--text-secondary)]">AT type</span>
            <Select
              value={manualUnitTypeId}
              onChange={(event) => setManualUnitTypeId(event.target.value)}
              aria-label="Manual commitment AT type"
            >
              {ADVISOR_ROLES.map((roleEntry) => (
                <optgroup key={roleEntry.value} label={roleEntry.label}>
                  {ADVISOR_UNIT_TYPES.filter((unit) => unit.role === roleEntry.value).map(
                    (unit) => (
                      <option key={unit.id} value={unit.id}>
                        {unit.label}
                      </option>
                    ),
                  )}
                </optgroup>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.04em]">
            <span className="text-[var(--text-secondary)]">Commit</span>
            <Input
              type="number"
              min={1}
              max={999}
              value={manualCount}
              onChange={(event) => setManualCount(event.target.value)}
              aria-label="Manual commitment AT count"
              className="px-2 text-right font-black tabular-nums"
            />
          </label>
          <button
            type="button"
            onClick={addManual}
            disabled={engagementOptions.length === 0}
            className="inline-flex h-10 cursor-pointer items-center justify-center whitespace-nowrap border-2 border-[var(--border-hard)] bg-[var(--accent)] px-3.5 font-mono text-[10px] font-black uppercase tracking-[0.03em] text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Add AT type
          </button>
        </div>
        <p className="mt-2.5 font-mono text-[10px] font-bold uppercase leading-relaxed tracking-[0.02em] text-[var(--text-muted)]">
          Add any AT type to any active engagement. Committed ATs above Your ATs are projected into
          battle math immediately; cities stay eligible for new recommendations.
        </p>
      </div>

      {commitments.length === 0 ? (
        <div className="px-4 py-9 text-center font-mono text-[11px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
          NO DEPLOYMENT COMMITMENTS YET // ADD ANY AT TYPE ABOVE
        </div>
      ) : (
        <div className="space-y-3 p-4">
          {sortedCommitments.map((commitment) => (
            <div
              key={commitment.key}
              className="w-full border-2 border-[var(--border-hard)] bg-[var(--surface)]"
            >
              <div className="flex items-start justify-between gap-2 border-b border-[var(--border)] px-3 py-2.5">
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="truncate font-sans text-[14px] font-black uppercase leading-tight tracking-[-0.01em] text-[var(--text)]">
                      {commitment.title}
                    </div>
                    <CopyButton
                      value={commitment.title}
                      label={`town name ${commitment.title}`}
                      className="h-6 w-6 shadow-none"
                      iconClassName="h-3 w-3"
                    />
                  </div>
                  <div className="mt-1 font-mono text-[10px] font-bold uppercase tracking-[0.03em] text-[var(--text-muted)]">
                    {commitment.ats.length} AT TYPE(S) // ONE ENTRY FOR THIS CITY // MANUAL AT
                    COUNTS
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onClear(commitment.key)}
                  title="Clear this city commitment and all its AT types."
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 font-mono text-[10px] font-black uppercase tracking-[0.03em] text-[var(--text)] hover:bg-[var(--surface-muted)]"
                >
                  <Trash2 className="h-3 w-3" />
                  CLEAR CITY
                </button>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {commitment.ats.map((at) => {
                  const unitLabel =
                    ADVISOR_UNIT_TYPES.find((unit) => unit.id === at.unitTypeId)?.label ??
                    at.unitTypeId;
                  const poolClass = poolClassForUnitType(at.unitTypeId);
                  const poolLabel = POOL_CLASS_LABELS[poolClass];
                  const live = advisorCommitmentLiveInfo(snapshot, commitment, at.unitTypeId);
                  const poolCount = live?.poolCount ?? 0;
                  const ownedCount = at.atCount;
                  const confirmed = ownedCount >= at.requested;
                  const partial = ownedCount > 0 && !confirmed;
                  const statusLabel = confirmed ? "CONFIRMED" : partial ? "PARTIAL" : "WAITING";
                  const sharePct =
                    ownedCount > 0 && poolCount > 0
                      ? Math.min(100, (Math.min(ownedCount, poolCount) / poolCount) * 100)
                      : null;
                  const pending = Math.max(0, at.requested - at.atCount);
                  const statusBg = confirmed
                    ? "var(--accent)"
                    : partial
                      ? "var(--skirmish-tint)"
                      : "var(--surface)";
                  const statusFg = confirmed
                    ? "var(--accent-fg)"
                    : partial
                      ? "var(--skirmish)"
                      : "var(--text)";
                  return (
                    <div key={at.unitTypeId} className="px-3 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[11px] font-black uppercase tracking-[0.03em] text-[var(--text)]">
                            {unitLabel}
                          </span>
                          <span
                            className="inline-flex items-center whitespace-nowrap border border-[var(--border-hard)] px-2 py-1 font-mono text-[10px] font-black uppercase leading-none tracking-[0.03em]"
                            style={{ backgroundColor: statusBg, color: statusFg }}
                            title={
                              confirmed
                                ? "Your manual AT count meets or exceeds the committed count."
                                : partial
                                  ? "Your manual AT count is below the committed count."
                                  : "Enter how many ATs of this unit type are yours in the engagement."
                            }
                          >
                            {statusLabel}
                          </span>
                          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.03em] text-[var(--text-muted)]">
                            {poolLabel} pool
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="flex items-baseline gap-1.5 font-mono">
                            <span className="text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                              Committed
                            </span>
                            <span className="text-[13px] font-black tabular-nums text-[var(--text)]">
                              x{formatNumber(at.requested)}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => onRemoveAt(commitment.key, at.unitTypeId)}
                            aria-label={`Remove ${unitLabel} from ${commitment.title}`}
                            title={`Remove ${unitLabel} from this city commitment.`}
                            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 font-mono text-[10px] font-black uppercase tracking-[0.03em] text-[var(--text)] hover:bg-[var(--surface-muted)]"
                          >
                            <Trash2 className="h-3 w-3" />
                            Remove
                          </button>
                        </div>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-end justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                            Your ATs
                          </span>
                          <CommitmentCountCell
                            count={at.atCount}
                            requested={at.requested}
                            onSetCount={(value) => onSetCount(commitment.key, at.unitTypeId, value)}
                          />
                        </div>
                        <div className="text-right font-mono text-[10px] font-bold uppercase tracking-[0.02em] text-[var(--text-muted)]">
                          <span className="text-[12px] font-black tabular-nums text-[var(--text)]">
                            {formatNumber(poolCount)}
                          </span>{" "}
                          pool //{" "}
                          <span className="text-[11px] font-black tabular-nums text-[var(--text)]">
                            {sharePct === null ? "-" : `${sharePct.toFixed(1)}%`}
                          </span>{" "}
                          share
                        </div>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.03em] text-[var(--text-muted)]">
                        <span>
                          {live
                            ? `${formatNumber(live.unitCount)} of type in mission`
                            : "Engagement not live"}
                        </span>
                        {pending > 0 ? (
                          <span className="text-[var(--text-secondary)]">
                            +{formatNumber(pending)} committed projected into pool
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <details className="group border-t-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-1 font-mono text-[11px] font-bold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
          <span>How commitments &amp; projections work</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" />
        </summary>
        <div className="mt-2.5 space-y-2 border-t border-[var(--border)] pt-2.5 font-mono text-[11px] font-bold uppercase leading-relaxed tracking-[0.02em] text-[var(--text-muted)]">
          <p>
            Your AT counts are manual and never change automatically from live updates. Edit Your
            ATs for each unit type; your existing share follows your count divided by the current
            friendly pool. Committed ATs above your manual count are projected into the battle pool
            immediately as if already sent, so calculations and recommendations update without
            waiting for live data. Each city has one combined entry and stays eligible for fresh
            recommendations and plan slots.
          </p>
          <p>
            Live updates refresh the current pool and the live count of that unit type in the
            mission, but they do not modify your count or commitments. Clear a city to remove all
            its AT types.
          </p>
        </div>
      </details>
    </Panel>
  );
}

export function AdvisorView({ latest, latestError, latestLoading, palette }: AdvisorViewProps) {
  const [section, setSection] = useState<AdvisorSection>(advisorSectionFromLocation);
  const [initialSettings] = useState(readStoredAdvisorSettings);
  const initialFactionId = initialSettings.factionId ?? 1;
  const initialRole = initialSettings.role ?? "infantry";
  const [factionId, setFactionId] = useState(initialFactionId);
  const [role, setRole] = useState<AdvisorRole>(initialRole);
  const [unitTypeId, setUnitTypeId] = useState(() =>
    initialSettings.unitTypeId
      ? initialSettings.unitTypeId
      : defaultUnitTypeForRole(initialRole).id,
  );
  const [opponentFactionId, setOpponentFactionId] = useState(() => {
    const storedOpponent = initialSettings.opponentFactionId ?? 0;
    return storedOpponent === initialFactionId ? 0 : storedOpponent;
  });
  const [mode, setMode] = useState<AdvisorEngagementMode>(() => {
    const storedMode = initialSettings.mode ?? "all";
    return initialRole === "air" && storedMode === "skirmish" ? "all" : storedMode;
  });
  const [deployCount, setDeployCount] = useState(initialSettings.deployCount ?? 1);
  const [veteran, setVeteran] = useState(initialSettings.veteran ?? false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [commitments, setCommitments] =
    useState<AdvisorDeploymentCommitment[]>(readStoredCommitments);
  const [lineExclusions, setLineExclusions] =
    useState<AdvisorLineExclusions>(readStoredLineExclusions);
  const [excludedBattles, setExcludedBattles] = useState<string[]>(readStoredExcludedBattles);
  const warKey = latest?.wars?.[0]?.id ?? "live";
  const scopedLineExclusions = useMemo<AdvisorLineExclusions>(() => {
    const prefix = `${warKey}:`;
    const scoped: AdvisorLineExclusions = {};
    for (const [key, ids] of Object.entries(lineExclusions)) {
      if (key.startsWith(prefix)) scoped[key.slice(prefix.length)] = ids;
    }
    return scoped;
  }, [lineExclusions, warKey]);

  useEffect(() => {
    const onPopState = () => setSection(advisorSectionFromLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const target = `/advisor/${section}`;
    if (window.location.pathname !== target) {
      window.history.replaceState(null, "", target + window.location.search + window.location.hash);
    }
  }, [section]);

  const changeSection = (value: string) => {
    if (!isAdvisorSection(value)) return;
    setSection(value);
    const target = `/advisor/${value}`;
    if (window.location.pathname !== target) {
      window.history.pushState(null, "", target + window.location.search + window.location.hash);
    }
  };

  const selectedUnitType = useMemo(() => resolveUnitType(role, unitTypeId), [role, unitTypeId]);
  const selectedPoolClass = poolClassForUnitType(selectedUnitType.id);
  const currentWarMap = latest?.warMap;
  const factionCommitments = useMemo(
    () =>
      commitments.filter(
        (commitment) =>
          commitment.factionTemplateId === factionId && (commitment.warId ?? "live") === warKey,
      ),
    [commitments, factionId, warKey],
  );
  const engagementOptions = useMemo(() => {
    const warMap = currentWarMap;
    if (!warMap) return [];
    const battles = (warMap.battleResources ?? []).map((battle) => {
      const title =
        BATTLEFIELDS_BY_ID.get(battle.battlefieldId)?.name ?? `Battlefield ${battle.battlefieldId}`;
      return { id: `battle:${battle.battlefieldId}`, title, label: title };
    });
    const skirmishes = buildSkirmishRows(warMap.skirmishes, [...BATTLEFIELDS_BY_ID.values()]).map(
      (row) => {
        const title = `${row.from.name} - ${row.to.name}`;
        return { id: `skirmish:${row.id}`, title, label: title };
      },
    );
    return [...battles, ...skirmishes].sort((a, b) => a.title.localeCompare(b.title));
  }, [currentWarMap]);
  const selectedPoolCommitments = useMemo(
    () =>
      factionCommitments.filter((commitment) =>
        commitment.ats.some((at) => poolClassForUnitType(at.unitTypeId) === selectedPoolClass),
      ),
    [factionCommitments, selectedPoolClass],
  );
  const ownedAtsTotal = useMemo(
    () =>
      factionCommitments.reduce(
        (sum, commitment) =>
          sum +
          commitment.ats.reduce(
            (atSum, at) =>
              poolClassForUnitType(at.unitTypeId) === selectedPoolClass
                ? atSum + Math.max(at.atCount, at.requested)
                : atSum,
            0,
          ),
        0,
      ),
    [factionCommitments, selectedPoolClass],
  );

  const result = useMemo(
    () =>
      buildAdvisorCandidates(
        latest,
        factionId,
        role,
        unitTypeId,
        ADVISOR_FOCUS,
        {
          opponentFactionId,
          mode,
          veteran,
        },
        selectedPoolCommitments,
        scopedLineExclusions,
      ),
    [
      factionId,
      latest,
      mode,
      opponentFactionId,
      role,
      scopedLineExclusions,
      selectedPoolCommitments,
      unitTypeId,
      veteran,
    ],
  );
  const roleMeta = ADVISOR_ROLES.find((entry) => entry.value === role) ?? ADVISOR_ROLES[0];
  const focusMeta =
    ADVISOR_FOCUSES.find((entry) => entry.value === ADVISOR_FOCUS) ?? ADVISOR_FOCUSES[0];
  const unitType = result.unitType;
  const poolLabel = POOL_CLASS_LABELS[poolClassForUnitType(unitType.id)];
  const unitTypeOptions = unitTypesForRole(role);
  const highlights = useMemo(() => unitCounterHighlights(unitType.id), [unitType.id]);
  const unitEcon = useMemo(
    () => unitEconomicsFor(unitType.id, factionId),
    [factionId, unitType.id],
  );
  const veteranMultiplier = veteran ? VETERAN_WARFUND_MULTIPLIER : 1;
  const excludedBattleKeySet = useMemo(() => new Set(excludedBattles), [excludedBattles]);
  const candidates = useMemo(
    () =>
      result.candidates.filter(
        (candidate) => !excludedBattleKeySet.has(`${warKey}:${candidate.id}`),
      ),
    [excludedBattleKeySet, result.candidates, warKey],
  );
  const excludedCandidates = useMemo(
    () =>
      result.candidates.filter((candidate) =>
        excludedBattleKeySet.has(`${warKey}:${candidate.id}`),
      ),
    [excludedBattleKeySet, result.candidates, warKey],
  );
  const allocationPlan = useMemo(
    () => buildAllocationPlan(candidates, deployCount),
    [candidates, deployCount],
  );
  const summary = result.summary;
  const opponentOptions = FACTIONS.filter((faction) => faction.templateId !== factionId);
  const opponentLabel =
    opponentFactionId > 0 ? ` VS ${factionLabel(opponentFactionId).toUpperCase()}` : "";
  const modeLabel =
    mode === "skirmish" ? "SKIRMISHES" : mode === "battle" ? "BATTLES" : "ENGAGEMENTS";
  const weightPct = {
    warfund: Math.round(result.weights.warfund * 100),
    material: Math.round(result.weights.material * 100),
    activity: Math.round(result.weights.activity * 100),
  };
  const referenceSections: ReferenceSectionData[] = [
    {
      title: "Unit Counter Profile",
      tag: `${roleMeta.label} // ${poolLabel} pool`,
      items: [
        {
          label: `${unitType.label} // ${roleMeta.label}`,
          body: unitType.summary,
        },
        {
          label: `Flat pay & full resupply // veteran x${veteranMultiplier}`,
          body: `Participation p ${formatNumber(unitEcon.participationBonus)} // Victory v ${formatNumber(unitEcon.victoryBonus)} // Full resupply D ${formatNumber(unitEcon.fullResupplyCost)} // Break-even bounty at full use: ${formatNumber(Math.max(0, unitEcon.fullResupplyCost - veteranMultiplier * unitEcon.participationBonus))} loss / ${formatNumber(Math.max(0, unitEcon.fullResupplyCost - veteranMultiplier * (unitEcon.participationBonus + unitEcon.victoryBonus)))} win. ${
            veteranMultiplier * unitEcon.participationBonus >= unitEcon.fullResupplyCost
              ? "Participation bonus alone covers full resupply if p is paid."
              : veteranMultiplier * (unitEcon.participationBonus + unitEcon.victoryBonus) >=
                  unitEcon.fullResupplyCost
                ? "Win bonus plus p covers full resupply."
                : "Kill bounties must cover the resupply gap."
          }`,
        },
        {
          label: "Strong targets",
          body: highlights.strong.map((target) => `${target.label} x${target.weight}`).join(" / "),
        },
        {
          label: "Weak / avoid targets",
          body: highlights.weak.map((target) => `${target.label} x${target.weight}`).join(" / "),
        },
      ],
    },
    {
      title: "Score Model",
      tag: `${focusMeta.label} // POC`,
      items: [
        {
          label: `Overall = (WF ${weightPct.warfund}% + Material ${weightPct.material}% + Activity ${weightPct.activity}%) x State x Morale`,
          body: "Score focus is fixed to Warfund farm: Warfund 75%, Material 15%, Activity 10% for every role. Participation bonus for infantry does not require a win, but infantry kill rewards are diluted by the infantry pool; other roles only earn the victory bonus. WF score is min-max normalised expected net WF across current options, so moderate net WF differences can move it a lot. State factor: 0.35 running, 0.78 starting, 0.85 skirmish, 0.95 emergency (LOW FRIENDLY RESOURCES). Morale factor is ~0.90-0.95 by expected morale loss. Expanded rows show the full breakdown.",
        },
        {
          label: "Warfund score",
          body: "Min-max normalised expected net WF per AT among current options: flat p + win% x v + tier-weighted bounty share - expected resupply cost (use% x D). Bounty expectation uses only the assumed destroyed share of enemy resources, not the whole enemy stockpile. 100 = best net option, 0 = worst. Each enemy resource gets its own counter weight for the selected unit (shown in the expanded Resource Ledger). Examples: heavy armor vs medium armor 1.15x, light armor vs medium armor 0.35x, tanks vs heavy fighters 0.04-0.05x, tanks/planes vs armored cars 1.2-1.4x. Recon planes are deliberately low-weight (0.03x for ground units, 0.45-0.5x for fighters) because they contribute little battle strength.",
        },
        {
          label: "Estimated win probability",
          body: "Faction war win rate (battlesWon / battlesWon+battlesLost) + 0.22 x equipment favor + 20% if defending / -20% if attacking, clamped 5-95%. Equipment favor = 0.55 x material balance (-1..1) + 0.35 x tier fit; tier fit compares the selected unit's average counter weight against the enemy resource mix to neutral 0.85, scaled by 0.45.",
        },
        {
          label: "Material edge score",
          body: "Friendly remaining resource WF value versus enemy remaining resource WF value, centered at 50. Positive means your side already has more material in the battle.",
        },
        {
          label: "Activity score & running penalty",
          body: "Running assaults score 15 activity with no player-count bonus and take a 0.35x overall penalty because joining an ongoing battle is usually a bad idea. Starting battles score 20 with a 0.78x penalty. Supply-line skirmishes score 25 with a 0.85x penalty.",
        },
        {
          label: "Critical-resource exception, ending & reachability",
          body: "Ending action games are excluded outright. Running and starting battles soften to 40 activity and 0.95x overall only when friendly remaining resources are critically low (<=10,000 WF or <=25% of enemy WF) for emergency reinforcement. The distribution plan also avoids non-emergency running battles, using them only after preferred starting/skirmish/emergency placements are exhausted. Cities/lines with no friendly reinforcement path from an owned major city through friendly battlefields and supply lines are excluded.",
        },
        {
          label: "Morale score penalty",
          body: "Expected net morale loss is 10 x win% + 20 x (1 - win%) (equivalent to -10 win / -20 loss). Overall is multiplied by 1 - 0.10 x (expected loss / 20), so low-win-chance battles are slightly less attractive because they burn more morale.",
        },
        {
          label: "Distribution plan",
          body: "For N ATs, greedy marginal allocation maximises expected gross WF: x * (p + win% x v) + E * x / (P + x). Flat bonuses are per-AT and undiluted; bounty share dilutes as the pool grows. Each AT goes where its marginal gain is highest under fixed enemy pools and unchanged win odds. ATs committed to your deployments reduce the remaining number of ATs to allocate.",
        },
        {
          label: "Deployment commitments",
          body: "Use Send xN or Mark as my deployment to record ATs you are putting into an engagement, then manually enter your AT count for that specific unit type in the commitments panel. Counts never update automatically from live data; existing share = your ATs / current pool. Your existing ATs are included in plan shares and the battle stays in rankings, so it can still be recommended for more ATs.",
        },
        {
          label: "Resupply investment & Veteran",
          body: "You only resupply resources actually spawned/consumed, not the full AT every battle. Consumption is pool-based: expected friendly spawn demand (skirmish 5k WF, starting 12k WF, running 8k + 14k x players/36 WF; split 70% infantry/recon, 22% armor, 8% air, then scaled by class spawn rate: infantry 1.0, armor 0.8, recon 0.2, pilot 0.3, paratrooper 0.15) is compared with how many friendly resources of each type are already present in the battle pool plus your own AT. Bucket depletion = min(1, demand x share / pool); your AT's use% is the WF-weighted average across its own resource composition. More existing resources in that bucket = lower consumption. Expected resupply cost = use% x full resupply D; net WF = gross - resupply. Participation/victory bonuses are scaled by min(1, use% / 100%) because a barely-used AT is less likely to earn full bonus. Distribution plan caps specialist stacking per battle (recon 2, para 2, pilot 3, armor 4; 6 if no friendly infantry is present). Veteran multiplies Warfund rewards by 1.75 and does not change resupply cost.",
        },
      ],
    },
    {
      title: "Tag Legend",
      tag: "What tags mean",
      items: [
        {
          label: "UNDERDOG",
          body: "Your faction's remaining resource WF value is at least 20% below the enemy's in this engagement. MATERIAL EDGE is the reverse (at least 20% above).",
        },
        {
          label: "ARMOR-HEAVY / AIR PRESENT",
          body: "Enemy armor is at least 45% of enemy remaining WF value; enemy air is at least 15%. Treat these as target-composition warnings for your selected unit tier.",
        },
        {
          label: "LOW / HEAVY INFANTRY POOL",
          body: "Friendly infantry ATs already in the mission: 8 or fewer = LOW; 25 or more = HEAVY. Smaller pools keep more of each kill reward for you.",
        },
        {
          label: "RUNNING / SKIRMISH",
          body: "RUNNING = action server live with players (0.35x advice penalty; 0.95x if LOW FRIENDLY RESOURCES). SKIRMISH = supply-line skirmish (0.85x). Unmarked assault battles are starting battles (0.78x penalty).",
        },
        {
          label: "DEFENDING / ATTACKING",
          body: "DEFENDING = your faction owns the battlefield/line (win model +20%); ATTACKING = enemy owns it (win model -20%).",
        },
        {
          label: "P COVERS RESUPPLY / LOW FRIENDLY RESOURCES",
          body: "P COVERS RESUPPLY = participation bonus p alone is at least full resupply D (if p is paid). LOW FRIENDLY RESOURCES = starting battle eligible for the emergency-reinforcement exception (friendly WF <=10,000 or <=25% of enemy WF).",
        },
        {
          label: "PLAN xN / TOP PICK / SEND xN / YOUR xN",
          body: "PLAN xN = number of ATs the distribution plan assigns here. TOP PICK = highest overall score under current settings. SEND xN marks N ATs of the selected unit type as your deployment commitment to this engagement; enter your AT count manually in the commitments panel. YOUR xN = existing ATs of the selected pool class credited to you by your commitments, included in your total share and plan shares; a plan row marked “Includes your xN” already counts those ATs. The battle stays eligible for adding more ATs.",
        },
      ],
    },
  ];

  const changeFaction = (value: string) => {
    const next = Number(value);
    if (next === 1 || next === 2 || next === 3) {
      setFactionId(next);
      if (opponentFactionId === next) setOpponentFactionId(0);
      setExpandedId(null);
    }
  };

  const changeRole = (value: string) => {
    if (ADVISOR_ROLES.some((entry) => entry.value === value)) {
      const nextRole = value as AdvisorRole;
      setRole(nextRole);
      setUnitTypeId(defaultUnitTypeForRole(nextRole).id);
      if (nextRole === "air" && mode === "skirmish") {
        setMode("all");
      }
      setExpandedId(null);
    }
  };

  const changeUnitType = (value: string) => {
    if (unitTypeOptions.some((unit) => unit.id === value)) {
      setUnitTypeId(value);
      setExpandedId(null);
    }
  };

  const changeOpponent = (value: string) => {
    const next = Number(value);
    if (
      next === 0 ||
      (next !== factionId && FACTIONS.some((faction) => faction.templateId === next))
    ) {
      setOpponentFactionId(next);
      setExpandedId(null);
    }
  };

  const changeMode = (value: string) => {
    if (ENGAGEMENT_MODES.some((entry) => entry.value === value)) {
      setMode(value as AdvisorEngagementMode);
      setExpandedId(null);
    }
  };

  const changeDeployCount = (value: string) => {
    if (value === "") {
      setDeployCount(1);
      return;
    }
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      setDeployCount(Math.min(999, Math.max(1, Math.round(parsed))));
    }
  };

  const setDeployPreset = (value: number) => {
    setDeployCount(value);
  };

  const addCommitment = (
    candidateId: string,
    title: string,
    addUnitTypeId: string,
    requested: number,
  ) => {
    if (!latest) return;
    const count = Math.min(
      999,
      Math.max(1, Math.round(Number.isFinite(requested) ? requested : 1)),
    );
    const now = Date.now();
    const warId = latest.wars?.[0]?.id ?? "live";
    setCommitments((current) => {
      const existing = current.find(
        (entry) =>
          entry.factionTemplateId === factionId &&
          entry.candidateId === candidateId &&
          (entry.warId ?? "live") === warId,
      );
      if (existing) {
        const hasType = existing.ats.some((at) => at.unitTypeId === addUnitTypeId);
        const ats = hasType
          ? existing.ats.map((at) =>
              at.unitTypeId === addUnitTypeId
                ? { ...at, requested: Math.min(999, at.requested + count) }
                : at,
            )
          : [...existing.ats, { unitTypeId: addUnitTypeId, requested: count, atCount: 0 }];
        return current.map((entry) =>
          entry.key === existing.key ? { ...entry, title, ats, updatedAt: now } : entry,
        );
      }
      return [
        ...current,
        createAdvisorCommitment(latest, factionId, candidateId, title, addUnitTypeId, count, now),
      ].slice(-300);
    });
  };

  const commitCandidate = (candidateId: string, title: string, requested: number) => {
    addCommitment(candidateId, title, unitType.id, requested);
    setExpandedId(null);
  };

  const clearCommitment = (key: string) => {
    setCommitments((current) => current.filter((entry) => entry.key !== key));
  };

  const removeCommitmentAt = (key: string, unitTypeIdToRemove: string) => {
    const now = Date.now();
    setCommitments((current) =>
      current.flatMap((entry) => {
        if (entry.key !== key) return [entry];
        const ats = entry.ats.filter((at) => at.unitTypeId !== unitTypeIdToRemove);
        if (ats.length === 0) return [];
        return [{ ...entry, ats, updatedAt: now }];
      }),
    );
    setExpandedId(null);
  };

  const setCommitmentCount = (key: string, unitTypeIdToSet: string, value: number) => {
    const now = Date.now();
    const atCount = Math.min(999, Math.max(0, Math.round(value)));
    setCommitments((current) =>
      current.map((entry) =>
        entry.key === key
          ? {
              ...entry,
              ats: entry.ats.map((at) =>
                at.unitTypeId === unitTypeIdToSet ? { ...at, atCount } : at,
              ),
              updatedAt: now,
            }
          : entry,
      ),
    );
  };

  const toggleExcludedBattle = (candidateId: string) => {
    const key = `${warKey}:${candidateId}`;
    setExcludedBattles((current) =>
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key].sort(),
    );
    setExpandedId((current) => (current === candidateId ? null : current));
  };

  const toggleExcludedLine = (candidateId: string, accessPointTemplateId: string) => {
    const key = `${warKey}:${candidateId}`;
    setLineExclusions((current) => {
      const existing = current[key] ?? [];
      const next = existing.includes(accessPointTemplateId)
        ? existing.filter((id) => id !== accessPointTemplateId)
        : [...existing, accessPointTemplateId];
      const copy = { ...current };
      if (next.length > 0) copy[key] = [...new Set(next)].sort();
      else delete copy[key];
      return copy;
    });
  };

  useEffect(() => {
    try {
      window.localStorage.setItem(ADVISOR_COMMITMENTS_STORAGE_KEY, JSON.stringify(commitments));
    } catch {
      // ignore storage failures
    }
  }, [commitments]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        ADVISOR_LINE_EXCLUSIONS_STORAGE_KEY,
        JSON.stringify(lineExclusions),
      );
    } catch {
      // ignore storage failures
    }
  }, [lineExclusions]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        ADVISOR_EXCLUDED_BATTLES_STORAGE_KEY,
        JSON.stringify(excludedBattles),
      );
    } catch {
      // ignore storage failures
    }
  }, [excludedBattles]);

  useEffect(() => {
    try {
      const settings: StoredAdvisorSettings = {
        factionId,
        role,
        unitTypeId,
        opponentFactionId,
        mode,
        deployCount,
        veteran,
      };
      window.localStorage.setItem(ADVISOR_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // ignore storage failures
    }
  }, [deployCount, factionId, mode, opponentFactionId, role, unitTypeId, veteran]);

  return (
    <div className="hng-page space-y-4 sm:space-y-5">
      <PageHeader
        eyebrow="Advisor // Assault planning"
        title="Deployment Advisor"
        description="Rank live assaults, allocate your ATs, and project manual commitments into the same battle math. Matchups are tier-level; score focus is fixed to Warfund farm."
        actions={
          <>
            <span className="inline-flex items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-2.5 py-1.5 font-mono text-[10px] font-black uppercase tracking-[0.04em] text-[var(--text)]">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 border border-[var(--border-hard)]"
                style={{ backgroundColor: factionColor(palette, factionId) }}
              />
              {factionLabel(factionId)}
            </span>
            <span className="brut-tag-muted">{unitType.label}</span>
            <span className="brut-tag-muted">{poolLabel} pool</span>
          </>
        }
      />

      <SectionTabs
        value={section}
        options={ADVISOR_SECTIONS}
        onChange={changeSection}
        ariaLabel="Advisor section"
      />

      <StatusBanner latest={latest} latestError={latestError} />

      {latestError && !latest ? (
        <DataErrorState title="Advisor data unavailable" message={latestError} />
      ) : latestLoading && !latest ? (
        <LoadingPanel label="LOADING DEPLOYMENT ADVISOR" />
      ) : !latest?.warMap ? (
        <EmptyState
          title="Deployment advisor data unavailable"
          description="No live war map resources are available yet. Wait for the next poll or switch filters."
        />
      ) : (
        <div className="grid items-start gap-5 xl:grid-cols-[292px_minmax(0,1fr)]">
          <aside className="min-w-0 space-y-4 xl:sticky xl:top-[84px] xl:max-h-[calc(100vh-100px)] xl:overflow-y-auto xl:pr-1 xl:pb-2">
            <MissionControlPanel
              factionId={factionId}
              role={role}
              unitTypeId={unitTypeId}
              opponentFactionId={opponentFactionId}
              mode={mode}
              deployCount={deployCount}
              veteran={veteran}
              palette={palette}
              unitType={unitType}
              unitTypeOptions={unitTypeOptions}
              roleMeta={roleMeta}
              opponentOptions={opponentOptions}
              onFactionChange={changeFaction}
              onRoleChange={changeRole}
              onUnitTypeChange={changeUnitType}
              onOpponentChange={changeOpponent}
              onModeChange={changeMode}
              onDeployCountChange={changeDeployCount}
              onDeployPreset={setDeployPreset}
              onVeteranChange={setVeteran}
            />
            <LoadoutCard
              unitType={unitType}
              roleMeta={roleMeta}
              focusMeta={focusMeta}
              poolLabel={poolLabel}
              weightPct={weightPct}
              unitEcon={unitEcon}
              veteranMultiplier={veteranMultiplier}
            />
          </aside>

          <section className="min-w-0" aria-label="Advisor workspace">
            <div key={section} className="hng-view-enter space-y-5">
              {section === "board" ? (
                <AssaultBoardPanel
                  candidates={candidates}
                  plan={allocationPlan}
                  unitType={unitType}
                  role={role}
                  focus={ADVISOR_FOCUS}
                  palette={palette}
                  expandedId={expandedId}
                  onToggleCandidate={(candidateId) =>
                    setExpandedId((current) => (current === candidateId ? null : candidateId))
                  }
                  onCommit={commitCandidate}
                  onToggleExcludedLine={toggleExcludedLine}
                  excludedCandidates={excludedCandidates}
                  onToggleExcludedBattle={toggleExcludedBattle}
                  ownedAtsTotal={ownedAtsTotal}
                  excludedEnding={summary.excludedEnding}
                  excludedUnreachable={summary.excludedUnreachable}
                  emptyLabel={`NO ELIGIBLE ${modeLabel} FOR ${factionLabel(factionId).toUpperCase()}${opponentLabel} // CHECK FILTERS OR LIVE RESOURCE ROWS`}
                />
              ) : section === "commitments" ? (
                <DeploymentCommitmentsCard
                  commitments={factionCommitments}
                  snapshot={latest}
                  engagementOptions={engagementOptions}
                  onClear={clearCommitment}
                  onRemoveAt={removeCommitmentAt}
                  onSetCount={setCommitmentCount}
                  onAddManual={addCommitment}
                />
              ) : (
                <FieldManualPanel sections={referenceSections} />
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
