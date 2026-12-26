import type { Palette } from "@/lib/colors";
import type { WarMapActionGame } from "@/lib/api";
import { UNFUN_COLOR } from "@/lib/funBattle";
import {
  BATTLEFIELDS_BY_ID,
  BATTLE_MARKER_COLOR,
  CAPITAL_IDS,
  LIVE_ACTION_COLOR,
  MAP_DATA,
  SKIRMISH_COLOR,
  factionColor,
  type ConnectionPathGroup,
  type SkirmishRow,
  type StaticBattlefield,
} from "@/lib/warMap";

export function WarMapSvgDefs({
  battleGlowFilterId,
  liveGlowFilterId,
  clipPathId,
  clipPathData,
  markerScale,
}: {
  battleGlowFilterId: string;
  liveGlowFilterId: string;
  clipPathId: string;
  clipPathData: string;
  markerScale: number;
}) {
  return (
    <defs>
      <filter id={battleGlowFilterId} x="-150%" y="-150%" width="400%" height="400%">
        <feGaussianBlur stdDeviation={3.2 * markerScale} />
      </filter>
      <filter id={liveGlowFilterId} x="-200%" y="-200%" width="500%" height="500%">
        <feGaussianBlur stdDeviation={4.5 * markerScale} />
      </filter>
      <clipPath id={clipPathId}>
        <path d={clipPathData} />
      </clipPath>
    </defs>
  );
}

export function WarMapConnectionsLayer({
  paths,
  markerScale,
  palette,
}: {
  paths: ConnectionPathGroup[];
  markerScale: number;
  palette: Palette;
}) {
  return (
    <g className="pointer-events-none">
      {paths.map((connection) => {
        const isSkirmish = connection.state === "skirmish";
        const isContested = connection.state === "contested";
        const stroke = isSkirmish
          ? SKIRMISH_COLOR
          : isContested
            ? palette.neutral
            : connection.owner === 0
              ? palette.neutral
              : factionColor(palette, connection.owner);
        const strokeOpacity = isSkirmish
          ? 0.95
          : isContested
            ? 0.55
            : connection.owner === 0
              ? 0.8
              : 0.55;
        return (
          <path
            key={`connection-${connection.state}-${connection.owner}`}
            d={connection.path}
            fill="none"
            stroke={stroke}
            strokeOpacity={strokeOpacity}
            strokeWidth={(isSkirmish ? 2.7 : isContested ? 1.7 : 2) * markerScale}
            strokeLinecap="round"
            strokeDasharray={
              isContested ? `${5 * markerScale} ${4 * markerScale}` : undefined
            }
          />
        );
      })}
    </g>
  );
}

export function WarMapCityDotsLayer({
  battlefields,
  ownerByBattlefield,
  hoveredId,
  markerScale,
  palette,
}: {
  battlefields: StaticBattlefield[];
  ownerByBattlefield: Map<string, number>;
  hoveredId?: string | null;
  markerScale: number;
  palette: Palette;
}) {
  return (
    <g className="pointer-events-none">
      {battlefields.map((battlefield) => {
        if (CAPITAL_IDS.has(battlefield.id)) return null;
        const owner = ownerByBattlefield.get(battlefield.id) ?? 0;
        const hovered = hoveredId === battlefield.id;
        return (
          <circle
            key={`city-${battlefield.id}`}
            cx={battlefield.x}
            cy={battlefield.y}
            r={(hovered ? 3.4 : 2.2) * markerScale}
            fill={factionColor(palette, owner)}
            stroke={hovered ? "#ffffff" : "rgba(0,0,0,0.38)"}
            strokeWidth={(hovered ? 1.4 : 0.6) * markerScale}
          />
        );
      })}
    </g>
  );
}

