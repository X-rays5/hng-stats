import { useEffect, useMemo } from "react";
import { X } from "lucide-react";
import { BattleAlertButton } from "@/components/BattleAlertButton";
import type { Palette } from "@/lib/colors";
import type { WarMapActionGame, WarMapFactionResources } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import {
  FUN_COLOR,
  UNFUN_COLOR,
  funSideSummary,
  type BattleFunStatus,
} from "@/lib/funBattle";
import { cn } from "@/lib/utils";
import { getFactionResourceBreakdowns } from "@/lib/warResources";

export interface SkirmishModalInfo {
  fromName: string;
  toName: string;
  excludedFactionTemplateId: number;
}

interface WarMapBattleModalProps {
  mode?: "battle" | "skirmish";
  battlefieldId?: string;
  battlefieldName?: string;
  owner?: number;
  actionGame?: WarMapActionGame;
  skirmish?: SkirmishModalInfo;
  resources?: WarMapFactionResources[];
  funStatus?: BattleFunStatus;
  isCapital?: boolean;
  palette: Palette;
  onClose: () => void;
}

const SKIRMISH_COLOR = "#ffd400";

function factionShort(templateId: number): string {
  if (templateId === 1) return "US";
  if (templateId === 2) return "DE";
  if (templateId === 3) return "SU";
  return "NEUTRAL";
}

function factionLabel(templateId: number): string {
  if (templateId === 1) return "United States";
  if (templateId === 2) return "Germany";
  if (templateId === 3) return "Soviet Union";
  return "Neutral";
}

function factionColor(palette: Palette, templateId: number): string {
  if (templateId === 1) return palette.us;
  if (templateId === 2) return palette.de;
  if (templateId === 3) return palette.su;
  return palette.neutralSoft;
}

