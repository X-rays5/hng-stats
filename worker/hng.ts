import { buildRequest, chunkCmdId, chunkPayload, chunkTitle, readChunkFromReader } from "./chunk";
import { base64Decode, base64Encode, concatBytes, hmacSha1, latin1Encode, sha1, xorRepeated } from "./crypto";
import {
  asBigInt,
  asBytes,
  asIdString,
  asNumber,
  asString,
  fieldBytes,
  fieldVarint,
  firstFieldMap,
  parseProto,
  type ProtoField,
} from "./proto";
import { BufferedReader } from "./reader";
import type { Connector, TcpConnection } from "./transport";
import type { FactionStats, GameServerInfo, ServerAddress, WarStats } from "./types";
import { withTimeout } from "./util";

export class HngClient {
  private reader: BufferedReader;
  private cmdId = 0;

  private constructor(private conn: TcpConnection) {
    this.reader = new BufferedReader(conn);
  }

  static async connect(addr: ServerAddress, connector: Connector, connectTimeoutMs = 6000): Promise<HngClient> {
    const conn = await withTimeout(
      connector(addr.host, addr.port),
      connectTimeoutMs,
      `TCP connect ${addr.host}:${addr.port}`,
    );
    return new HngClient(conn);
  }

  close(): void {
    try {
      this.conn.close();
    } catch {
      // ignore
    }
  }

  async request(
    command: string,
    proto: Uint8Array,
    timeoutMs = 7000,
  ): Promise<{ title: string; payload: Uint8Array }> {
    const cmdId = ++this.cmdId;
    await withTimeout(this.conn.write(buildRequest(command, cmdId, proto)), timeoutMs, `write ${command}`);
    while (true) {
      const chunk = await withTimeout(readChunkFromReader(this.reader), timeoutMs, `read ${command}`);
      const title = chunkTitle(chunk);
      if (title === "keepaliverequest") {
        await withTimeout(
          this.conn.write(buildRequest("keepalive", 0, fieldVarint(1, 8374))),
          timeoutMs,
          "write keepalive",
        );
        continue;
      }
      if (title === "LoginQueueUpdate") continue;
      if (chunkCmdId(chunk) !== cmdId) continue;
      return { title, payload: chunkPayload(chunk) };
    }
  }

  async queryServerInfo(timeoutMs = 5000): Promise<GameServerInfo> {
    const res = await this.request("QueryServerInfo", fieldVarint(1, 0), timeoutMs);
    if (res.title !== "QueryServerInfoResponse") {
      throw new Error(`Unexpected QueryServerInfo response: ${res.title}`);
    }
    return parseServerInfo(res.payload);
  }

  async queryWarCatalogue(timeoutMs = 8000): Promise<WarStats[]> {
    const res = await this.request("query_war_catalogue_request", new Uint8Array(0), timeoutMs);
    if (res.title !== "query_war_catalogue_response") {
      throw new Error(`Unexpected war catalogue response: ${res.title}`);
    }
    return parseWarCatalogueResponse(res.payload).wars;
  }

  async queryHostingCenters(timeoutMs = 7000): Promise<HostingCenterInfo[]> {
    const cmdId = ++this.cmdId;
    await withTimeout(
      this.conn.write(buildRequest("SubscribeHostingCenterInfoView", cmdId, fieldVarint(1, 0))),
      timeoutMs,
      "write SubscribeHostingCenterInfoView",
    );
    const centers = new Map<string, HostingCenterInfo>();
    while (true) {
      const chunk = await withTimeout(readChunkFromReader(this.reader), timeoutMs, "read hosting centers");
      const title = chunkTitle(chunk);
      if (title === "keepaliverequest") {
        await withTimeout(
          this.conn.write(buildRequest("keepalive", 0, fieldVarint(1, 8374))),
          timeoutMs,
          "write keepalive",
        );
        continue;
      }
      if (title === "KeyValueChangeSet") {
        const entries: Uint8Array[] = [];
        collectTableEntries(chunk, "HostingCenterInfo", entries);
        for (const bytes of entries) {
          const info = parseHostingCenterInfo(bytes);
          if (info.id !== "0" || info.pingServiceConnect) centers.set(info.id, info);
        }
        continue;
      }
      if (title === "subscriberesponse") {
        if (chunkCmdId(chunk) === cmdId) break;
        continue;
      }
      if (title === "HandlerErrorResponse") {
        throw new Error("Hosting center subscription failed");
      }
      if (chunkCmdId(chunk) === cmdId) break;
    }
    return [...centers.values()];
  }

  async queryMonitorLoad(timeoutMs = 8000): Promise<MonitorLoad> {
    const res = await this.request("MonitorLoadRequest", fieldVarint(1, 0), timeoutMs);
    if (res.title !== "MonitorLoadResponse") {
      throw new Error(`Unexpected monitor load response: ${res.title}`);
    }
    return parseMonitorLoadResponse(res.payload);
  }
}