export function WarMapSkirmishLayer({
  rows,
  markerScale,
  onSelect,
  unfunIds,
  battleGlowFilterId,
  liveGlowFilterId,
}: {
  rows: SkirmishRow[];
  markerScale: number;
  onSelect?: (skirmish: SkirmishRow) => void;
  unfunIds?: Set<string>;
  battleGlowFilterId: string;
  liveGlowFilterId?: string;
}) {
  const interactive = Boolean(onSelect);
  return (
    <g>
      {rows.map((skirmish) => {
        const running = skirmish.players > 0;
        const actionColor = skirmish.ending ? BATTLE_MARKER_COLOR : LIVE_ACTION_COLOR;
        const title = `Skirmish: ${skirmish.from.name} - ${skirmish.to.name}${
          running ? ` // ${skirmish.ending ? "ENDING" : "LIVE"} ${skirmish.players}` : ""
        }${unfunIds?.has(skirmish.id) ? " // UNFUN" : ""}`;
        return (
          <g
            key={`skirmish-${skirmish.id}`}
            transform={`translate(${skirmish.x} ${skirmish.y})`}
            className={interactive ? "cursor-pointer" : undefined}
            onClick={
              interactive
                ? (event) => {
                    event.stopPropagation();
                    onSelect?.(skirmish);
                  }
                : undefined
            }
            onPointerDown={interactive ? (event) => event.stopPropagation() : undefined}
          >
            {interactive ? (
              <>
                <title>{title}</title>
                <circle r={14 * markerScale} fill="transparent" pointerEvents="all" />
              </>
            ) : null}
            {running ? (
              <circle
                r={17 * markerScale}
                fill={actionColor}
                filter={liveGlowFilterId ? `url(#${liveGlowFilterId})` : undefined}
                className="warmap-live-glow pointer-events-none"
              />
            ) : null}
            {unfunIds?.has(skirmish.id) ? (
              <circle
                r={9.2 * markerScale}
                fill="none"
                stroke={UNFUN_COLOR}
                strokeWidth={2 * markerScale}
                strokeDasharray={`${2.2 * markerScale} ${1.4 * markerScale}`}
                className="pointer-events-none"
              />
            ) : null}
            {running ? (
              <circle
                r={11.5 * markerScale}
                fill="none"
                stroke={actionColor}
                strokeWidth={2.4 * markerScale}
                className="warmap-live-ring pointer-events-none"
              />
            ) : null}
            <circle
              r={6.25 * markerScale}
              fill={SKIRMISH_COLOR}
              filter={`url(#${battleGlowFilterId})`}
              className="warmap-battle-glow pointer-events-none"
            />
            <path
              d={`M ${-2.9 * markerScale} ${-2.9 * markerScale} L ${2.9 * markerScale} ${2.9 * markerScale} M ${2.9 * markerScale} ${-2.9 * markerScale} L ${-2.9 * markerScale} ${2.9 * markerScale}`}
              stroke="#0b0b0b"
              strokeWidth={2.4 * markerScale}
              strokeLinecap="round"
              className="pointer-events-none"
            />
            <path
              d={`M ${-2.9 * markerScale} ${-2.9 * markerScale} L ${2.9 * markerScale} ${2.9 * markerScale} M ${2.9 * markerScale} ${-2.9 * markerScale} L ${-2.9 * markerScale} ${2.9 * markerScale}`}
              stroke={SKIRMISH_COLOR}
              strokeWidth={1.25 * markerScale}
              strokeLinecap="round"
              className="pointer-events-none"
            />
            {running ? (
              <text
                x={0}
                y={-18 * markerScale}
                textAnchor="middle"
                className="pointer-events-none select-none"
                fill={actionColor}
                stroke="#000000"
                strokeWidth={3.5 * markerScale}
                paintOrder="stroke"
                style={{
                  fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
                  fontSize: 13 * markerScale,
                  fontWeight: 900,
                  letterSpacing: "0.04em",
                }}
              >
                {`${skirmish.ending ? "ENDING" : "LIVE"} ${skirmish.players}`}
              </text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

export function WarMapCapitalsLayer({
  ownerByBattlefield,
  activeBattles,
  actionGames,
  hoveredId,
  markerScale,
  palette,
  liveGlowFilterId,
  unfunBattlefieldIds,
}: {
  ownerByBattlefield: Map<string, number>;
  activeBattles: Set<string>;
  actionGames: Map<string, WarMapActionGame>;
  hoveredId?: string | null;
  markerScale: number;
  palette: Palette;
  liveGlowFilterId: string;
  unfunBattlefieldIds?: Set<string>;
}) {
  return (
    <>
      {MAP_DATA.capitals.map((capital) => {
        const battlefield = BATTLEFIELDS_BY_ID.get(capital.battlefieldId);
        if (!battlefield) return null;
        const owner = ownerByBattlefield.get(capital.battlefieldId) ?? 0;
        const inBattle = activeBattles.has(capital.battlefieldId);
        const actionGame = actionGames.get(capital.battlefieldId);
        const hovered = hoveredId === capital.battlefieldId;
        const baseRadius = 11 * markerScale * (hovered ? 1.3 : inBattle ? 1.12 : 1);
        return (
          <g key={`capital-${capital.battlefieldId}`} className="pointer-events-none">
            {actionGame ? (
              <circle
                cx={battlefield.x}
                cy={battlefield.y}
                r={baseRadius + 5 * markerScale}
                fill={LIVE_ACTION_COLOR}
                filter={`url(#${liveGlowFilterId})`}
                className="warmap-live-glow"
              />
            ) : null}
            <circle
              cx={battlefield.x}
              cy={battlefield.y}
              r={baseRadius}
              fill={factionColor(palette, owner)}
              stroke={
                hovered
                  ? "#ffffff"
                  : actionGame
                    ? LIVE_ACTION_COLOR
                    : inBattle
                      ? BATTLE_MARKER_COLOR
                      : "#0b0b0b"
              }
              strokeWidth={(hovered ? 3.5 : inBattle || actionGame ? 3 : 2.2) * markerScale}
            />
            {inBattle ? (
              <circle
                cx={battlefield.x}
                cy={battlefield.y}
                r={baseRadius + 5.5 * markerScale}
                fill="none"
                stroke="#ffd400"
                strokeWidth={2.6 * markerScale}
                className="pointer-events-none"
              />
            ) : null}
            {actionGame ? (
              <circle
                cx={battlefield.x}
                cy={battlefield.y}
                r={baseRadius + 4.5 * markerScale}
                fill="none"
                stroke={LIVE_ACTION_COLOR}
                strokeWidth={2.2 * markerScale}
                className="warmap-live-ring"
              />
            ) : null}
            {inBattle && unfunBattlefieldIds?.has(capital.battlefieldId) ? (
              <circle
                cx={battlefield.x}
                cy={battlefield.y}
                r={baseRadius + 7.5 * markerScale}
                fill="none"
                stroke={UNFUN_COLOR}
                strokeWidth={2.3 * markerScale}
                strokeDasharray={`${2.4 * markerScale} ${1.5 * markerScale}`}
              />
            ) : null}
            {hovered ? (
              <circle
                cx={battlefield.x}
                cy={battlefield.y}
                r={baseRadius + 5 * markerScale}
                fill="none"
                stroke="#ffffff"
                strokeWidth={1.8 * markerScale}
                opacity={0.9}
              />
            ) : null}
          </g>
        );
      })}
    </>
  );
}

export function WarMapActiveBattleMarkersLayer({
  battlefields,
  hoveredId,
  markerScale,
  battleGlowFilterId,
  unfunBattlefieldIds,
}: {
  battlefields: StaticBattlefield[];
  hoveredId?: string | null;
  markerScale: number;
  battleGlowFilterId: string;
  unfunBattlefieldIds?: Set<string>;
}) {
  return (
    <>
      {battlefields.map((battlefield) => {
        const hovered = hoveredId === battlefield.id;
        return (
          <g
            key={`battle-${battlefield.id}`}
            transform={`translate(${battlefield.x} ${battlefield.y})`}
            className="pointer-events-none"
          >
            <circle
              r={13.5 * markerScale}
              fill={BATTLE_MARKER_COLOR}
              filter={`url(#${battleGlowFilterId})`}
              className="warmap-battle-glow"
            />
            <path
              d={`M 0 ${-8 * markerScale} L ${8 * markerScale} 0 L 0 ${8 * markerScale} L ${-8 * markerScale} 0 Z`}
              fill={hovered ? "#ffffff" : BATTLE_MARKER_COLOR}
              stroke={hovered ? BATTLE_MARKER_COLOR : "#ffffff"}
              strokeWidth={2 * markerScale}
            />
            <circle r={2.4 * markerScale} fill={hovered ? BATTLE_MARKER_COLOR : "#ffffff"} />
            {unfunBattlefieldIds?.has(battlefield.id) ? (
              <circle
                r={15 * markerScale}
                fill="none"
                stroke={UNFUN_COLOR}
                strokeWidth={2.2 * markerScale}
                strokeDasharray={`${2.4 * markerScale} ${1.5 * markerScale}`}
              />
            ) : null}
            {hovered ? (
              <circle
                r={13 * markerScale}
                fill="none"
                stroke="#ffffff"
                strokeWidth={1.4 * markerScale}
                opacity={0.85}
              />
            ) : null}
          </g>
        );
      })}
    </>
  );
}

export function WarMapCapitalLabelsLayer({
  hoveredId,
  markerScale,
  activeBattles,
}: {
  hoveredId?: string | null;
  markerScale: number;
  activeBattles?: Set<string>;
}) {
  return (
    <g className="pointer-events-none">
      {MAP_DATA.capitals.map((capital) => {
        const battlefield = BATTLEFIELDS_BY_ID.get(capital.battlefieldId);
        if (!battlefield) return null;
        const hovered = hoveredId === capital.battlefieldId;
        const capitalInBattle = activeBattles?.has(capital.battlefieldId) ?? false;
        return (
          <g key={`capital-label-${capital.battlefieldId}`}>
            <text
              x={battlefield.x}
              y={battlefield.y - (hovered ? 20 : 17) * markerScale}
              textAnchor="middle"
              className="select-none"
              fill={capitalInBattle ? "#ffd400" : "#ffffff"}
              stroke="#000000"
              strokeWidth={3.5 * markerScale}
              paintOrder="stroke"
              style={{
                fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
                fontSize: 19 * markerScale,
                fontWeight: 800,
                letterSpacing: "-0.03em",
              }}
            >
              {capital.name}
            </text>
            {capitalInBattle ? (
              <text
                x={battlefield.x}
                y={battlefield.y + 27 * markerScale}
                textAnchor="middle"
                className="select-none"
                fill="#ffd400"
                stroke="#000000"
                strokeWidth={3 * markerScale}
                paintOrder="stroke"
                style={{
                  fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
                  fontSize: 11 * markerScale,
                  fontWeight: 900,
                  letterSpacing: "0.08em",
                }}
              >
                CAPITAL BATTLE
              </text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}
