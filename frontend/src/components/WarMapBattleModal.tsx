import { useEffect, useId, useMemo, useRef } from "react";
import { X } from "lucide-react";
import { ArCountdown } from "@/components/ArCountdown";
import { BattleAlertButton } from "@/components/BattleAlertButton";
import { Tag } from "@/components/ui/tag";
import type { Palette } from "@/lib/colors";
import type { WarMapActionGame, WarMapFactionResources } from "@/lib/api";
import { projectAutoResolver, type AutoResolverTiming } from "@/lib/autoResolver";
import { formatNumber } from "@/lib/format";
import { funSideSummary, type BattleFunStatus } from "@/lib/funBattle";
import { cn } from "@/lib/utils";
import { factionColor, factionLabel, factionShort } from "@/lib/warMap";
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
  arTiming?: AutoResolverTiming | null;
  isCapital?: boolean;
  palette: Palette;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function WarMapBattleModal({
  mode = "battle",
  battlefieldId,
  battlefieldName,
  owner = 0,
  actionGame,
  skirmish,
  resources,
  funStatus,
  arTiming,
  isCapital = false,
  palette,
  onClose,
}: WarMapBattleModalProps) {
  const isSkirmish = mode === "skirmish";
  const breakdowns = useMemo(() => getFactionResourceBreakdowns(resources), [resources]);
  const arProjection = useMemo(() => projectAutoResolver(resources), [resources]);
  const arSides = useMemo(
    () =>
      [...arProjection.sides].sort(
        (a, b) => b.warfundTotal - a.warfundTotal || a.factionTemplateId - b.factionTemplateId,
      ),
    [arProjection.sides],
  );
  const showArCountdown = !actionGame && Boolean(funStatus?.allFun) && Boolean(arTiming);
  const title = isSkirmish
    ? `${skirmish?.fromName ?? "Unknown"} — ${skirmish?.toName ?? "Unknown"}`
    : (battlefieldName ?? "Battle");
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const node = dialogRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusables = () =>
      node
        ? Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
            (element) => element.getClientRects().length > 0,
          )
        : [];
    const first = focusables()[0];
    (first ?? node)?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        node?.focus();
        return;
      }
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === firstItem || !node?.contains(active))) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && (active === lastItem || !node?.contains(active))) {
        event.preventDefault();
        firstItem.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus?.();
    };
  }, []);

  return (
    <div
      className="hng-modal-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="hng-modal-in flex max-h-[88vh] w-full max-w-5xl flex-col border-2 border-[var(--border-hard)] bg-[var(--surface)] shadow-[8px_8px_0_var(--shadow-hard)] outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="relative flex shrink-0 flex-col gap-3 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-5">
          <span className="absolute inset-y-0 left-0 w-1.5 bg-[var(--accent)]" aria-hidden="true" />
          <div className="min-w-0 pl-2">
            <div className="flex flex-wrap items-center gap-2">
              <Tag tone="muted">{isSkirmish ? "Skirmish" : "Battle"}</Tag>
              {isSkirmish ? (
                <Tag tone="skirmish">Supply line</Tag>
              ) : isCapital ? (
                <Tag tone="skirmish">Capital battle</Tag>
              ) : null}
              {actionGame ? (
                <Tag tone="live">
                  {isSkirmish
                    ? actionGame.ending
                      ? "Skirmish ending"
                      : "Skirmish running"
                    : actionGame.ending
                      ? "Battle ending"
                      : "Battle running"}
                </Tag>
              ) : !isSkirmish ? (
                <Tag tone="muted">Battle starting</Tag>
              ) : null}
            </div>
            <h2
              id={titleId}
              className="mt-2 font-sans text-[22px] leading-[1.05] font-black tracking-[-0.03em] text-[var(--text)] uppercase sm:text-[26px]"
            >
              {title}
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
              {isSkirmish ? (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="text-[13px] leading-none font-black text-[var(--skirmish)]"
                      aria-hidden="true"
                    >
                      ✕
                    </span>
                    Supply line skirmish
                  </span>
                  {skirmish && skirmish.excludedFactionTemplateId > 0 ? (
                    <span>Excludes: {factionLabel(skirmish.excludedFactionTemplateId)}</span>
                  ) : null}
                  <span>
                    {actionGame
                      ? `${formatNumber(actionGame.players)} players on action server`
                      : "No players on action server"}
                  </span>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block h-3 w-3 border border-[var(--border-hard)]"
                      style={{ backgroundColor: factionColor(palette, owner) }}
                    />
                    {factionLabel(owner)}
                  </span>
                  <span>
                    {actionGame
                      ? `${formatNumber(actionGame.players)} players on action server`
                      : "No players on action server"}
                  </span>
                </>
              )}
            </div>
            {funStatus ? (
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2.5 font-mono text-[11px] font-bold tracking-[0.03em] uppercase">
                <span
                  className={cn(
                    "inline-flex items-center border px-2 py-1 font-black",
                    funStatus.anyUnfun
                      ? "border-[var(--unfun)]/50 bg-[var(--unfun-tint)] text-[var(--unfun)]"
                      : "border-[var(--fun)]/50 bg-[var(--fun-tint)] text-[var(--fun)]",
                  )}
                >
                  {funStatus.anyUnfun ? "Unfun battle" : "Fun battle"} //{" "}
                  {funStatus.ticketsRequired} tickets
                  {funStatus.encounter ? " // Encounter" : ""}
                </span>
                {funStatus.sides.map((side) => (
                  <span
                    key={side.factionTemplateId}
                    className={cn(
                      "inline-flex items-center border px-2 py-1",
                      side.isFun
                        ? "border-[var(--fun)]/40 bg-[var(--fun-tint)] text-[var(--fun)]"
                        : "border-[var(--unfun)]/40 bg-[var(--unfun-tint)] text-[var(--unfun)]",
                    )}
                  >
                    {factionShort(side.factionTemplateId)} {funSideSummary(side)}{" "}
                    {side.isFun ? "OK" : "Short"}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2 self-end sm:self-start">
            {!isSkirmish && battlefieldId && battlefieldName ? (
              <BattleAlertButton battlefieldId={battlefieldId} battleName={battlefieldName} />
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label={isSkirmish ? "Close skirmish resources" : "Close battle resources"}
              title="Close"
              className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          {arProjection.hasData ? (
            <section className="mb-4 border-2 border-[var(--border-hard)] bg-[var(--surface-muted)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[var(--border-hard)] px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[10px] font-black tracking-[0.08em] text-[var(--text-secondary)] uppercase">
                    Auto-Resolver projection
                  </span>
                  <Tag tone={arProjection.tie ? "muted" : "live"}>
                    {arProjection.tie
                      ? "Projected tie"
                      : `Projected winner: ${factionShort(arProjection.winnerFactionTemplateId ?? 0)}`}
                  </Tag>
                </div>
                {showArCountdown && arTiming ? <ArCountdown timing={arTiming} /> : null}
              </div>
              <div className="grid gap-2 p-3.5 sm:grid-cols-2 xl:grid-cols-3">
                {arSides.map((side) => {
                  const isWinner = side.factionTemplateId === arProjection.winnerFactionTemplateId;
                  const color = factionColor(palette, side.factionTemplateId);
                  return (
                    <div
                      key={side.factionTemplateId}
                      className={cn(
                        "flex min-w-0 items-center justify-between gap-3 border-2 bg-[var(--surface)] px-3 py-2",
                        isWinner
                          ? "border-[var(--border-hard)] shadow-[2px_2px_0_var(--shadow-hard)]"
                          : "border-[var(--border)]",
                      )}
                      style={{ borderLeftWidth: 4, borderLeftColor: color }}
                    >
                      <span className="flex min-w-0 items-center gap-2 font-mono text-[11px] font-black tracking-[0.05em] text-[var(--text)] uppercase">
                        <span
                          aria-hidden="true"
                          className="inline-block h-2.5 w-2.5 shrink-0 border border-[var(--border-hard)]"
                          style={{ backgroundColor: color }}
                        />
                        <span className="truncate">{factionShort(side.factionTemplateId)}</span>
                        {isWinner ? (
                          <span className="shrink-0 text-[9px] text-[var(--live)]">AR PICK</span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-right font-mono text-[11px] font-bold tabular-nums text-[var(--text)]">
                        {formatNumber(side.warfundTotal)} WF
                        <span className="ml-2 text-[10px] text-[var(--text-muted)]">
                          {side.sharePct.toFixed(1)}%
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-3.5 py-2 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                <span>
                  {arProjection.tie
                    ? "Both sides have equal weighted resources"
                    : `${factionLabel(arProjection.winnerFactionTemplateId ?? 0)} ahead by ${formatNumber(arProjection.margin)} WF`}
                </span>
                <span>Weighted by live warfund resupply costs</span>
              </div>
            </section>
          ) : null}
          {breakdowns.length === 0 ? (
            <div className="border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-10 text-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
              No assault team resource data for this {isSkirmish ? "skirmish" : "battle"}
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
                const color = factionColor(palette, faction.factionTemplateId);
                return (
                  <section
                    key={faction.factionTemplateId}
                    className="flex min-w-0 flex-col border-2 border-[var(--border-hard)] bg-[var(--surface)]"
                    style={{ borderTopWidth: 4, borderTopColor: color }}
                  >
                    <header className="flex items-center justify-between gap-2 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-3.5 py-2.5">
                      <span className="flex min-w-0 items-center gap-2 font-mono text-[11px] font-black tracking-[0.05em] text-[var(--text)] uppercase">
                        <span
                          aria-hidden="true"
                          className="inline-block h-3 w-3 shrink-0 border border-[var(--border-hard)]"
                          style={{ backgroundColor: color }}
                        />
                        <span className="truncate">{factionLabel(faction.factionTemplateId)}</span>
                      </span>
                      <Tag tone="muted" className="shrink-0">
                        {formatNumber(faction.assaultTeamCount)} ATs
                      </Tag>
                    </header>

                    <div className="flex-1 space-y-4 p-3.5">
                      {orderedGroups.length === 0 ? (
                        <div className="font-mono text-[11px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                          No resource composition data
                        </div>
                      ) : (
                        orderedGroups.map((group) => (
                          <div key={group.label}>
                            <div className="border-b border-[var(--border)] pb-1.5 font-mono text-[10px] font-black tracking-[0.08em] text-[var(--text-muted)] uppercase">
                              {group.label}
                            </div>
                            <div className="mt-1.5 space-y-1.5">
                              {group.rows.map((row) => (
                                <div
                                  key={row.id}
                                  className="flex items-center justify-between gap-3 text-[12px]"
                                >
                                  <span className="truncate text-[var(--text-secondary)]">
                                    {row.label}
                                  </span>
                                  <span className="shrink-0 font-mono text-[12px] font-bold tabular-nums text-[var(--text)]">
                                    {formatNumber(row.count)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))
                      )}

                      {faction.assaultTeams.length > 0 ? (
                        <div className="border-t-2 border-[var(--border-hard)] pt-3">
                          <div className="font-mono text-[10px] font-black tracking-[0.08em] text-[var(--text-muted)] uppercase">
                            Assault teams
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {faction.assaultTeams.map((team) => (
                              <span
                                key={team.commandNodeTemplateId}
                                className="border border-[var(--border-hard)] bg-[var(--surface-muted)] px-2 py-1 font-mono text-[10px] font-bold tracking-[0.03em] text-[var(--text-secondary)] uppercase"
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

          <div className="mt-4 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
            Resources reported live by mission details // assault teams in battle
          </div>
        </div>
      </div>
    </div>
  );
}
