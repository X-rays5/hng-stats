import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  Eye,
  Plane,
  Shield,
  Target,
  Trash2,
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
import {
  BATTLEFIELDS_BY_ID,
  buildSkirmishRows,
  factionColor,
  factionLabel,
} from "@/lib/warMap";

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
      const key = `${factionTemplateId}:${candidateId}`;
      let commitment = byKey.get(key);
      if (!commitment) {
        commitment = {
          key,
          factionTemplateId,
          candidateId,
          title,
          ats: [],
          ...(typeof warId === "string" && warId.length > 0 ? { warId } : {}),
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
      if (value.factionTemplateId !== 1 && value.factionTemplateId !== 2 && value.factionTemplateId !== 3) {
        continue;
      }
      if (typeof value.candidateId !== "string" || value.candidateId.length === 0) continue;
      if (typeof value.title !== "string" || value.title.length === 0) continue;
      const createdAt = typeof value.createdAt === "number" ? value.createdAt : Date.now();
      const updatedAt = typeof value.updatedAt === "number" ? value.updatedAt : createdAt;
      if (Array.isArray(value.ats)) {
        for (const rawAt of value.ats.slice(0, 50)) {
          if (!rawAt || typeof rawAt !== "object") continue;
          const at = rawAt as Record<string, unknown>;
          if (typeof at.unitTypeId !== "string") continue;
          const requested = Math.min(
            999,
            Math.max(1, Math.round(typeof at.requested === "number" ? at.requested : 1)),
          );
          const atCount =
            typeof at.atCount === "number" && Number.isFinite(at.atCount)
              ? Math.min(999, Math.max(0, Math.round(at.atCount)))
              : 0;
          addAt(
            value.factionTemplateId,
            value.candidateId,
            value.title,
            at.unitTypeId,
            requested,
            atCount,
            value.warId,
            createdAt,
            updatedAt,
          );
        }
      } else if (typeof value.unitTypeId === "string") {
        const requested = Math.min(
          999,
          Math.max(1, Math.round(typeof value.requested === "number" ? value.requested : 1)),
        );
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
          value.title,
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
            title={`I will put ${formatNumber(commitCount)} ${unitType.label} AT(s) into this engagement. Set your existing AT count manually in Your Deployment Commitments.`}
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
              {candidate.recommendedLine ? (
                <span
                  className="brut-tag"
                  title={`Recommended existing attack line: ${candidate.recommendedLine.abbr} from ${candidate.recommendedLine.neighborName}. Fewest friendly ${poolLabel} pool ATs (${formatNumber(candidate.recommendedLine.friendlyPool)}), ${formatNumber(candidate.recommendedLine.friendlyATs)} friendly AT(s) on this line.`}
                  style={{ backgroundColor: "#00e5ff", color: "#001014" }}
                >
                  LINE {candidate.recommendedLine.abbr} ← {candidate.recommendedLine.neighborName}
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
          Your AT count for this unit type is manual; edit it in Your Deployment Commitments to update your share. The battle stays eligible for adding more.
        </span>
      </section>
      {candidate.kind === "battle" ? (
        role === "air" ? (
          <section className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 py-2 font-mono text-[9px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-secondary)]">
            Battle lines // Air units cannot choose specific lines; they are assigned randomly.
          </section>
        ) : (
          <section className="border-2 border-[var(--border-hard)] bg-[var(--surface)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2">
              <h4 className="font-mono text-[9px] font-black uppercase tracking-[0.12em] text-[var(--text)]">
                Battle Lines // Which ATs Are On Each Line
              </h4>
              <span className="font-mono text-[8px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                EXISTING LINES ONLY // QUIET LINES ARE NEVER SUGGESTED
              </span>
            </div>
            {candidate.battleLines.length === 0 ? (
              <div className="px-3 py-3 font-mono text-[9px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-muted)]">
                NO PER-LINE AT BREAKDOWN AVAILABLE FOR THIS BATTLE YET // LIVE BATTLE DETAILS REFRESH EVERY 10S
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-left text-[11px]">
                  <thead className="bg-[var(--surface-muted)] font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                    <tr>
                      <th className="px-3 py-2 font-medium">Line into town</th>
                      <th className="px-3 py-2 font-medium">Friendly ATs on line</th>
                      <th className="px-3 py-2 text-right font-medium">{poolLabel} pool</th>
                      <th className="px-3 py-2 text-right font-medium">1-AT share on line</th>
                      <th className="px-3 py-2 font-medium">Enemy ATs on line</th>
                    </tr>
                  </thead>
                  <tbody>
                    {candidate.battleLines.map((line) => (
                      <tr
                        key={line.accessPointTemplateId}
                        className={cn(
                          "border-t border-[var(--border)]",
                          line.isRecommended && "bg-[var(--surface-muted)]",
                        )}
                      >
                        <td className="px-3 py-2 align-top">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-black text-[var(--text)]">
                              {line.isDefensePool ? "DEFENSE POOL" : `LINE ${line.abbr}`}
                            </span>
                            {!line.isDefensePool ? (
                              <span className="text-[var(--text-secondary)]">
                                ← {line.neighborName}
                              </span>
                            ) : null}
                            {line.isRecommended ? (
                              <span
                                className="brut-tag"
                                title={`Fewest friendly ${poolLabel} pool ATs among existing attack lines.`}
                                style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
                              >
                                USE THIS LINE
                              </span>
                            ) : null}
                          </div>
                          <div className="font-mono text-[8px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                            {line.isDefensePool
                              ? "Objectives pool // defenders do not pick a line"
                              : `Existing supply line ${line.lineId ?? "?"} // does not open a new line`}
                          </div>
                        </td>
                        <td className="px-3 py-2 align-top">
                          {line.friendly ? (
                            <>
                              <div className="font-mono font-black tabular-nums text-[var(--text)]">
                                {formatNumber(line.friendlyATs)} AT(s)
                              </div>
                              <div className="mt-1 flex flex-wrap gap-1">
                                {line.friendly.assaultTeams.map((team) => (
                                  <span key={team.commandNodeTemplateId} className="brut-tag-muted">
                                    {team.name} x{formatNumber(team.count)}
                                  </span>
                                ))}
                              </div>
                            </>
                          ) : (
                            <span className="text-[var(--text-muted)]">-</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right align-top font-mono font-black tabular-nums text-[var(--text)]">
                          {formatNumber(line.friendlyPool)}
                        </td>
                        <td className="px-3 py-2 text-right align-top font-mono tabular-nums text-[var(--text-secondary)]">
                          {line.friendlyPresent ? `${line.nextAtSharePct.toFixed(1)}%` : "-"}
                        </td>
                        <td className="px-3 py-2 align-top">
                          {line.enemy ? (
                            <>
                              <div className="font-mono font-black tabular-nums text-[var(--text)]">
                                {formatNumber(line.enemyATs)} AT(s)
                              </div>
                              <div className="mt-1 flex flex-wrap gap-1">
                                {line.enemy.assaultTeams.map((team) => (
                                  <span key={team.commandNodeTemplateId} className="brut-tag-muted">
                                    {team.name} x{formatNumber(team.count)}
                                  </span>
                                ))}
                              </div>
                            </>
                          ) : (
                            <span className="text-[var(--text-muted)]">-</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="space-y-1 border-t border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 font-mono text-[8px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-muted)]">
              <p>
                {candidate.recommendedLine
                  ? `RECOMMENDED: LINE ${candidate.recommendedLine.abbr} ← ${candidate.recommendedLine.neighborName} // ${formatNumber(candidate.recommendedLine.friendlyPool)} ${poolLabel} pool ATs // ${formatNumber(candidate.recommendedLine.friendlyATs)} friendly AT(s) on this line`
                  : candidate.side === "defender"
                    ? "DEFENDING: YOU DO NOT PICK AN ATTACK LINE // YOUR ATs SHARE THE OBJECTIVE POOL; ENEMY ATTACK LINES ARE SHOWN ABOVE"
                    : "NO EXISTING FRIENDLY ATTACK LINE TO RECOMMEND // QUIET LINES ARE NOT SUGGESTED BECAUSE JOINING ONE WOULD OPEN A NEW LINE"}
              </p>
              <p>
                Recommendation picks the existing friendly attack line with the fewest friendly {poolLabel} pool ATs, then fewest total friendly ATs. Quiet lines with no friendly ATs are never suggested.
              </p>
            </div>
          </section>
        )
      ) : null}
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
              <table className="w-full min-w-[1180px] border-collapse text-left text-[11px]">
                <thead className="bg-[var(--surface-muted)] font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2 text-left font-medium">Commit</th>
                    <th className="px-4 py-2 font-medium">Engagement</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium">Line to use</th>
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
                            title={`I will put ${formatNumber(row.count)} ${unitTypeLabel} AT(s) into this engagement. Set your existing AT count manually in Your Deployment Commitments.`}
                            className="inline-flex h-6 items-center whitespace-nowrap border-2 border-[var(--border-hard)] bg-[var(--accent)] px-2 font-mono text-[9px] font-black uppercase tracking-[0.04em] text-[var(--accent-fg)] shadow-[2px_2px_0_var(--shadow-hard)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
                          >
                            I WILL SEND x{formatNumber(row.count)}
                          </button>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-bold text-[var(--text)]">{row.title}</div>
                          {row.ownedAts > 0 ? (
                            <div className="mt-0.5 font-mono text-[8px] font-bold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                              YOURS x{formatNumber(row.ownedAts)} included
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className="brut-tag"
                            style={{ backgroundColor: status.background, color: status.color }}
                          >
                            {status.label}
                          </span>
                        </td>
                        <td className="px-4 py-2.5">
                          {row.lineToUse ? (
                            <span
                              className={cn(
                                "inline-flex items-center border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.04em]",
                                row.lineToUse.startsWith("LINE ")
                                  ? "border-[var(--border-hard)] bg-[var(--surface-muted)] text-[var(--text)]"
                                  : "border-[var(--border)] text-[var(--text-secondary)]",
                              )}
                            >
                              {row.lineToUse}
                            </span>
                          ) : (
                            <span className="font-mono text-[9px] text-[var(--text-muted)]">-</span>
                          )}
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
        title="Manually set how many ATs of this unit type are yours in this engagement."
        className="h-6 w-16 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-1 text-right font-mono text-[10px] font-black tabular-nums text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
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
  onSetCount,
  onAddManual,
}: {
  commitments: AdvisorDeploymentCommitment[];
  snapshot: Snapshot | null | undefined;
  engagementOptions: Array<{ id: string; title: string; label: string }>;
  onClear: (key: string) => void;
  onSetCount: (key: string, unitTypeId: string, value: number) => void;
  onAddManual: (
    candidateId: string,
    title: string,
    unitTypeId: string,
    requested: number,
  ) => void;
}) {
  const [manualEngagementId, setManualEngagementId] = useState(
    engagementOptions[0]?.id ?? "",
  );
  const [manualUnitTypeId, setManualUnitTypeId] = useState(
    defaultUnitTypeForRole("infantry").id,
  );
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

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>Your Deployment Commitments</CardTitle>
          <span className="brut-tag">YOURS</span>
        </div>
        <span className="font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
          {formatNumber(commitments.length)} CITIES // ONE ENTRY PER CITY // MANUAL AT COUNTS
        </span>
      </CardHeader>
      <CardContent className="p-0">
        <div className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-3">
          <div className="mb-2 font-mono text-[9px] font-black uppercase tracking-[0.1em] text-[var(--text)]">
            Add any AT type manually
          </div>
          <div className="flex flex-wrap items-end gap-2 font-mono text-[9px] font-bold uppercase tracking-[0.04em]">
            <label className="flex min-w-[220px] flex-1 flex-col gap-1">
              <span className="text-[var(--text-muted)]">Engagement</span>
              <select
                value={manualEngagementId}
                onChange={(event) => setManualEngagementId(event.target.value)}
                aria-label="Manual commitment engagement"
                className="h-8 w-full border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 text-[9px] font-bold text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                {engagementOptions.length === 0 ? (
                  <option value="">No active engagements</option>
                ) : null}
                {engagementOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-[170px] flex-col gap-1">
              <span className="text-[var(--text-muted)]">AT type</span>
              <select
                value={manualUnitTypeId}
                onChange={(event) => setManualUnitTypeId(event.target.value)}
                aria-label="Manual commitment AT type"
                className="h-8 w-full border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 text-[9px] font-bold text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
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
              </select>
            </label>
            <label className="flex w-[86px] flex-col gap-1">
              <span className="text-[var(--text-muted)]">Commit</span>
              <input
                type="number"
                min={1}
                max={999}
                value={manualCount}
                onChange={(event) => setManualCount(event.target.value)}
                aria-label="Manual commitment AT count"
                className="h-8 w-full border-2 border-[var(--border-hard)] bg-[var(--surface)] px-1.5 text-right text-[10px] font-black tabular-nums text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              />
            </label>
            <button
              type="button"
              onClick={addManual}
              disabled={engagementOptions.length === 0}
              className="inline-flex h-8 items-center whitespace-nowrap border-2 border-[var(--border-hard)] bg-[var(--accent)] px-3 font-mono text-[9px] font-black uppercase tracking-[0.04em] text-[var(--accent-fg)] shadow-[2px_2px_0_var(--shadow-hard)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              ADD AT TYPE
            </button>
          </div>
          <p className="mt-1.5 font-mono text-[8px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-muted)]">
            Add any AT type to any active engagement; multiple AT types for the same city are combined into one city entry. Edit Your ATs for the manual count; committed ATs above your manual count are projected into battle calculations.
          </p>
        </div>
        {commitments.length === 0 ? (
          <div className="px-4 py-6 text-center font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
            NO DEPLOYMENT COMMITMENTS YET // ADD ANY AT TYPE ABOVE
          </div>
        ) : (
          <div className="divide-y-2 divide-[var(--border-hard)]">
            {commitments.map((commitment) => (
              <div key={commitment.key} className="px-4 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-bold text-[var(--text)]">{commitment.title}</div>
                    <div className="font-mono text-[8px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      {commitment.ats.length} AT TYPE(S) // ONE ENTRY FOR THIS CITY // MANUAL COUNTS
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onClear(commitment.key)}
                    title="Clear this city commitment and all its AT types."
                    className="inline-flex h-6 items-center gap-1 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[9px] font-black uppercase tracking-[0.04em] text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
                  >
                    <Trash2 className="h-3 w-3" />
                    CLEAR CITY
                  </button>
                </div>
                <div className="mt-2 space-y-1.5">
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
                    return (
                      <div
                        key={at.unitTypeId}
                        className="flex flex-wrap items-center gap-x-3 gap-y-2 border-2 border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-[9px] font-bold uppercase tracking-[0.04em] text-[var(--text-secondary)]"
                      >
                        <span className="font-black text-[var(--text)]">{unitLabel}</span>
                        <span
                          className="brut-tag"
                          title={
                            confirmed
                              ? "Your manual AT count meets or exceeds the committed count."
                              : partial
                                ? "Your manual AT count is below the committed count."
                                : "Enter how many ATs of this unit type are yours in the engagement."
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
                        <span className="text-[var(--text-muted)]">Committed</span>
                        <span className="font-black tabular-nums text-[var(--text)]">
                          x{formatNumber(at.requested)}
                        </span>
                        <span className="text-[var(--text-muted)]">Your ATs</span>
                        <CommitmentCountCell
                          count={at.atCount}
                          requested={at.requested}
                          onSetCount={(value) =>
                            onSetCount(commitment.key, at.unitTypeId, value)
                          }
                        />
                        <span className="text-[var(--text-muted)]">{poolLabel} pool</span>
                        <span className="font-black tabular-nums text-[var(--text)]">
                          {formatNumber(poolCount)}
                        </span>
                        <span className="text-[var(--text-muted)]">Share</span>
                        <span className="font-black tabular-nums text-[var(--text)]">
                          {sharePct === null ? "-" : `${sharePct.toFixed(1)}%`}
                        </span>
                        <span className="text-[8px] text-[var(--text-muted)]">
                          {live
                            ? `${formatNumber(live.unitCount)} of type in mission`
                            : "Engagement not live"}
                        </span>
                        {pending > 0 ? (
                          <span className="text-[8px] text-[var(--text-secondary)]">
                            +{formatNumber(pending)} committed projected into pool
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="space-y-1 border-t-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5 font-mono text-[9px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-muted)]">
          <p>
            Your AT counts are manual and never change automatically from live updates. Edit Your ATs for each
            unit type; your existing share follows your count divided by the current friendly pool. Committed ATs
            above your manual count are projected into the battle pool immediately as if already sent, so
            calculations and recommendations update without waiting for live data. Each city has one combined
            entry and stays eligible for fresh recommendations and plan slots.
          </p>
          <p>
            Live updates refresh the current pool and the live count of that unit type in the mission, but they
            do not modify your count or commitments. Clear a city to remove all its AT types.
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
  const engagementOptions = useMemo(() => {
    const warMap = latest?.warMap;
    if (!warMap) return [];
    const battles = (warMap.battleResources ?? []).map((battle) => {
      const title = BATTLEFIELDS_BY_ID.get(battle.battlefieldId)?.name ?? `Battlefield ${battle.battlefieldId}`;
      return { id: `battle:${battle.battlefieldId}`, title, label: `Battle // ${title}` };
    });
    const skirmishes = buildSkirmishRows(
      warMap.skirmishes,
      [...BATTLEFIELDS_BY_ID.values()],
    ).map((row) => {
      const title = `${row.from.name} - ${row.to.name}`;
      return { id: `skirmish:${row.id}`, title, label: `Line // ${title}` };
    });
    return [...battles, ...skirmishes];
  }, [latest]);
  const selectedPoolCommitments = useMemo(
    () =>
      factionCommitments.filter((commitment) =>
        commitment.ats.some(
          (at) => poolClassForUnitType(at.unitTypeId) === selectedPoolClass,
        ),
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
        focus,
        {
          opponentFactionId,
          mode,
          veteran,
        },
        selectedPoolCommitments,
      ),
    [
      factionId,
      focus,
      latest,
      mode,
      opponentFactionId,
      role,
      selectedPoolCommitments,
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
    setCommitments((current) => {
      const key = `${factionId}:${candidateId}`;
      const existing = current.find((entry) => entry.key === key);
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
          entry.key === key ? { ...entry, title, ats, updatedAt: now } : entry,
        );
      }
      return [
        ...current,
        createAdvisorCommitment(latest, factionId, candidateId, title, addUnitTypeId, count, now),
      ];
    });
  };

  const commitCandidate = (candidateId: string, title: string, requested: number) => {
    addCommitment(candidateId, title, unitType.id, requested);
    setExpandedId(null);
  };

  const clearCommitment = (key: string) => {
    setCommitments((current) => current.filter((entry) => entry.key !== key));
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
            troops in, then manually set your AT count to include it in your share while the battle stays eligible
            for adding more.{" "}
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
              <DeploymentCommitmentsCard
                commitments={factionCommitments}
                snapshot={latest}
                engagementOptions={engagementOptions}
                onClear={clearCommitment}
                onSetCount={setCommitmentCount}
                onAddManual={addCommitment}
              />
              {role === "air" ? (
                <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-3 font-mono text-[9px] font-bold uppercase leading-relaxed tracking-[0.04em] text-[var(--text-secondary)]">
                  Battle line advice // Air units cannot choose specific lines; they are assigned randomly.
                </div>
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
                    body: "Use I WILL SEND or Mark as my deployment to record ATs you are putting into an engagement, then manually enter your AT count for that specific unit type in the commitments panel. Counts never update automatically from live data; existing share = your ATs / current pool. Your existing ATs are included in plan shares and the battle stays in rankings, so it can still be recommended for more ATs.",
                  },
                  {
                    label: "Resupply investment & Veteran",
                    body: "You only resupply resources actually spawned/consumed, not the full AT every battle. Consumption is pool-based: expected friendly spawn demand (skirmish 5k WF, starting 12k WF, running 8k + 14k x players/36 WF; split 70% infantry/recon, 22% armor, 8% air, then scaled by class spawn rate: infantry 1.0, armor 0.8, recon 0.2, pilot 0.3, paratrooper 0.15) is compared with how many friendly resources of each type are already present in the battle pool plus your own AT. Bucket depletion = min(1, demand x share / pool); your AT's use% is the WF-weighted average across its own resource composition. More existing resources in that bucket = lower consumption. Expected resupply cost = use% x full resupply D; net WF = gross - resupply. Participation/victory bonuses are scaled by min(1, use% / 100%) because a barely-used AT is less likely to earn full bonus. Distribution plan caps specialist stacking per battle (recon 2, para 2, pilot 3, armor 4; 6 if no friendly infantry is present). Veteran multiplies Warfund rewards by 1.75 and does not change resupply cost.",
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
                    body: "PLAN xN = number of ATs the distribution plan assigns here. TOP PICK = highest overall score under current settings. I WILL SEND xN marks N ATs of the selected unit type as your deployment commitment to this engagement; enter your AT count manually in the commitments panel. YOURS xN = existing ATs of the selected pool class credited to you by your commitments, included in your total share and plan shares. The battle stays eligible for adding more ATs.",
                  },
                ]}
              />

            </aside>
          </div>
        </>
      )}
    </div>
  );
}