export function parseServerInfo(payload: Uint8Array): GameServerInfo {
  const fm = firstFieldMap(payload);
  return {
    servertime: asString(fm.get(1)),
    playersInWar: asNumber(fm.get(2)),
    onlineplayers: asNumber(fm.get(3)),
    version: asString(fm.get(4)),
    metricsUrl: asString(fm.get(5)),
    redShiftUrl: asString(fm.get(6)),
    engageUrl: asString(fm.get(7)),
  };
}

function mapLast(fields: ProtoField[]): Map<number, ProtoField["value"]> {
  const map = new Map<number, ProtoField["value"]>();
  for (const f of fields) map.set(f.field, f.value);
  return map;
}

export function parseFaction(bytes: Uint8Array): FactionStats {
  const fields = parseProto(bytes);
  const m = mapLast(fields);
  return {
    factionId: asIdString(m.get(1)),
    factionTemplateId: asNumber(m.get(2)),
    factionTag: asString(m.get(3)),
    victoryPoints: asNumber(m.get(4)),
    playerCount: asNumber(m.get(5)),
    minPlayerCount: asNumber(m.get(6)),
    maxPlayerCount: asNumber(m.get(7)),
    playerOnlineCountFromGame: asNumber(m.get(8)),
    ircOnline: null,
    bonus: asNumber(m.get(9)),
    commandPointsInfantry: asNumber(m.get(10)),
    commandPointsArmor: asNumber(m.get(11)),
    commandPointsAir: asNumber(m.get(12)),
    battlefieldsControlled: asNumber(m.get(13)),
    battlesWon: asNumber(m.get(14)),
    battlesLost: asNumber(m.get(15)),
    infantryLost: asNumber(m.get(16)),
    vehiclesLost: asNumber(m.get(17)),
    tanksLost: asNumber(m.get(18)),
    planesLost: asNumber(m.get(19)),
    ownedMajorCities: fields
      .filter((f) => f.field === 20 && f.wireType === 0)
      .map((f) => asIdString(f.value)),
  };
}

export function parseWar(bytes: Uint8Array): WarStats {
  const fields = parseProto(bytes);
  const m = mapLast(fields);
  return {
    id: asIdString(m.get(1)),
    name: asString(m.get(2)),
    wartime: asString(m.get(3)),
    pointsNeededForVictory: asNumber(m.get(4)),
    winningFactionId: asIdString(m.get(5)),
    battlefieldCount: asNumber(m.get(6)),
    assaultTeamCount: asNumber(m.get(7)),
    playerCount: asNumber(m.get(8)),
    generalCount: asNumber(m.get(9)),
    infantryCount: asNumber(m.get(10)),
    tankCount: asNumber(m.get(11)),
    planeCount: asNumber(m.get(12)),
    vehicleCount: asNumber(m.get(13)),
    sequelWarId: asIdString(m.get(14)),
    factions: fields
      .filter((f) => f.field === 15 && f.wireType === 2)
      .map((f) => parseFaction(asBytes(f.value))),
  };
}

export function parseWarCatalogueResponse(payload: Uint8Array): { wars: WarStats[]; bonusId: string } {
  const fields = parseProto(payload);
  const wars = fields
    .filter((f) => f.field === 1 && f.wireType === 2)
    .map((f) => parseWar(asBytes(f.value)));
  const bonus = fields.find((f) => f.field === 2 && f.wireType === 0);
  return { wars, bonusId: bonus ? asIdString(bonus.value) : "0" };
}

export interface HostingCenterInfo {
  id: string;
  pingServiceConnect: string;
  name: string;
}

export interface MonitorActionServer {
  serverId: string;
  players: number;
}

export interface MonitorHostingCenter {
  name: string;
  free: number;
  busy: number;
  reserved: number;
  runningServers: MonitorActionServer[];
  players: number;
}

export interface MonitorLoad {
  hostingCenters: MonitorHostingCenter[];
  playersInQueue: number;
  concurrentSessions: number;
  concurrentActionSessions: number;
}

function decodeChunkText(data: Uint8Array): string {
  return new TextDecoder().decode(data);
}

function collectTableEntries(node: { data: Uint8Array; children: Array<any> }, tableName: string, out: Uint8Array[]): void {
  if (decodeChunkText(node.data) === tableName && node.children.length > 0) {
    for (const child of node.children) out.push(child.data as Uint8Array);
    return;
  }
  for (const child of node.children) collectTableEntries(child, tableName, out);
}

export function parseHostingCenterInfo(bytes: Uint8Array): HostingCenterInfo {
  const fm = firstFieldMap(bytes);
  return {
    id: asIdString(fm.get(1)),
    pingServiceConnect: asString(fm.get(2)),
    name: asString(fm.get(3)),
  };
}

