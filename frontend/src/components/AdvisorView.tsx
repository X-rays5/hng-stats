import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  Eye,
  Info,
  Plane,
  Shield,
  Target,
  Trash2,
  Trophy,
  Users,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  ADVISOR_FOCUSES,
  ADVISOR_ROLES,
  ADVISOR_UNIT_TYPES,
  BUCKET_LABELS,
  MORALE_NET_LOSS_ON_LOSS,
  MORALE_NET_LOSS_ON_WIN,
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
  reconcileAdvisorCommitments,
  resolveUnitType,
  unitCounterHighlights,
  unitEconomicsFor,
  unitTypesForRole,
  type AdvisorAllocationPlan,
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
import { formatDateTime, formatNumber } from "@/lib/format";
import { FACTIONS } from "@/lib/stats";
import { cn } from "@/lib/utils";
import { factionColor, factionLabel } from "@/lib/warMap";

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

const STATUS_COLORS: Record<AdvisorCandidate["status"], { background: string; color: string; label: string }> = {
  running: { background: "#00e5ff", color: "#001014", label: "BATTLE RUNNING" },
  starting: { background: "var(--surface)", color: "var(--text)", label: "BATTLE STARTING" },
  skirmish: { background: "#ffd400", color: "#1a1400", label: "SKIRMISH" },
};

const TAG_DESCRIPTIONS: Record<string, string> = {
  RUNNING: "Action server is live with players in this battle.",
  STARTING: "Assault battle is active on the war map but has no action server yet.",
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
  "TOP PICK": "Highest overall advisor score for the current faction, unit tier, focus, and filters.",
};

const ENGAGEMENT_MODES: Array<{ value: AdvisorEngagementMode; label: string }> = [
  { value: "all", label: "All" },
  { value: "battle", label: "Battles" },
  { value: "skirmish", label: "Skirmishes" },
];

const DEPLOY_PRESETS = [1, 5, 10, 30];
const ADVISOR_STORAGE_KEY = "hng-stats-advisor-settings";
const ADVISOR_COMMITMENTS_STORAGE_KEY = "hng-stats-advisor-commitments";