export function WarMapBattleModal({
  mode = "battle",
  battlefieldId,
  battlefieldName,
  owner = 0,
  actionGame,
  skirmish,
  resources,
  funStatus,
  isCapital = false,
  palette,
  onClose,
}: WarMapBattleModalProps) {
  const isSkirmish = mode === "skirmish";
  const breakdowns = useMemo(() => getFactionResourceBreakdowns(resources), [resources]);
  const title = isSkirmish
    ? `Skirmish // ${skirmish?.fromName ?? "Unknown"} — ${skirmish?.toName ?? "Unknown"}`
    : (battlefieldName ?? "Battle");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={isSkirmish ? `${title} resources` : `${title} battle resources`}
      onMouseDown={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-5xl flex-col border-2 border-[var(--border-hard)] bg-[var(--surface)] shadow-[6px_6px_0_var(--shadow-hard)]"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-sans text-[18px] font-black uppercase leading-tight tracking-[-0.01em] text-[var(--text)]">
                {title}
              </h2>
              {isSkirmish ? (
                <span
                  className="brut-tag"
                  style={{ backgroundColor: SKIRMISH_COLOR, color: "#1a1400" }}
                >
                  SKIRMISH
                </span>
              ) : isCapital ? (
                <span
                  className="brut-tag"
                  style={{ backgroundColor: "#ffd400", color: "#1a1400" }}
                >
                  CAPITAL BATTLE
                </span>
              ) : null}
              {!isSkirmish && actionGame ? (
                <span
                  className="brut-tag"
                  style={{ backgroundColor: "#00e5ff", color: "#001014" }}
                >
                  {actionGame.ending ? "BATTLE ENDING" : "BATTLE RUNNING"}
                </span>
              ) : !isSkirmish ? (
                <span className="brut-tag">BATTLE STARTING</span>
              ) : null}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
              {isSkirmish ? (
                <>
                  <span className="flex items-center gap-1.5">
                    <span style={{ color: SKIRMISH_COLOR }}>✕</span>
                    Supply line skirmish
                  </span>
                  {skirmish && skirmish.excludedFactionTemplateId > 0 ? (
                    <span>
                      Excludes: {factionLabel(skirmish.excludedFactionTemplateId)}
                    </span>
                  ) : null}
                </>
              ) : (
                <>
                  <span className="flex items-center gap-1.5">
                    <span
                      className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
                      style={{ backgroundColor: factionColor(palette, owner) }}
                    />
                    {factionLabel(owner)}
                  </span>
                  <span>
                    {actionGame
                      ? `${formatNumber(actionGame.players)} PLAYERS ON ACTION SERVER`
                      : "NO PLAYERS ON ACTION SERVER"}
                  </span>
                </>
              )}
            </div>
            {funStatus ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border)] pt-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.06em]">
                <span
                  className="font-black"
                  style={{ color: funStatus.anyUnfun ? UNFUN_COLOR : FUN_COLOR }}
                >
                  {funStatus.anyUnfun ? "UNFUN BATTLE" : "FUN BATTLE"} // {funStatus.ticketsRequired} TICKETS
                  {funStatus.encounter ? " // ENCOUNTER" : ""}
                </span>
                {funStatus.sides.map((side) => (
                  <span
                    key={side.factionTemplateId}
                    style={{ color: side.isFun ? FUN_COLOR : UNFUN_COLOR }}
                  >
                    {factionShort(side.factionTemplateId)} {funSideSummary(side)}{" "}
                    {side.isFun ? "OK" : "SHORT"}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!isSkirmish && battlefieldId && battlefieldName ? (
              <BattleAlertButton battlefieldId={battlefieldId} battleName={battlefieldName} />
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label={isSkirmish ? "Close skirmish resources" : "Close battle resources"}
              title="Close"
              className="flex h-8 w-8 shrink-0 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--surface-muted)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          {breakdowns.length === 0 ? (
            <div className="border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-8 text-center font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              NO ASSAULT TEAM RESOURCE DATA FOR THIS {isSkirmish ? "SKIRMISH" : "BATTLE"}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {breakdowns.map((faction) => {
                const groups = new Map<
                  string,
                  { label: string; order: number; rows: typeof faction.actualResources }
                >();
                for (const row of faction.actualResources) {
                  const existing = groups.get(row.groupKey);
                  if (existing) {
                    existing.rows.push(row);
                  } else {
                    groups.set(row.groupKey, {
                      label: row.groupLabel,
                      order: row.groupOrder,
                      rows: [row],
                    });
                  }
                }
                const orderedGroups = [...groups.values()].sort((a, b) => a.order - b.order);
                return (
                  <section
                    key={faction.factionTemplateId}
                    className="flex min-w-0 flex-col border-2 border-[var(--border-hard)] bg-[var(--surface)]"
                  >
                    <header className="flex items-center justify-between gap-2 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-3 py-2">
                      <span className="flex min-w-0 items-center gap-2 font-mono text-[10px] font-black uppercase tracking-[0.08em] text-[var(--text)]">
                        <span
                          className="inline-block h-3 w-3 shrink-0 border border-[var(--border-hard)]"
                          style={{ backgroundColor: factionColor(palette, faction.factionTemplateId) }}
                        />
                        {factionLabel(faction.factionTemplateId)}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] font-black uppercase tracking-wider text-[var(--text-secondary)]">
                        {formatNumber(faction.assaultTeamCount)} ATs
                      </span>
                    </header>

                    <div className="flex-1 space-y-3 p-3">
                      {orderedGroups.length === 0 ? (
                        <div className="font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                          NO RESOURCE COMPOSITION DATA
                        </div>
                      ) : (
                        orderedGroups.map((group) => (
                          <div key={group.label}>
                            <div className="border-b border-[var(--border)] pb-1 font-mono text-[8px] font-black uppercase tracking-[0.12em] text-[var(--text-muted)]">
                              {group.label}
                            </div>
                            <div className="mt-1 space-y-1">
                              {group.rows.map((row) => (
                                <div
                                  key={row.id}
                                  className="flex items-center justify-between gap-2 text-[11px]"
                                >
                                  <span className="truncate text-[var(--text-secondary)]">
                                    {row.label}
                                  </span>
                                  <span className="shrink-0 font-mono text-[11px] font-black tabular-nums text-[var(--text)]">
                                    {formatNumber(row.count)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))
                      )}

                      {faction.assaultTeams.length > 0 ? (
                        <div className="border-t-2 border-[var(--border-hard)] pt-2">
                          <div className="font-mono text-[8px] font-black uppercase tracking-[0.12em] text-[var(--text-muted)]">
                            Assault Teams
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {faction.assaultTeams.map((team) => (
                              <span
                                key={team.commandNodeTemplateId}
                                className={cn(
                                  "border border-[var(--border-hard)] bg-[var(--surface-muted)] px-1.5 py-0.5",
                                  "font-mono text-[8px] font-bold uppercase tracking-wider text-[var(--text-secondary)]",
                                )}
                              >
                                {team.name} ×{formatNumber(team.count)}
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </section>
                );
              })}
            </div>
          )}

          <div className="mt-4 font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
            RESOURCES REPORTED LIVE BY MISSION DETAILS // ASSAULT TEAMS IN BATTLE
          </div>
        </div>
      </div>
    </div>
  );
}