export function parseMonitorHostingCenter(bytes: Uint8Array): MonitorHostingCenter {
  const fields = parseProto(bytes);
  const fm = mapLast(fields);
  const runningServers: MonitorActionServer[] = [];
  for (const f of fields) {
    if (f.field !== 5 || f.wireType !== 2) continue;
    const serverBytes = asBytes(f.value);
    const sfFields = parseProto(serverBytes);
    const sfm = mapLast(sfFields);
    let players = 0;
    for (const ff of sfFields) {
      if (ff.field !== 2 || ff.wireType !== 2) continue;
      const factionMap = firstFieldMap(asBytes(ff.value));
      players += asNumber(factionMap.get(2));
    }
    runningServers.push({ serverId: asString(sfm.get(1)), players });
  }
  const players = runningServers.reduce((sum, s) => sum + s.players, 0);
  return {
    name: asString(fm.get(1)),
    free: asNumber(fm.get(2)),
    busy: asNumber(fm.get(3)),
    reserved: asNumber(fm.get(4)),
    runningServers,
    players,
  };
}

export function parseMonitorLoadResponse(payload: Uint8Array): MonitorLoad {
  const fields = parseProto(payload);
  const hostingCenters = fields
    .filter((f) => f.field === 2 && f.wireType === 2)
    .map((f) => parseMonitorHostingCenter(asBytes(f.value)));
  const playersInQueueField = fields.find((f) => f.field === 3 && f.wireType === 0);
  const concurrentField = fields.find((f) => f.field === 4 && f.wireType === 2);
  const concurrentMap = concurrentField ? firstFieldMap(asBytes(concurrentField.value)) : new Map();
  return {
    hostingCenters,
    playersInQueue: playersInQueueField ? asNumber(playersInQueueField.value) : 0,
    concurrentSessions: asNumber(concurrentMap.get(1)),
    concurrentActionSessions: asNumber(concurrentMap.get(2)),
  };
}

export interface HngSession {
  client: HngClient;
  playerId: bigint;
  gamertag: string;
  warId: bigint;
  factionId: bigint;
  sessionId: bigint;
  sessionKey: Uint8Array;
}

function parseAddressString(value: string): ServerAddress {
  const idx = value.lastIndexOf(":");
  if (idx <= 0) throw new Error(`Invalid server address: ${value}`);
  return { host: value.slice(0, idx), port: Number(value.slice(idx + 1)) };
}

export async function loginHng(
  initialClient: HngClient,
  username: string,
  password: string,
  connector: Connector,
): Promise<HngSession> {
  let client = initialClient;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 5; attempt++) {
    const beginPayload = concatBytes(
      fieldBytes(1, username),
      fieldBytes(2, "Flash;HnG;WIN 32,0,0,170;Mozilla/5.0"),
      fieldVarint(3, 1),
      fieldVarint(4, 1),
    );
    const begin = await client.request("login2_begin", beginPayload);
    if (begin.title !== "login2_challenge") {
      throw new Error(`Unexpected login2_begin response: ${begin.title}`);
    }
    const fm = firstFieldMap(begin.payload);
    const code = asNumber(fm.get(7));

    if (code === 93) {
      const redirect = asString(fm.get(6));
      const addr = parseAddressString(redirect);
      client.close();
      client = await HngClient.connect(addr, connector);
      continue;
    }
    if (code !== 96) {
      lastError = new Error(`login2_begin failed with code ${code}`);
      throw lastError;
    }

    const salt = base64Decode(asString(fm.get(1)));
    const tempSidStr = asString(fm.get(2));
    const tempSidBytes = base64Decode(tempSidStr);
    const encrypted = base64Decode(asString(fm.get(3)));

    const pwHash = await sha1(concatBytes(latin1Encode(password), salt));
    const mixed = await sha1(concatBytes(pwHash, tempSidBytes));
    const sessionKey = xorRepeated(encrypted, mixed);
    const digest = base64Encode(await hmacSha1(sessionKey, tempSidBytes));

    const responsePayload = concatBytes(fieldBytes(1, tempSidStr), fieldBytes(2, digest));
    const response = await client.request("login2_response", responsePayload);
    if (response.title !== "login2_result") {
      throw new Error(`Unexpected login2_response reply: ${response.title}`);
    }
    const rfm = firstFieldMap(response.payload);
    const resultCode = asNumber(rfm.get(3));
    if (resultCode !== 97) {
      throw new Error(`login2_result failed with code ${resultCode}`);
    }

    const cpFields = firstFieldMap(asBytes(rfm.get(6)));
    const playerId = asBigInt(cpFields.get(1));
    const gamertag = asString(cpFields.get(2));
    const warId = asBigInt(cpFields.get(10));
    const factionId = asBigInt(cpFields.get(11));

    const postPayload = concatBytes(fieldBytes(1, tempSidStr), fieldVarint(2, 1));
    const post = await client.request("login2_postlogin", postPayload);
    if (post.title !== "login2_postlogin_result") {
      throw new Error(`Unexpected login2_postlogin reply: ${post.title}`);
    }
    const pfm = firstFieldMap(post.payload);
    const postResult = asNumber(pfm.get(4));
    if (postResult !== 97) {
      throw new Error(`login2_postlogin failed with code ${postResult}`);
    }
    const sessionId = asBigInt(pfm.get(1));

    return {
      client,
      playerId,
      gamertag,
      warId,
      factionId,
      sessionId,
      sessionKey,
    };
  }

  throw lastError ?? new Error("Too many login redirects");
}