interface StoredAdvisorSettings {
  factionId: number;
  role: AdvisorRole;
  unitTypeId: string;
  focus: AdvisorFocus;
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
      typeof parsed.focus === "string" &&
      ADVISOR_FOCUSES.some((entry) => entry.value === parsed.focus)
    ) {
      out.focus = parsed.focus as AdvisorFocus;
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
    const out: AdvisorDeploymentCommitment[] = [];
    const seenKeys = new Set<string>();
    for (const entry of parsed.slice(0, 100)) {
      if (!entry || typeof entry !== "object") continue;
      const value = entry as Record<string, unknown>;
      if (value.factionTemplateId !== 1 && value.factionTemplateId !== 2 && value.factionTemplateId !== 3) {
        continue;
      }
      if (
        typeof value.unitTypeId !== "string" ||
        !ADVISOR_UNIT_TYPES.some((unit) => unit.id === value.unitTypeId)
      ) {
        continue;
      }
      if (typeof value.candidateId !== "string" || value.candidateId.length === 0) continue;
      if (typeof value.title !== "string" || value.title.length === 0) continue;
      const requested = Math.min(
        999,
        Math.max(1, Math.round(typeof value.requested === "number" ? value.requested : 1)),
      );
      const observed = Math.min(
        requested,
        Math.max(0, Math.round(typeof value.observed === "number" ? value.observed : 0)),
      );
      const baselineUnitCount = Math.max(
        0,
        Math.round(typeof value.baselineUnitCount === "number" ? value.baselineUnitCount : 0),
      );
      const key = `${value.factionTemplateId}:${value.candidateId}:${value.unitTypeId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const createdAt = typeof value.createdAt === "number" ? value.createdAt : Date.now();
      const updatedAt = typeof value.updatedAt === "number" ? value.updatedAt : createdAt;
      const manualObservedCount =
        typeof value.manualObservedCount === "number" && Number.isFinite(value.manualObservedCount)
          ? Math.min(999, Math.max(0, Math.round(value.manualObservedCount)))
          : undefined;
      out.push({
        key,
        factionTemplateId: value.factionTemplateId,
        poolClass: poolClassForUnitType(value.unitTypeId),
        unitTypeId: value.unitTypeId,
        candidateId: value.candidateId,
        title: value.title,
        requested,
        observed,
        ...(manualObservedCount !== undefined ? { manualObservedCount } : {}),
        baselineUnitCount,
        ...(typeof value.warId === "string" && value.warId.length > 0 ? { warId: value.warId } : {}),
        createdAt,
        updatedAt,
      });
    }
    return out;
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

function ScoreBar({ value }: { value: number }) {
  return (
    <div className="h-1.5 w-full border border-[var(--border-hard)] bg-[var(--surface-muted)]">
      <div
        className="h-full bg-[var(--accent)]"
        style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="font-mono text-[8px] font-bold uppercase tracking-[0.1em] text-[var(--text-muted)]">
        {label}
      </div>
      <div className="mt-0.5 truncate font-mono text-[10px] font-black tabular-nums text-[var(--text)]">
        {value}
      </div>
    </div>
  );
}

function StatusTag({ candidate }: { candidate: AdvisorCandidate }) {
  const status = STATUS_COLORS[candidate.status];
  return (
    <span
      className="brut-tag"
      title={TAG_DESCRIPTIONS[candidate.status === "running" ? "RUNNING" : candidate.status === "starting" ? "STARTING" : "SKIRMISH"]}
      style={{ backgroundColor: status.background, color: status.color }}
    >
      {status.label}
    </span>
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
  expanded: boolean;
  onToggle: () => void;
  onCommit: (count: number) => void;
}

function CandidateRow({
  candidate,
  rank,
  palette,
  role,
  unitType,
  focus,
  plannedCount,
  expanded,
  onToggle,
  onCommit,
}: CandidateRowProps) {
  const poolClass = poolClassForUnitType(unitType.id);
  const poolLabel = POOL_CLASS_LABELS[poolClass];
  const visibleTags = candidate.tags.filter((tag) => !["RUNNING", "STARTING", "SKIRMISH"].includes(tag));
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const commitCount = Math.max(1, plannedCount);

  return (
    <div
      className={cn(
        "border-t-2 border-[var(--border-hard)] first:border-t-0",
        rank === 1 && "bg-[var(--surface-muted)]",
      )}
    >
      <div className="flex items-stretch">
        <div className="flex w-[108px] shrink-0 flex-col items-stretch gap-1.5 border-r-2 border-[var(--border-hard)] px-2 py-2 font-mono text-[8px] leading-tight">
          <div className="flex items-center justify-between gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] font-mono text-[12px] font-black tabular-nums text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]">
              #{rank}
            </div>
            <span className="font-mono text-[7px] font-bold uppercase tracking-[0.1em] text-[var(--text-muted)]">
              RANK
            </span>
          </div>
          <button
            type="button"
            onClick={() => onCommit(commitCount)}
            title={`I will put ${formatNumber(commitCount)} ${unitType.label} AT(s) into this engagement. The advisor will track the next friendly ${unitType.label} ATs added there and credit them to you.`}
            className="w-full whitespace-nowrap border-2 border-[var(--border-hard)] bg-[var(--accent)] px-1.5 py-1 font-mono text-[8px] font-black uppercase leading-tight tracking-[0.02em] text-[var(--accent-fg)] shadow-[2px_2px_0_var(--shadow-hard)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
          >
            I WILL SEND x{formatNumber(commitCount)}
          </button>
        </div>

        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-sans text-[14px] font-black uppercase leading-tight tracking-[-0.01em] text-[var(--text)]">
                {candidate.title}
              </span>
              <StatusTag candidate={candidate} />
              {candidate.actionGame ? (
                <span className="brut-tag-muted" title={TAG_DESCRIPTIONS.RUNNING}>
                  {formatNumber(candidate.actionGame.players)} PLAYERS
                </span>
              ) : null}
              {rank === 1 ? (
                <span
                  className="brut-tag"
                  title={TAG_DESCRIPTIONS["TOP PICK"]}
                  style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
                >
                  TOP PICK
                </span>
              ) : null}
              {plannedCount > 0 ? (
                <span
                  className="brut-tag"
                  title={`Distribution plan assigns ${formatNumber(plannedCount)} ${unitType.label} AT(s) to this engagement.`}
                  style={{ backgroundColor: "#ffd400", color: "#1a1400" }}
                >
                  PLAN x{formatNumber(plannedCount)}
                </span>
              ) : null}
              {candidate.ownedAts > 0 ? (
                <span
                  className="brut-tag"
                  title={`Your deployment commitments credit ${formatNumber(candidate.ownedAts)} ${poolLabel} AT(s) to you in this engagement. The battle stays eligible for adding more.`}
                  style={{ backgroundColor: "var(--text)", color: "var(--surface)" }}
                >
                  YOURS x{formatNumber(candidate.ownedAts)}
                </span>
              ) : null}
              {visibleTags.slice(0, 4).map((tag) => (
                <span key={tag} className="brut-tag-muted" title={TAG_DESCRIPTIONS[tag] ?? tag}>
                  {tag}
                </span>
              ))}
            </div>

            <div className="mt-1 font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
              {candidate.subtitle}
              {candidate.kind === "skirmish" && candidate.excludedFactionTemplateId > 0
                ? ` // EXCLUDES ${factionLabel(candidate.excludedFactionTemplateId).toUpperCase()}`
                : ""}
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 xl:grid-cols-5">
              <Metric label="ENEMY WF" value={formatWarfunds(candidate.enemy.totalWarfundValue)} />
              <Metric label={`${poolLabel} POOL`} value={formatNumber(candidate.rolePool)} />
              <Metric label="1-AT KILL SHARE" value={`${candidate.sharePct.toFixed(1)}%`} />
              <Metric
                label="NET WF / AT"
                value={formatSignedNumber(candidate.economics.expectedNetWarfund)}
              />
              <Metric label="MATERIAL EDGE" value={formatSignedPct(candidate.materialBalancePct)} />
            </div>
          </div>

          <div className="flex w-[84px] shrink-0 flex-col items-end gap-1.5 sm:w-[96px]">
            <div className="font-sans text-[26px] font-black leading-none tracking-[-0.04em] tabular-nums text-[var(--text)]">
              {Math.round(candidate.scores.overall)}
            </div>
            <ScoreBar value={candidate.scores.overall} />
            <div className="flex items-center gap-1 font-mono text-[8px] font-bold uppercase tracking-[0.1em] text-[var(--text-muted)]">
              SCORE
              <Chevron className="h-3.5 w-3.5" />
            </div>
          </div>
        </button>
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

function CandidateDetails({
  candidate,
  palette,
  role,
  unitType,
  focus,
  plannedCount,
  onCommit,
}: {
  candidate: AdvisorCandidate;
  palette: Palette;
  role: AdvisorRole;
  unitType: AdvisorUnitType;
  focus: AdvisorFocus;
  plannedCount: number;
  onCommit: (count: number) => void;
}) {
  const [commitInput, setCommitInput] = useState(() => String(Math.max(1, plannedCount)));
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
  const friendlyPct = totalValue > 0 ? (candidate.friendly.totalWarfundValue / totalValue) * 100 : 50;
  const rawWeights = advisorScoreWeights(role, focus);
  const weights = {
    warfund: Math.round(rawWeights.warfund * 100),
    material: Math.round(rawWeights.material * 100),
    activity: Math.round(rawWeights.activity * 100),
  };
  const buckets: ResourceBucket[] = ["infantry", "armor", "air"];

  return (
    <div className="space-y-3 border-t-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-4">
      <section className="flex flex-wrap items-center gap-x-3 gap-y-1 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 py-2 font-mono text-[9px] font-bold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
        <span className="font-black text-[var(--text)]">Score breakdown</span>
        <span>WF {candidate.scores.warfund} × {weights.warfund}%</span>
        <span>+ Material {candidate.scores.material} × {weights.material}%</span>
        <span>+ Activity {candidate.scores.activity} × {weights.activity}%</span>
        <span>× State {candidate.adviceFactor.toFixed(2)}</span>
        <span>× Morale {econ.moraleScorePenalty.toFixed(2)}</span>
        <span className="ml-auto text-[11px] font-black text-[var(--text)]">
          = {candidate.scores.overall}
        </span>
      </section>
      <section className="flex flex-wrap items-center gap-2 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 py-2 font-mono text-[9px] font-bold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
        <span className="font-black text-[var(--text)]">I will put</span>
        <input
          type="number"
          min={1}
          max={999}
          value={commitInput}
          onChange={(event) => setCommitInput(event.target.value)}
          aria-label="ATs I will put into this engagement"
          className="h-7 w-14 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-1.5 text-center font-mono text-[11px] font-black tabular-nums text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        />
        <span>{unitType.label} AT(s) in</span>
        <button
          type="button"
          onClick={() => onCommit(commitValue)}
          className="inline-flex h-7 items-center border-2 border-[var(--border-hard)] bg-[var(--accent)] px-2 font-mono text-[9px] font-black uppercase tracking-[0.04em] text-[var(--accent-fg)] shadow-[2px_2px_0_var(--shadow-hard)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
        >
          Mark as my deployment
        </button>
        <span className="text-[var(--text-muted)]">
          Live additions of this unit type to this engagement will be credited to you and included in your share; the battle stays eligible for adding more.
        </span>
      </section>
      <div className="grid gap-3 lg:grid-cols-3">
        <section className="border-2 border-[var(--border-hard)] bg-[var(--surface)] p-3">
          <h4 className="border-b border-[var(--border)] pb-1.5 font-mono text-[9px] font-black uppercase tracking-[0.12em] text-[var(--text)]">
            Warfund Math
          </h4>
          <div className="mt-2 space-y-1.5 font-mono text-[10px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Enemy remaining WF</span>
              <span className="font-black tabular-nums">{formatNumber(candidate.enemy.totalWarfundValue)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">{unitType.label} counter-weighted enemy WF</span>
              <span className="font-black tabular-nums">{formatNumber(candidate.enemy.counterWeightedValue)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Friendly {poolLabel} pool ATs in mission</span>
              <span className="font-black tabular-nums">{formatNumber(candidate.rolePool)}</span>
            </div>
            {candidate.ownedAts > 0 ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-secondary)]">Your existing {poolLabel} ATs in mission</span>
                <span className="font-black tabular-nums">{formatNumber(candidate.ownedAts)}</span>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Pool after you deploy</span>
              <span className="font-black tabular-nums">{formatNumber(candidate.poolWithYou)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Next AT kill-bounty share</span>
              <span className="font-black tabular-nums">
                1 / {formatNumber(candidate.poolWithYou)} = {candidate.sharePct.toFixed(1)}%
              </span>
            </div>
            {candidate.ownedAts > 0 ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-secondary)]">Your total share after adding one</span>
                <span className="font-black tabular-nums">
                  {Math.min(
                    100,
                    ((candidate.ownedAts + 1) / candidate.poolWithYou) * 100,
                  ).toFixed(1)}
                  %
                </span>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Per 1,000 WF of {poolLabel} kills</span>
              <span className="font-black tabular-nums">
                {formatNumber(candidate.wfPer1000KillRewards * econ.veteranMultiplier)} WF to you
              </span>
            </div>
            {econ.airborneRiskFactor < 1 ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-secondary)]">Airborne attrition risk factor</span>
                <span className="font-black tabular-nums">x{econ.airborneRiskFactor}</span>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">
                Calibrated bounty parity (base, x{econ.kdBountyFactor.toFixed(2)})
              </span>
              <span className="font-black tabular-nums">{formatNumber(econ.kdBountyParity)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">
                Expected bounty (veteran x{econ.veteranMultiplier})
              </span>
              <span className="font-black tabular-nums">{formatNumber(econ.expectedBounty)}</span>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-1.5">
              <span className="text-[var(--text-secondary)]">Faction war win rate</span>
              <span className="font-black tabular-nums">{econ.factionWinRatePct.toFixed(0)}%</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Equipment favor ({candidate.side})</span>
              <span className="font-black tabular-nums">{formatSignedDecimal(econ.equipmentFavor)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Side adjustment</span>
              <span className="font-black tabular-nums">{formatSignedDecimal(econ.sideWinAdjustmentPct, 0)}%</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Estimated win probability</span>
              <span className="font-black tabular-nums">{econ.winProbabilityPct.toFixed(0)}%</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Veteran multiplier</span>
              <span className="font-black tabular-nums">x{econ.veteranMultiplier}</span>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-1.5">
              <span className="text-[var(--text-secondary)]">Bonus eligibility (min(1, use / 100%))</span>
              <span className="font-black tabular-nums">{Math.round(econ.participationFactor * 100)}%</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">
                Flat p + v × win × eligibility ({formatNumber(econ.participationBonus)} + {formatNumber(econ.victoryBonus)} × {econ.winProbabilityPct.toFixed(0)}%)
              </span>
              <span className="font-black tabular-nums">{formatNumber(econ.expectedFlatBonus)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Expected gross WF / AT</span>
              <span className="font-black tabular-nums">{formatNumber(econ.expectedGrossWarfund)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Estimated AT consumption (pool-based)</span>
              <span className="font-black tabular-nums">{Math.round(econ.expectedResourceUsePct)}%</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Expected resupply cost ({Math.round(econ.expectedResourceUsePct)}% x D)</span>
              <span className="font-black tabular-nums">-{formatNumber(econ.expectedResupplyCost)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Expected net WF / AT</span>
              <span className="font-black tabular-nums">
                {formatSignedNumber(econ.expectedNetWarfund)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Expected ROI on resupply cost</span>
              <span className="font-black tabular-nums">
                {formatSignedPctValue(econ.expectedRoiPct)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Full resupply cost (template)</span>
              <span className="font-black tabular-nums">{formatNumber(econ.fullResupplyCost)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Break-even bounty at full use (loss / win)</span>
              <span className="font-black tabular-nums">
                {formatNumber(econ.breakEvenBountyLoss)} / {formatNumber(econ.breakEvenBountyWin)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-1.5">
              <span className="text-[var(--text-secondary)]">Morale change (win / loss)</span>
              <span className="font-black tabular-nums">
                -{econ.moraleNetLossOnWin} / -{econ.moraleNetLossOnLoss}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Expected morale ({econ.winProbabilityPct.toFixed(0)}% win chance)</span>
              <span className="font-black tabular-nums">
                -{econ.expectedNetMoraleLoss.toFixed(1)} (~{formatMinutes(econ.moraleRecoveryMinutes)})
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-secondary)]">Recovery at 0.15/min (win / loss)</span>
              <span className="font-black tabular-nums">
                ~{formatMinutes(econ.moraleRecoveryMinutesOnWin)} / ~{formatMinutes(econ.moraleRecoveryMinutesOnLoss)}
              </span>
            </div>
          </div>
          <p className="mt-2 font-mono text-[8px] font-bold uppercase leading-relaxed tracking-[0.06em] text-[var(--text-secondary)]">
            {econ.flatCoversFullResupply
              ? `PARTICIPATION BONUS p=${formatNumber(econ.participationBonus)} COVERS FULL RESUPPLY D=${formatNumber(econ.fullResupplyCost)} IF p IS PAID`
              : econ.winCoversFullResupply
                ? `WIN BONUS p+v=${formatNumber(econ.participationBonus + econ.victoryBonus)} COVERS FULL RESUPPLY D=${formatNumber(econ.fullResupplyCost)} // BOUNTIES ADD UPSIDE`
                : `BOUNTIES MUST COVER THE RESUPPLY GAP // p ${formatNumber(econ.participationBonus)} / v ${formatNumber(econ.victoryBonus)}`}
          </p>
          <p className="mt-1 font-mono text-[8px] font-bold uppercase leading-relaxed tracking-[0.06em] text-[var(--text-muted)]">
            EQUAL 1/N BOUNTY SHARE ASSUMED // BOUNTIES ASSIGNED BY KILLER CLASS // WHOLE-BATTLE POOL APPROXIMATION // CONSUMPTION = SPAWN DEMAND VS FRIENDLY POOL RESOURCES ALREADY PRESENT // MORALE: -10 WIN / -20 LOSS (20 ENTRY, +10 WIN RECOVERY), HORS DE COMBAT BELOW 25
          </p>
        </section>

        <section className="border-2 border-[var(--border-hard)] bg-[var(--surface)] p-3">
          <h4 className="border-b border-[var(--border)] pb-1.5 font-mono text-[9px] font-black uppercase tracking-[0.12em] text-[var(--text)]">
            Remaining Force Balance
          </h4>
          <div className="mt-2 flex items-baseline justify-between gap-2 font-mono text-[9px] font-bold uppercase tracking-[0.06em]">
            <span style={{ color: factionColor(palette, candidate.friendly.factionTemplateId) }}>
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
          <div className="mt-1 flex items-center justify-between font-mono text-[9px] font-black tabular-nums">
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
          <p className="mt-2 font-mono text-[8px] font-bold uppercase leading-relaxed tracking-[0.06em] text-[var(--text-muted)]">
            NUMBERS SHOW REMAINING WF VALUE AND UNIT COUNT // TIER WEIGHTS APPLY PER RESOURCE IN THE LEDGER
          </p>
        </section>

        <section className="border-2 border-[var(--border-hard)] bg-[var(--surface)] p-3">
          <h4 className="border-b border-[var(--border)] pb-1.5 font-mono text-[9px] font-black uppercase tracking-[0.12em] text-[var(--text)]">
            Warfund Pool Classes
          </h4>
          <div className="mt-2 space-y-1.5">
            {POOL_CLASS_ORDER.map((pool) => {
              const Icon = POOL_CLASS_ICONS[pool];
              const active = pool === poolClass;
              return (
                <div
                  key={pool}
                  className={cn(
                    "flex items-center justify-between gap-2 border px-2 py-1 font-mono text-[10px]",
                    active
                      ? "border-[var(--border-hard)] bg-[var(--surface-muted)] font-black"
                      : "border-transparent text-[var(--text-secondary)]",
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    <Icon className="h-3.5 w-3.5" />
                    {POOL_CLASS_LABELS[pool]}
                  </span>
                  <span className="tabular-nums">
                    <span className="text-[var(--text)]">{formatNumber(candidate.friendly.branchCounts[pool])}</span>
                    <span className="text-[var(--text-muted)]"> friendly / </span>
                    <span className="text-[var(--text-secondary)]">{formatNumber(candidate.enemy.branchCounts[pool])}</span>
                    <span className="text-[var(--text-muted)]"> enemy</span>
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap gap-1">
            {candidate.friendly.assaultTeams.slice(0, 6).map((team) => (
              <span key={team.commandNodeTemplateId} className="brut-tag-muted">
                {team.name} x{formatNumber(team.count)}
              </span>
            ))}
          </div>
          <p className="mt-2 font-mono text-[8px] font-bold uppercase leading-relaxed tracking-[0.06em] text-[var(--text-muted)]">
            KILLER CLASS = BOUNTY POOL // {unitType.label.toUpperCase()} USES {poolLabel.toUpperCase()} POOL // {candidate.friendly.totalBranchATs} FRIENDLY VS {candidate.enemy.totalBranchATs} ENEMY COMBAT ATs
          </p>
        </section>
      </div>

      <section className="border-2 border-[var(--border-hard)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2">
          <h4 className="font-mono text-[9px] font-black uppercase tracking-[0.12em] text-[var(--text)]">
            Resource Ledger // What Each Side Has Left
          </h4>
          <span className="font-mono text-[8px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
            SCORE WEIGHTS: WF {weights.warfund}% // MATERIAL {weights.material}% // ACTIVITY {weights.activity}%
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] border-collapse text-left text-[11px]">
            <thead className="bg-[var(--surface-muted)] font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
              <tr>
                <th className="px-3 py-2 font-medium">Resource</th>
                <th className="px-3 py-2 text-right font-medium">WF / unit</th>
                <th className="px-3 py-2 text-right font-medium">Friendly</th>
                <th className="px-3 py-2 text-right font-medium">Enemy</th>
                <th className="px-3 py-2 text-right font-medium">Enemy WF</th>
                <th className="px-3 py-2 text-right font-medium">Counter weight</th>
                <th className="px-3 py-2 text-right font-medium">Weighted enemy WF</th>
              </tr>
            </thead>
            <tbody>
              {ledgerRows.map((row) => (
                <tr key={row.id} className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]">
                  <td className="px-3 py-2">
                    <div className="font-medium text-[var(--text)]">{row.label}</div>
                    <div className="font-mono text-[8px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      {BUCKET_LABELS[row.bucket] ?? row.bucket}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                    {row.warfundValue > 0 ? formatNumber(row.warfundValue) : "-"}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-black tabular-nums text-[var(--text)]">
                    {formatNumber(row.friendlyCount)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-black tabular-nums text-[var(--text)]">
                    {formatNumber(row.enemyCount)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                    {row.enemyCount > 0 ? formatNumber(row.enemyValue) : "-"}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                    x{row.counterWeight}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-black tabular-nums text-[var(--text)]">
                    {row.weightedEnemyValue > 0 ? formatNumber(row.weightedEnemyValue) : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function DistributionPlanCard({
  plan,
  unitTypeLabel,
  onCommit,
}: {
  plan: AdvisorAllocationPlan;
  unitTypeLabel: string;
  onCommit: (candidateId: string, title: string, count: number) => void;
}) {
  const avgNetPerAt =
    plan.allocatedAts > 0 ? plan.expectedNetWarfund / plan.allocatedAts : 0;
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
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>Distribution Plan</CardTitle>
          <span className="brut-tag">ALLOCATION</span>
        </div>
        <span className="font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
          {formatNumber(plan.totalAts)} {unitTypeLabel.toUpperCase()} ATs // {formatNumber(plan.battleCount)} ENGAGEMENTS
        </span>
      </CardHeader>
      <CardContent className="p-0">
        {plan.rows.length === 0 ? (
          <div className="px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            NO ALLOCATION AVAILABLE FOR CURRENT FILTERS
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-px border-b-2 border-[var(--border-hard)] bg-[var(--border-hard)] md:grid-cols-5">
              {stats.map((stat) => (
                <div key={stat.label} className="bg-[var(--surface)] px-4 py-3">
                  <div className="font-mono text-[8px] font-bold uppercase tracking-[0.1em] text-[var(--text-muted)]">
                    {stat.label}
                  </div>
                  <div className="mt-1 font-sans text-[20px] font-black leading-none tracking-[-0.03em] tabular-nums text-[var(--text)]">
                    {stat.value}
                  </div>
                  <div className="mt-1 font-mono text-[8px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                    {stat.sub}
                  </div>
                </div>
              ))}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] border-collapse text-left text-[11px]">
                <thead className="bg-[var(--surface-muted)] font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2 text-left font-medium">Commit</th>
                    <th className="px-4 py-2 font-medium">Engagement</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 text-right font-medium">ATs to send</th>
                    <th className="px-4 py-2 text-right font-medium">Class pool</th>
                    <th className="px-4 py-2 text-right font-medium">Your total share</th>
                    <th className="px-4 py-2 text-right font-medium">Net WF</th>
                    <th className="px-4 py-2 text-right font-medium">Expected morale loss</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.rows.map((row) => {
                    const status = STATUS_COLORS[row.status];
                    return (
                      <tr
                        key={row.candidateId}
                        className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]"
                      >
                        <td className="px-4 py-2.5 text-left">
                          <button
                            type="button"
                            onClick={() => onCommit(row.candidateId, row.title, row.count)}
                            title={`I will put ${formatNumber(row.count)} ${unitTypeLabel} AT(s) into this engagement. Live friendly AT additions there will be credited to you.`}
                            className="inline-flex h-6 items-center whitespace-nowrap border-2 border-[var(--border-hard)] bg-[var(--accent)] px-2 font-mono text-[9px] font-black uppercase tracking-[0.04em] text-[var(--accent-fg)] shadow-[2px_2px_0_var(--shadow-hard)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
                          >
                            I WILL SEND x{formatNumber(row.count)}
                          </button>
                        </td>
                        <td className="px-4 py-2.5 font-bold text-[var(--text)]">{row.title}</td>
                        <td className="px-4 py-2.5">
                          <span
                            className="brut-tag"
                            style={{ backgroundColor: status.background, color: status.color }}
                          >
                            {status.label}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <span
                            className="inline-flex h-6 min-w-8 items-center justify-center border-2 border-[var(--border-hard)] px-1.5 font-mono text-[11px] font-black tabular-nums"
                            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
                          >
                            x{formatNumber(row.count)}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                          {formatNumber(row.poolBefore)} → {formatNumber(row.poolAfter)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-black tabular-nums text-[var(--text)]">
                          {row.capturedPct.toFixed(1)}%
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-black tabular-nums text-[var(--text)]">
                          {formatSignedNumber(row.expectedNetWarfund)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                          <div className="font-black text-[var(--text)]">
                            -{row.expectedNetMoraleLoss.toFixed(1)}
                          </div>
                          <div className="text-[8px] uppercase text-[var(--text-muted)]">
                            ~{formatMinutes(row.moraleRecoveryMinutes)} recovery
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        <div className="space-y-1 border-t-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5 font-mono text-[9px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-muted)]">
          <p>
            Greedy marginal allocation: each AT goes where the next expected WF gain is highest. Marginal gain =
            flat p + win% × v (per AT, undiluted) + the next bounty share slice.
          </p>
          <p>
            Adding x ATs enlarges the friendly resource pool, so per-AT consumption falls as x grows. Expected
            bounty is tied to the group&apos;s own expected resupply loss x calibrated class parity (KD and
            matchup); flat bonuses scale with the group&apos;s expected use fraction. Greedy allocation maximises
            expected net WF, prefers starting battles / skirmishes / emergency running battles, and uses
            non-emergency running battles only as a fallback when no other positive placement remains.
          </p>
          <p>
            Every allocated AT spends 20 morale on entry in skirmish or assault; net result is -10 on a win and -20
            on a loss, so expected net is 10 x win% + 20 x (1 - win%), with recovery shown at 0.15 morale/min.
          </p>
          <p>
            Resupply investment = auto-estimated AT consumption x full resupply D per AT; net WF = gross WF - resupply investment.
          </p>
          <p>
            Specialist stacking caps per battle: recon 2, paratroopers 2, pilots 3, armor 4 (6 if no friendly infantry AT is present); infantry is uncapped. Extra ATs beyond caps stay unallocated instead of being stacked into one match.
          </p>
          {plan.unallocatedAts > 0 ? (
            <p className="text-[var(--text-secondary)]">
              Unallocated: {formatNumber(plan.unallocatedAts)} ATs had no positive expected WF gain in current
              filters.
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function CommitmentCountCell({
  computedCount,
  manualCount,
  requested,
  onSetManualCount,
}: {
  computedCount: number;
  manualCount: number | undefined;
  requested: number;
  onSetManualCount: (value: number | null) => void;
}) {
  const effectiveCount = manualCount ?? computedCount;
  const displayValue = formatNumber(effectiveCount);
  const [draft, setDraft] = useState(String(effectiveCount));
  useEffect(() => {
    setDraft(String(effectiveCount));
  }, [effectiveCount]);
  const applyDraft = () => {
    if (draft.trim() === "") {
      onSetManualCount(null);
      return;
    }
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(effectiveCount));
      return;
    }
    const clamped = Math.min(999, Math.max(0, Math.round(parsed)));
    if (clamped === computedCount) {
      onSetManualCount(null);
    } else {
      onSetManualCount(clamped);
    }
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center justify-end gap-1">
        <input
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
          title={
            manualCount !== undefined
              ? `Manual override. Auto-matched count: ${formatNumber(computedCount)}`
              : "Edit to manually set how many ATs of this unit type are yours in this engagement. Press AUTO to return to the matched count."
          }
          className="h-6 w-16 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-1 text-right font-mono text-[10px] font-black tabular-nums text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        />
        <span className="font-mono text-[10px] font-bold text-[var(--text-muted)]">
          / {formatNumber(requested)}
        </span>
      </div>
      <div className="flex items-center gap-1 font-mono text-[7px] font-bold uppercase tracking-[0.06em]">
        {manualCount !== undefined ? (
          <>
            <span className="text-[var(--text)]">MANUAL</span>
            <button
              type="button"
              onClick={() => onSetManualCount(null)}
              className="underline decoration-1 underline-offset-2 hover:text-[var(--text)]"
              title="Return to the auto-matched count for this unit type."
            >
              AUTO
            </button>
          </>
        ) : (
          <span className="text-[var(--text-muted)]">AUTO</span>
        )}
      </div>
    </div>
  );
}

function DeploymentCommitmentsCard({
  commitments,
  snapshot,
  onClear,
  onSetManualCount,
}: {
  commitments: AdvisorDeploymentCommitment[];
  snapshot: Snapshot | null | undefined;
  onClear: (key: string) => void;
  onSetManualCount: (key: string, value: number | null) => void;
}) {
  if (commitments.length === 0) return null;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>Your Deployment Commitments</CardTitle>
          <span className="brut-tag">YOURS</span>
        </div>
        <span className="font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
          {formatNumber(commitments.length)} MARKED // AUTO-MATCHED ON LIVE UPDATES
        </span>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-[11px]">
            <thead className="bg-[var(--surface-muted)] font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-2 font-medium">Engagement</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 text-right font-medium">Committed</th>
                <th className="px-4 py-2 text-right font-medium">Your ATs</th>
                <th className="px-4 py-2 text-right font-medium">Current pool</th>
                <th className="px-4 py-2 text-right font-medium">Your existing share</th>
                <th className="px-4 py-2 text-right font-medium">Clear</th>
              </tr>
            </thead>
            <tbody>
              {commitments.map((commitment) => {
                const unitLabel =
                  ADVISOR_UNIT_TYPES.find((unit) => unit.id === commitment.unitTypeId)?.label ??
                  commitment.unitTypeId;
                const live = advisorCommitmentLiveInfo(snapshot, commitment);
                const poolCount = live?.poolCount ?? 0;
                const effectiveCount = commitment.manualObservedCount ?? commitment.observed;
                const confirmed = effectiveCount >= commitment.requested;
                const partial = effectiveCount > 0 && !confirmed;
                const statusLabel = confirmed ? "CONFIRMED" : partial ? "PARTIAL" : "WAITING";
                const sharePct =
                  effectiveCount > 0 && poolCount > 0
                    ? Math.min(100, (Math.min(effectiveCount, poolCount) / poolCount) * 100)
                    : null;
                return (
                  <tr
                    key={commitment.key}
                    className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]"
                  >
                    <td className="px-4 py-2.5">
                      <div className="font-bold text-[var(--text)]">{commitment.title}</div>
                      <div className="font-mono text-[8px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        {unitLabel} AT(s) // {POOL_CLASS_LABELS[commitment.poolClass]} pool
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className="brut-tag"
                        title={
                          confirmed
                            ? "Friendly ATs of the committed unit type were observed added to the engagement after you committed."
                            : partial
                              ? "Some friendly ATs of the committed unit type have been observed added since you committed."
                              : "Waiting for a live update showing friendly ATs of the committed unit type added to the engagement."
                        }
                        style={
                          confirmed
                            ? { backgroundColor: "var(--accent)", color: "var(--accent-fg)" }
                            : partial
                              ? { backgroundColor: "#ffd400", color: "#1a1400" }
                              : { backgroundColor: "var(--surface)", color: "var(--text)" }
                        }
                      >
                        {statusLabel}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-black tabular-nums text-[var(--text)]">
                      x{formatNumber(commitment.requested)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <CommitmentCountCell
                        computedCount={commitment.observed}
                        manualCount={commitment.manualObservedCount}
                        requested={commitment.requested}
                        onSetManualCount={(value) => onSetManualCount(commitment.key, value)}
                      />
                      <div className="mt-1 font-mono text-[8px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        {live ? `${formatNumber(live.unitCount)} of this type in mission` : "ENGAGEMENT NOT LIVE"}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {formatNumber(poolCount)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="font-mono font-black tabular-nums text-[var(--text)]">
                        {sharePct === null ? "-" : `${sharePct.toFixed(1)}%`}
                      </div>
                      {commitment.manualObservedCount !== undefined ? (
                        <div className="font-mono text-[7px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                          MANUAL COUNT
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => onClear(commitment.key)}
                        title="Clear this commitment and return the engagement to rankings."
                        className="inline-flex h-6 items-center gap-1 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[9px] font-black uppercase tracking-[0.04em] text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
                      >
                        <Trash2 className="h-3 w-3" />
                        CLEAR
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="space-y-1 border-t-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5 font-mono text-[9px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-muted)]">
          <p>
            Your committed ATs count toward your existing share and the battle stays eligible for fresh
            recommendations and plan slots. When live updates show new friendly ATs of the committed unit type in
            that engagement, they are matched to your commitment and your existing pool share is shown here.
          </p>
          <p>
            The public aggregate API cannot identify individual owners, so simultaneous additions of the same
            unit type by other players may also count. You can edit your AT count for that specific unit type
            directly; your existing share follows your count divided by the current pool. Press AUTO to return
            to the matched count. Clear a commitment to return the engagement to the rankings.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function SideSummaryCard({
  title,
  tag,
  items,
}: {
  title: string;
  tag: string;
  items: Array<{ label: string; body: string }>;
}) {
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>{title}</CardTitle>
        <span className="font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
          {tag}
        </span>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {items.map((item) => (
          <div key={item.label} className="border-l-2 border-[var(--border-hard)] pl-2.5">
            <div className="font-mono text-[9px] font-black uppercase tracking-[0.08em] text-[var(--text)]">
              {item.label}
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">{item.body}</p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function AdvisorView({ latest, latestError, latestLoading, palette }: AdvisorViewProps) {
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
  const [focus, setFocus] = useState<AdvisorFocus>(initialSettings.focus ?? "balanced");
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
  const [showAll, setShowAll] = useState(false);
  const [commitments, setCommitments] = useState<AdvisorDeploymentCommitment[]>(
    readStoredCommitments,
  );

  const selectedUnitType = useMemo(() => resolveUnitType(role, unitTypeId), [role, unitTypeId]);
  const selectedPoolClass = poolClassForUnitType(selectedUnitType.id);
  const factionCommitments = useMemo(
    () => commitments.filter((commitment) => commitment.factionTemplateId === factionId),
    [commitments, factionId],
  );
  const poolCommitments = useMemo(
    () => factionCommitments.filter((commitment) => commitment.poolClass === selectedPoolClass),
    [factionCommitments, selectedPoolClass],
  );
  const ownedAtCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const commitment of poolCommitments) {
      const count = commitment.manualObservedCount ?? commitment.observed;
      if (count > 0) {
        counts.set(commitment.candidateId, (counts.get(commitment.candidateId) ?? 0) + count);
      }
    }
    return counts;
  }, [poolCommitments]);
  const ownedAtsTotal = useMemo(
    () => [...ownedAtCounts.values()].reduce((sum, count) => sum + count, 0),
    [ownedAtCounts],
  );

  const result = useMemo(
    () =>
      buildAdvisorCandidates(
        latest,
        factionId,
        role,
        unitTypeId,
        focus,
        {
          opponentFactionId,
          mode,
          veteran,
        },
        ownedAtCounts,
      ),
    [
      factionId,
      focus,
      latest,
      mode,
      opponentFactionId,
      ownedAtCounts,
      role,
      unitTypeId,
      veteran,
    ],
  );
  const roleMeta = ADVISOR_ROLES.find((entry) => entry.value === role) ?? ADVISOR_ROLES[0];
  const focusMeta = ADVISOR_FOCUSES.find((entry) => entry.value === focus) ?? ADVISOR_FOCUSES[0];
  const unitType = result.unitType;
  const poolLabel = POOL_CLASS_LABELS[poolClassForUnitType(unitType.id)];
  const unitTypeOptions = unitTypesForRole(role);
  const highlights = useMemo(() => unitCounterHighlights(unitType.id), [unitType.id]);
  const unitEcon = useMemo(() => unitEconomicsFor(unitType.id, factionId), [factionId, unitType.id]);
  const veteranMultiplier = veteran ? VETERAN_WARFUND_MULTIPLIER : 1;
  const RoleIcon = ROLE_ICONS[role];
  const candidates = result.candidates;
  const allocationPlan = useMemo(
    () => buildAllocationPlan(candidates, deployCount),
    [candidates, deployCount],
  );
  const plannedById = useMemo(
    () => new Map(allocationPlan.rows.map((row) => [row.candidateId, row.count])),
    [allocationPlan],
  );
  const visibleCandidates = showAll ? candidates : candidates.slice(0, 12);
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

  const changeFaction = (value: string) => {
    const next = Number(value);
    if (next === 1 || next === 2 || next === 3) {
      setFactionId(next);
      if (opponentFactionId === next) setOpponentFactionId(0);
      setExpandedId(null);
      setShowAll(false);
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
      setShowAll(false);
    }
  };

  const changeUnitType = (value: string) => {
    if (unitTypeOptions.some((unit) => unit.id === value)) {
      setUnitTypeId(value);
      setExpandedId(null);
      setShowAll(false);
    }
  };

  const changeFocus = (value: string) => {
    if (ADVISOR_FOCUSES.some((entry) => entry.value === value)) {
      setFocus(value as AdvisorFocus);
      setExpandedId(null);
      setShowAll(false);
    }
  };

  const changeOpponent = (value: string) => {
    const next = Number(value);
    if (next === 0 || (next !== factionId && FACTIONS.some((faction) => faction.templateId === next))) {
      setOpponentFactionId(next);
      setExpandedId(null);
      setShowAll(false);
    }
  };

  const changeMode = (value: string) => {
    if (ENGAGEMENT_MODES.some((entry) => entry.value === value)) {
      setMode(value as AdvisorEngagementMode);
      setExpandedId(null);
      setShowAll(false);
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

  const commitCandidate = (candidateId: string, title: string, requested: number) => {
    if (!latest) return;
    const count = Math.min(
      999,
      Math.max(1, Math.round(Number.isFinite(requested) ? requested : 1)),
    );
    const now = Date.now();
    setCommitments((current) => {
      const key = `${factionId}:${candidateId}:${unitType.id}`;
      const existing = current.find((entry) => entry.key === key);
      if (existing) {
        return current.map((entry) =>
          entry.key === key
            ? {
                ...entry,
                title,
                requested: Math.min(999, entry.requested + count),
                updatedAt: now,
              }
            : entry,
        );
      }
      return [
        ...current,
        createAdvisorCommitment(latest, factionId, unitType.id, candidateId, title, count, now),
      ];
    });
    setExpandedId(null);
  };

  const clearCommitment = (key: string) => {
    setCommitments((current) => current.filter((entry) => entry.key !== key));
  };

  const setCommitmentManualCount = (key: string, value: number | null) => {
    const now = Date.now();
    setCommitments((current) =>
      current.map((entry) => {
        if (entry.key !== key) return entry;
        if (value === null) {
          const { manualObservedCount: _manualObservedCount, ...rest } = entry;
          void _manualObservedCount;
          return { ...rest, updatedAt: now };
        }
        const manualObservedCount = Math.min(999, Math.max(0, Math.round(value)));
        return { ...entry, manualObservedCount, updatedAt: now };
      }),
    );
  };

  useEffect(() => {
    setCommitments((current) => reconcileAdvisorCommitments(current, latest));
  }, [latest]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        ADVISOR_COMMITMENTS_STORAGE_KEY,
        JSON.stringify(commitments),
      );
    } catch {
      // ignore storage failures
    }
  }, [commitments]);

  useEffect(() => {
    try {
      const settings: StoredAdvisorSettings = {
        factionId,
        role,
        unitTypeId,
        focus,
        opponentFactionId,
        mode,
        deployCount,
        veteran,
      };
      window.localStorage.setItem(ADVISOR_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // ignore storage failures
    }
  }, [
    deployCount,
    factionId,
    focus,
    mode,
    opponentFactionId,
    role,
    unitTypeId,
    veteran,
  ]);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CardTitle>Deployment Advisor</CardTitle>
            <span className="brut-tag">POC</span>
          </div>
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
            CLIENT-SIDE HEURISTIC // NO EXTRA API CALLS
          </span>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="max-w-5xl text-[13px] leading-relaxed text-[var(--text-secondary)]">
            Ranks live assaults and skirmishes for your faction from remaining army resources, assault-team pools,
            tier-level counter matchups, and how Warfunds are shared. Set how many ATs you want to deploy for a
            distribution plan, filter by opponent or engagement type, and mark engagements as yours when you put
            troops in so live additions are matched to your commitment and counted in your share while the battle
            stays eligible for adding more.{" "}
            <span className="font-semibold text-[var(--text)]">
              Matchups are unit-vs-tier, not just class-vs-class:
            </span>{" "}
            tanks rate aircraft near zero, heavy armor and tank destroyers answer medium armor while light armor
            struggles, and tanks or planes get strong value from recon vehicles.{" "}
            <span className="font-semibold text-[var(--text)]">
              Infantry is weighted for Warfund distribution:
            </span>{" "}
            kill rewards are split randomly among friendly ATs of the same class, while only infantry keeps a
            participation bonus even when the battle is lost.
          </p>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
            <div>
              <div className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Your faction
              </div>
              <ToggleGroup
                type="single"
                value={String(factionId)}
                onValueChange={changeFaction}
                className="flex flex-wrap"
                aria-label="Faction"
              >
                {FACTIONS.map((faction) => (
                  <ToggleGroupItem
                    key={faction.key}
                    value={String(faction.templateId)}
                    className="gap-1.5"
                  >
                    <span
                      className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
                      style={{ backgroundColor: factionColor(palette, faction.templateId) }}
                    />
                    {faction.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>

            <div>
              <div className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Score focus
              </div>
              <ToggleGroup
                type="single"
                value={focus}
                onValueChange={changeFocus}
                className="flex flex-wrap"
                aria-label="Score focus"
              >
                {ADVISOR_FOCUSES.map((entry) => (
                  <ToggleGroupItem key={entry.value} value={entry.value}>
                    {entry.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <div className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Deploying // class
              </div>
              <ToggleGroup
                type="single"
                value={role}
                onValueChange={changeRole}
                className="flex flex-wrap"
                aria-label="Assault team role"
              >
                {ADVISOR_ROLES.map((entry) => {
                  const Icon = ROLE_ICONS[entry.value];
                  return (
                    <ToggleGroupItem key={entry.value} value={entry.value} className="gap-1.5">
                      <Icon className="h-3.5 w-3.5" />
                      {entry.label}
                    </ToggleGroupItem>
                  );
                })}
              </ToggleGroup>
            </div>

            <div>
              <div className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Unit tier // {roleMeta.label}
              </div>
              <ToggleGroup
                type="single"
                value={unitType.id}
                onValueChange={changeUnitType}
                className="flex flex-wrap"
                aria-label="Unit tier"
              >
                {unitTypeOptions.map((unit) => (
                  <ToggleGroupItem key={unit.id} value={unit.id} title={unit.label}>
                    {unit.shortLabel}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.9fr)]">
            <div>
              <div className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Opponent filter
              </div>
              <ToggleGroup
                type="single"
                value={String(opponentFactionId)}
                onValueChange={changeOpponent}
                className="flex flex-wrap"
                aria-label="Opponent filter"
              >
                <ToggleGroupItem value="0">Any</ToggleGroupItem>
                {opponentOptions.map((faction) => (
                  <ToggleGroupItem
                    key={faction.key}
                    value={String(faction.templateId)}
                    className="gap-1.5"
                  >
                    <span
                      className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
                      style={{ backgroundColor: factionColor(palette, faction.templateId) }}
                    />
                    {faction.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>

            <div>
              <div className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Engagement type
              </div>
              <ToggleGroup
                type="single"
                value={mode}
                onValueChange={changeMode}
                className="flex flex-wrap"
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
                      className={airSkirmishBlocked ? "cursor-not-allowed opacity-40" : undefined}
                    >
                      {entry.label}
                    </ToggleGroupItem>
                  );
                })}
              </ToggleGroup>
              {role === "air" ? (
                <p className="mt-1 font-mono text-[9px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-muted)]">
                  Aircraft and airborne ATs cannot join supply-line skirmishes.
                </p>
              ) : null}
            </div>

            <div>
              <div className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                ATs to deploy
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={deployCount}
                  onChange={(event) => changeDeployCount(event.target.value)}
                  aria-label="Number of ATs to deploy"
                  className="h-8 w-16 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[11px] font-black tabular-nums text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                />
                {DEPLOY_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setDeployPreset(preset)}
                    aria-pressed={deployCount === preset}
                    className={cn(
                      "inline-flex h-8 items-center justify-center border-2 border-[var(--border-hard)] px-2 font-mono text-[10px] font-bold uppercase tracking-[0.04em]",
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
          </div>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-3 py-2">
              <div className="font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Auto-estimated AT consumption // resupply investment
              </div>
              <p className="mt-1 font-mono text-[9px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-secondary)]">
                Pool-based, not a fixed percentage: compares expected friendly spawn demand (skirmish 5,000 WF //
                starting 12,000 WF // running 8,000 + 14,000 x players/36 WF, split 70% infantry/recon, 22% armor,
                8% air) against how many friendly resources of each type are already in the battle pool. More
                resources already present = lower consumption for your AT; nearly empty pool = higher. Resupply bill
                = estimated AT consumption % x full resupply D. Class spawn-rate multipliers: infantry 1.0, armor 0.8,
                recon 0.2, pilot 0.3, paratrooper 0.15 (most players play infantry; specialist classes are spawned far
                less). Kill bounties are capped by average KD=1 parity with that resupply loss (x matchup factor
                0.5-1.25) and by class-pool bounty share.
              </p>
            </div>
            <div>
              <div className="mb-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Veteran membership
              </div>
              <label className="flex cursor-pointer items-start gap-2 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 py-2 font-mono text-[10px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text)] hover:bg-[var(--surface-muted)]">
                <input
                  type="checkbox"
                  checked={veteran}
                  onChange={(event) => setVeteran(event.target.checked)}
                  aria-label="Veteran membership active"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
                />
                <span>
                  Veteran active // x{VETERAN_WARFUND_MULTIPLIER} Warfunds
                  <span className="mt-0.5 block text-[9px] font-bold text-[var(--text-muted)]">
                    Applies to participation p, victory v, and kill bounties. Resupply cost unchanged.
                  </span>
                </span>
              </label>
            </div>
          </div>

          <div className="flex items-start gap-2 border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-3 py-2">
            <RoleIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text)]" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-mono text-[10px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-secondary)]">
                {unitType.label} // {unitType.summary}
              </p>
              <p className="font-mono text-[9px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-muted)]">
                {roleMeta.summary} SCORE FOCUS // {focusMeta.label}: {focusMeta.summary} WEIGHTS: WF {weightPct.warfund}% // MATERIAL {weightPct.material}% // ACTIVITY {weightPct.activity}%
              </p>
            </div>
          </div>

          {latestError ? (
            <div className="border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
              LATEST FEED ERROR: {latestError}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {latestLoading && !latest ? (
        <div className="flex justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-12">
          <LoadingSpinner label="LOADING DEPLOYMENT ADVISOR" />
        </div>
      ) : !latest?.warMap ? (
        <Card>
          <CardContent className="py-10 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            DEPLOYMENT ADVISOR DATA UNAVAILABLE // NO LIVE WAR MAP RESOURCES
          </CardContent>
        </Card>
      ) : (
        <>
          <StatGrid className="grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Top advisor score"
              value={summary.bestPick ? `${Math.round(summary.bestPick.scores.overall)}` : "-"}
              sublabel={
                summary.bestPick
                  ? `${summary.bestPick.title} // ${summary.bestPick.tags[0] ?? ""}`
                  : "NO MATCHES"
              }
              markColor={factionColor(palette, factionId)}
            />
            <StatCard
              label="Ranked options"
              value={formatNumber(summary.total)}
              sublabel={`${formatNumber(summary.running)} RUNNING // ${formatNumber(summary.starting)} STARTING // ${formatNumber(summary.skirmishes)} SKIRMISH`}
            />
            <StatCard
              label="Best kill share"
              value={summary.bestShare ? `1 in ${formatNumber(summary.bestShare.poolWithYou)}` : "-"}
              sublabel={
                summary.bestShare
                  ? `${summary.bestShare.title} // ${poolLabel} pool ${formatNumber(summary.bestShare.rolePool)} + you`
                  : "NO MATCHES"
              }
              markColor="#ffd400"
            />
            <StatCard
              label="Enemy WF exposed"
              value={formatWarfunds(summary.totalEnemyWarfundExposure)}
              sublabel="SUM OF REMAINING ENEMY RESOURCE VALUE // ALL RANKED OPTIONS"
              markColor="#ff4d00"
            />
          </StatGrid>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
            <div className="min-w-0 space-y-4">
              {factionCommitments.length > 0 ? (
                <DeploymentCommitmentsCard
                  commitments={factionCommitments}
                  snapshot={latest}
                  onClear={clearCommitment}
                  onSetManualCount={setCommitmentManualCount}
                />
              ) : null}
              {candidates.length > 0 ? (
                <DistributionPlanCard
                  plan={allocationPlan}
                  unitTypeLabel={unitType.label}
                  onCommit={commitCandidate}
                />
              ) : null}
              <Card>
                <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
                  <CardTitle>Ranked Battles // {unitType.label}</CardTitle>
                  <span className="font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    CLICK A ROW FOR THE FULL LEDGER // HOVER TAGS FOR DETAILS
                  </span>
                </CardHeader>
                <CardContent className="p-0">
                  {summary.excludedEnding > 0 || summary.excludedUnreachable > 0 ? (
                    <div className="border-b border-[var(--border)] bg-[var(--surface-muted)] px-4 py-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                      HIDDEN // {formatNumber(summary.excludedEnding)} ENDING // {formatNumber(summary.excludedUnreachable)} UNREACHABLE BY SUPPLY NETWORK
                    </div>
                  ) : null}
                  {candidates.length === 0 ? (
                    <div className="px-4 py-10 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      NO ELIGIBLE {modeLabel} FOR {factionLabel(factionId).toUpperCase()}{opponentLabel} // CHECK FILTERS OR LIVE RESOURCE ROWS
                    </div>
                  ) : (
                    <>
                      {visibleCandidates.map((candidate, index) => (
                        <CandidateRow
                          key={candidate.id}
                          candidate={candidate}
                          rank={index + 1}
                          palette={palette}
                          role={role}
                          unitType={unitType}
                          focus={focus}
                          plannedCount={plannedById.get(candidate.id) ?? 0}
                          expanded={expandedId === candidate.id}
                          onToggle={() =>
                            setExpandedId((current) => (current === candidate.id ? null : candidate.id))
                          }
                          onCommit={(count) =>
                            commitCandidate(candidate.id, candidate.title, count)
                          }
                        />
                      ))}
                      {candidates.length > 12 ? (
                        <div className="border-t-2 border-[var(--border-hard)] p-3">
                          <button
                            type="button"
                            onClick={() => setShowAll((current) => !current)}
                            className="inline-flex h-8 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[10px] font-black uppercase tracking-wider text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--surface-muted)]"
                          >
                            {showAll ? "SHOW TOP 12" : `SHOW ALL ${formatNumber(candidates.length)}`}
                          </button>
                        </div>
                      ) : null}
                    </>
                  )}
                </CardContent>
              </Card>
            </div>

            <aside className="min-w-0 space-y-4">
              <SideSummaryCard
                title="Unit Counter Profile"
                tag={`${roleMeta.label.toUpperCase()} // ${poolLabel.toUpperCase()} POOL`}
                items={[
                  {
                    label: `${unitType.label} // ${roleMeta.label}`,
                    body: unitType.summary,
                  },
                  {
                    label: `Flat pay & full resupply // veteran x${veteranMultiplier}`,
                    body: `Participation p ${formatNumber(unitEcon.participationBonus)} // Victory v ${formatNumber(unitEcon.victoryBonus)} // Full resupply D ${formatNumber(unitEcon.fullResupplyCost)} // Break-even bounty at full use: ${formatNumber(Math.max(0, unitEcon.fullResupplyCost - veteranMultiplier * unitEcon.participationBonus))} loss / ${formatNumber(Math.max(0, unitEcon.fullResupplyCost - veteranMultiplier * (unitEcon.participationBonus + unitEcon.victoryBonus)))} win. ${
                      veteranMultiplier * unitEcon.participationBonus >= unitEcon.fullResupplyCost
                        ? "Participation bonus alone covers full resupply if p is paid."
                        : veteranMultiplier * (unitEcon.participationBonus + unitEcon.victoryBonus) >= unitEcon.fullResupplyCost
                          ? "Win bonus plus p covers full resupply."
                          : "Kill bounties must cover the resupply gap."
                    }`,
                  },
                  {
                    label: "Strong targets",
                    body: highlights.strong
                      .map((target) => `${target.label} x${target.weight}`)
                      .join(" · "),
                  },
                  {
                    label: "Weak / avoid targets",
                    body: highlights.weak
                      .map((target) => `${target.label} x${target.weight}`)
                      .join(" · "),
                  },
                ]}
              />

              <SideSummaryCard
                title="Warfund Distribution"
                tag="WARFUND LENS"
                items={[
                  {
                    label: "Bounty pool = killer's character class",
                    body: "When a player of your character class destroys an enemy resource, that resource's WF bounty is randomly assigned whole to one friendly AT in the same class pool. Infantry killing a tank earns the tank bounty for a random infantry-pool AT. Expected 1/N share assumes uniform random assignment.",
                  },
                  {
                    label: "Kill mix: classes mostly kill their own class",
                    body: "Infantry mostly kills infantry and soft targets, with only occasional high-value armor kills; armor mostly fights armor and recon vehicles, with occasional soft-target kills. A destroyed tank is worth a lot but is a small percentage of total kills. Aircraft are the exception and hit ground targets heavily; paratroopers mostly kill infantry. Counter weights reflect this kill mix.",
                  },
                  {
                    label: "Reference returns // expected KD",
                    body: "Calibrated to realistic full-use outcomes: Infantry at neutral conditions without Veteran returns ~105% of full resupply D (net +5%); because the advisor picks favorable battles, filtered plans land around 10-30% profit per cycle. Veteran x1.75 raises the neutral reference to ~184% gross (~210% on selected plans). Expected KD by class (infantry 1.0, armor 1.5, recon 1.15, pilots 1.6, paratroopers 0.7 x airborne risk 0.4) adjusts the class reference; paratroopers stay below break-even. Matchup factor (0.5-1.25 from equipment favor) adjusts the bounty portion. Expected bounty is tied to your own expected resupply loss (KD parity), not the size of the enemy stockpile; enemy composition only affects target fit/equipment favor and kill-mix weights.",
                  },
                  {
                    label: "Pools are per access point / line",
                    body: "Research indicates the real game pools same-class ATs per access point, not whole battle. The stats API only exposes mission-wide AT counts, so battle pools are approximations; supply-line skirmishes are scored as individual line candidates. An almost-empty line can be worth deploying to because flat p/v are paid per AT and a small pool keeps a larger bounty share.",
                  },
                  {
                    label: "Flat p and v are not diluted",
                    body: "Each AT earns p (participation) plus v on a win. Local commandnodetemplate values: Guard p 400 / v 150; Motorized Guard 1900/150; Infantry 800/150; Motorized Infantry 3800/150; Mechanized Infantry 4800/150. Armor, recon, pilot, and airborne ATs have p = 0 and larger win bonuses (e.g. Heavy Armor 7586 US / 8936 GE+SU). Veteran membership multiplies p, v, and kill bounties by 1.75; resupply cost is unchanged.",
                  },
                  {
                    label: "Infantry break-even depends on type",
                    body: "Motorized Guard and Mechanized Infantry have participation bonuses above full resupply (p >= D), so bounties are upside if p is paid. Guard and Infantry rely on bounties: at full use and N = 1, Guard needs about 26 infantry-equivalent kills on a loss or 23 on a win before bonuses; one medium-armor kill pays 250 WF.",
                  },
                  {
                    label: "Airborne ATs are high-risk",
                    body: "Paratroopers and Pathfinders have no participation bonus and very high resupply cost, making them notoriously hard to profit with. The POC applies an additional x0.4 airborne wipe/drop attrition factor to their KD=1 bounty parity, on top of normal pool consumption and bonus eligibility scaling.",
                  },
                  {
                    label: "Bounty = victim resupply cost",
                    body: "Infantry 40, tank crew 45, recon 76, light armor 165, medium armor 250, tank destroyer 275, heavy armor 350, fighter plane 650, transport plane 250, recon plane 290, heavy fighter 950. Enemy remaining WF here is the exposure if those resources are destroyed.",
                  },
                  {
                    label: "Sources & caveats",
                    body: "H&G Wiki (Assault Team, Warfunds, Previous Changelogs) and local commandnodetemplate bonuses (also matching the 2022 community extraction). Uniform 1/N, p eligibility, and whole-battle pooling are unverified model assumptions; Veteran x1.75, consecutive-win cost scaling, and actual resource consumption are not included.",
                  },
                ]}
              />

              <SideSummaryCard
                title="Score Model"
                tag={`${focusMeta.label.toUpperCase()} // POC`}
                items={[
                  {
                    label: `Overall = (WF ${weightPct.warfund}% + Material ${weightPct.material}% + Activity ${weightPct.activity}%) x State x Morale`,
                    body: "Balanced defaults: infantry 60/25/15 (participation bonus does not require a win, but kill rewards are diluted by the infantry pool); other roles 45/35/20 (victory bonus only). Focus overrides: Warfund farm 75/15/10; Material edge 20/65/15. WF score is min-max normalised expected net WF across current options, so moderate net WF differences can move it a lot. State factor: 0.35 running, 0.78 starting, 0.85 skirmish, 0.95 emergency (LOW FRIENDLY RESOURCES). Morale factor is ~0.90-0.95 by expected morale loss. Expanded rows show the full breakdown.",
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
                    body: "Use I WILL SEND or Mark as my deployment to record ATs you are putting into an engagement. The advisor stores the current friendly count for that unit type, credits your existing ATs to your share, and on each live update matches new friendly ATs of that unit type in that engagement to your commitment. The battle stays in rankings and can still be recommended for more ATs. You can manually adjust your AT count for that specific unit type in the commitments panel; existing share = your ATs / current pool. The public aggregate API cannot identify owners, so simultaneous additions by other players may also be credited.",
                  },
                  {
                    label: "Resupply investment & Veteran",
                    body: "You only resupply resources actually spawned/consumed, not the full AT every battle. Consumption is pool-based: expected friendly spawn demand (skirmish 5k WF, starting 12k WF, running 8k + 14k x players/36 WF; split 70% infantry/recon, 22% armor, 8% air, then scaled by class spawn rate: infantry 1.0, armor 0.8, recon 0.2, pilot 0.3, paratrooper 0.15) is compared with how many friendly resources of each type are already present in the battle pool plus your own AT. Bucket depletion = min(1, demand x share / pool); your AT's use% is the WF-weighted average across its own resource composition. More existing resources in that bucket = lower consumption. Expected resupply cost = use% x full resupply D; net WF = gross - resupply. Participation/victory bonuses are scaled by min(1, use% / 100%) because a barely-used AT is less likely to earn full bonus. Distribution plan caps specialist stacking per battle (recon 2, para 2, pilot 3, armor 4; 6 if no friendly infantry is present). Veteran multiplies Warfund rewards by 1.75 and does not change resupply cost.",
                  },
                ]}
              />

              <SideSummaryCard
                title="Morale & Tempo"
                tag="LOCAL TEMPLATE"
                items={[
                  {
                    label: "Morale change: -10 win / -20 loss",
                    body: "Source: local CommandNodeMoraleTemplate (2023 client) has max 100, 20 morale spent entering battle, 10 recovered on a win, 0.15/min ambient regen, and Hors de Combat below 25. The H&G wiki Morale page matches: 20 spent entering for both sides, 10 earned by winning. Net result: -10 on a win, -20 on a loss.",
                  },
                  {
                    label: "Expected loss & recovery",
                    body: "Expected net = win% x 10 + (1 - win%) x 20. Recovery at 0.15/min: ~1h 7m after a win (-10), ~2h 13m after a loss (-20). At an 18% win chance the expected loss is -18.2 (~2h 1m). No morale badges assumed.",
                  },
                  {
                    label: "Skirmish tempo penalty",
                    body: "Skirmishes usually last less time than assaults for the same 20 entry morale, so they automatically get activity 25 (vs 70-100 for running assaults) and a 0.85x overall penalty. An almost-empty line can still rank if its flat p/v and bounty share are strong, but it will not outrank a good assault automatically.",
                  },
                  {
                    label: "What this means for deployment",
                    body: "Prefer running assaults with strong expected WF per morale spent; value high win-chance battles because they return 10 morale; and plan recovery between battles for the same AT. The planner does not know your individual AT morale or whether you have morale badges.",
                  },
                ]}
              />

              <SideSummaryCard
                title="Tag Legend"
                tag="WHAT TAGS MEAN"
                items={[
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
                    label: "RUNNING / STARTING / SKIRMISH",
                    body: "RUNNING = action server live with players (0.35x advice penalty; 0.95x if LOW FRIENDLY RESOURCES); STARTING = active assault without action game yet (0.78x); SKIRMISH = supply-line skirmish (0.85x).",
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
                    label: "PLAN xN / TOP PICK / I WILL SEND / YOURS xN",
                    body: "PLAN xN = number of ATs the distribution plan assigns here. TOP PICK = highest overall score under current settings. I WILL SEND xN marks N ATs of the selected unit type as your deployment commitment to this engagement; live additions of that unit type are matched to it. YOURS xN = existing ATs of the selected pool class credited to you by your commitments, included in your total share and plan shares. The battle stays eligible for adding more ATs.",
                  },
                ]}
              />

              <Card>
                <CardHeader className="flex-row items-center justify-between gap-2">
                  <CardTitle>Live Snapshot</CardTitle>
                  <Target className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                </CardHeader>
                <CardContent className="space-y-2 font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Captured</span>
                    <span>{latest.capturedAt ? formatDateTime(latest.capturedAt) : "UNKNOWN"}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-[var(--text-muted)]">Selection</span>
                    <span className="text-right">
                      {factionLabel(factionId).toUpperCase()} // {roleMeta.label.toUpperCase()} // {unitType.shortLabel.toUpperCase()} // {focusMeta.label.toUpperCase()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-[var(--text-muted)]">Filters</span>
                    <span className="text-right">
                      {opponentFactionId > 0 ? `VS ${factionLabel(opponentFactionId).toUpperCase()}` : "ANY OPPONENT"} // {modeLabel} // {formatNumber(deployCount)} ATs // {veteran ? `VETERAN x${VETERAN_WARFUND_MULTIPLIER}` : "STANDARD"} // AUTO RESUPPLY USE
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Eligible options</span>
                    <span>{formatNumber(summary.total)} OPTIONS</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-[var(--text-muted)]">Hidden</span>
                    <span className="text-right">
                      {formatNumber(summary.excludedEnding)} ENDING // {formatNumber(summary.excludedUnreachable)} UNREACHABLE
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-[var(--text-muted)]">Your deployments</span>
                    <span className="text-right">
                      {formatNumber(factionCommitments.length)} COMMITMENTS // {formatNumber(ownedAtsTotal)} {poolLabel.toUpperCase()} AT(s) COUNTED AS YOURS
                    </span>
                  </div>
                  <p className="border-t border-[var(--border)] pt-2 text-[9px] leading-relaxed text-[var(--text-muted)]">
                    POC FOCUS: calibrated mainly around Infantry economics; armor/recon/pilot/airborne numbers are
                    rougher class-based estimates. Running assaults take a 0.35x advice penalty (softened to 0.95x only when friendly
                    resources are critically low), starting battles 0.78x, skirmishes 0.85x; assumes whole-battle
                    pools (real pools are per access point), class kill-mix weights (own class primary; planes
                    exception; paras mostly infantry), calibrated class returns anchored
                    to Infantry ~105% neutral gross without Veteran (~10-30% on selected plans; ~184% neutral /
                    ~210% selected gross with Veteran) adjusted by expected KD (infantry 1.0, armor 1.5, recon 1.15, pilots 1.6, paratroopers
                    0.7 x airborne risk 0.4) and matchup factor 0.5-1.25, bonus eligibility scaled by expected use
                    fraction, win% from faction war win rate + equipment favor + defender/attacker side adjustment,
                    resupply cost = pool-based auto AT consumption x full template D (spawn demand x class spawn-rate
                    multiplier vs friendly resources already present), specialist per-battle stacking caps (recon 2 /
                    para 2 / pilot 3 / armor 4; 6 without friendly infantry), and morale from local
                    CommandNodeMoraleTemplate (20 entry, +10 on win = net -10 win / -20 loss; 0.15/min regen; Hors de
                    Combat below 25) with no badges. Warfund rewards are standard unless Veteran is checked (x1.75 on
                    p, v, bounties). It ignores consecutive-win cost scaling, account inventory, map layout, capture
                    progress, and exact kill counts. Not a win probability or guaranteed payout.
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="flex-row items-center justify-between gap-2">
                  <CardTitle>More</CardTitle>
                  <Users className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2 font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1 border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-2 py-1">
                    <Trophy className="h-3.5 w-3.5" />
                    {formatNumber(summary.bestPick?.scores.warfund ?? 0)} WF SCORE
                  </span>
                  <span className="inline-flex items-center gap-1 border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-2 py-1">
                    <Info className="h-3.5 w-3.5" />
                    SOURCES: H&G WIKI + PUBLIC CHANGELOG
                  </span>
                </CardContent>
              </Card>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
