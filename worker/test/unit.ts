import assert from "node:assert/strict";
import { buildRequest, chunkCmdId, chunkPayload, chunkTitle, parseSingleChunk } from "../chunk";
import { base64Encode, hmacSha1, latin1Encode, sha1 } from "../crypto";
import {
  parseHostingCenterInfo,
  parseMonitorHostingCenter,
  parseMonitorLoadResponse,
  parseWar,
  parseWarCatalogueResponse,
} from "../hng";
import { parseIrcLine } from "../irc";
import { concatBytes, encodeVarint, fieldBytes, fieldVarint, parseProto, parseVarintAt, utf8Encode } from "../proto";
import { parseServerList } from "../settings";
import { kvGetJson, kvPutJson } from "../cache";

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array {
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function run(): Promise<void> {
  // Varint round trip, including 64-bit values.
  for (const v of [0n, 1n, 127n, 128n, 403n, 2n ** 53n, 4730247211038975998n, 7357603874590397807n]) {
    const enc = encodeVarint(v);
    const [decoded, next] = parseVarintAt(enc, 0);
    assert.equal(decoded, v, `varint roundtrip ${v}`);
    assert.equal(next, enc.length);
  }

  // Chunk request round trip.
  const proto = fieldVarint(1, 0);
  const req = buildRequest("QueryServerInfo", 1, proto);
  const chunk = parseSingleChunk(req);
  assert.equal(chunkCmdId(chunk), 1);
  assert.equal(chunkTitle(chunk), "QueryServerInfo");
  assert.deepEqual([...chunkPayload(chunk)], [...proto]);

  // QueryServerInfoResponse fixture.
  const qsiHex = "0a0d313739373937373238393936371000188e0322095151203137333239342a003200";
  const qsi = parseProto(fromHex(qsiHex));
  const qsiMap = new Map(qsi.map((f) => [f.field, f.value]));
  assert.equal(new TextDecoder().decode(qsiMap.get(1) as Uint8Array), "1797977289967");
  assert.equal(qsiMap.get(2), 0n);
  assert.equal(qsiMap.get(3), 398n);
  assert.equal(new TextDecoder().decode(qsiMap.get(4) as Uint8Array), "QQ 173294");

  // SHA-1 and HMAC-SHA-1 reference vectors.
  assert.equal(hex(await sha1(utf8Encode("abc"))), "a9993e364706816aba3e25717850c26c9cd0d89d");
  assert.equal(
    hex(await hmacSha1(utf8Encode("key"), utf8Encode("The quick brown fox jumps over the lazy dog"))),
    "de7c9b85b8b78aa6bc8a7a36f70a90701c9db4d9",
  );
  assert.equal(base64Encode(utf8Encode("hello")), "aGVsbG8=");
  assert.equal(hex(latin1Encode("ABC")), "414243");

  // War catalogue parse: synthetic war + faction.
  const factionBytes = concatBytes(
    fieldVarint(1, 123n),
    fieldVarint(2, 2n),
    fieldBytes(3, "Germany"),
    fieldVarint(4, 10),
    fieldVarint(5, 245),
    fieldVarint(6, 0),
    fieldVarint(7, 4000),
    fieldVarint(8, 0),
    fieldVarint(13, 7),
    fieldVarint(14, 15),
    fieldVarint(15, 4),
    fieldVarint(20, 99n),
  );
  const warBytes = concatBytes(
    fieldVarint(1, 4730247211038975998n),
    fieldBytes(2, "1940 the start_158"),
    fieldBytes(3, "0"),
    fieldVarint(8, 532),
    fieldBytes(15, factionBytes),
  );
  const war = parseWar(warBytes);
  assert.equal(war.id, "4730247211038975998");
  assert.equal(war.name, "1940 the start_158");
  assert.equal(war.playerCount, 532);
  assert.equal(war.factions.length, 1);
  assert.equal(war.factions[0].factionTemplateId, 2);
  assert.equal(war.factions[0].factionTag, "Germany");
  assert.equal(war.factions[0].playerCount, 245);
  assert.deepEqual(war.factions[0].ownedMajorCities, ["99"]);
  const resp = parseWarCatalogueResponse(concatBytes(fieldBytes(1, warBytes), fieldVarint(2, 7n)));
  assert.equal(resp.wars.length, 1);
  assert.equal(resp.bonusId, "7");

  // Hosting centers and monitor load parser.
  const hostingCenterBytes = concatBytes(
    fieldVarint(1, 20095n),
    fieldBytes(2, "54.37.129.163:25000"),
    fieldBytes(3, "ASPOL3600X02"),
  );
  assert.deepEqual(parseHostingCenterInfo(hostingCenterBytes), {
    id: "20095",
    pingServiceConnect: "54.37.129.163:25000",
    name: "ASPOL3600X02",
  });
  const actionServerBytes = concatBytes(
    fieldBytes(1, "9217739988800918554"),
    fieldBytes(2, concatBytes(fieldVarint(1, 2), fieldVarint(2, 3))),
    fieldBytes(2, concatBytes(fieldVarint(1, 3), fieldVarint(2, 4))),
  );
  const monitorHostingCenterBytes = concatBytes(
    fieldBytes(1, "ASPOL3600X02"),
    fieldVarint(2, 7),
    fieldVarint(3, 1),
    fieldVarint(4, 0),
    fieldBytes(5, actionServerBytes),
  );
  const mhc = parseMonitorHostingCenter(monitorHostingCenterBytes);
  assert.equal(mhc.name, "ASPOL3600X02");
  assert.equal(mhc.free, 7);
  assert.equal(mhc.busy, 1);
  assert.equal(mhc.runningServers.length, 1);
  assert.equal(mhc.players, 7);
  const monitor = parseMonitorLoadResponse(
    concatBytes(
      fieldBytes(2, monitorHostingCenterBytes),
      fieldVarint(3, 2),
      fieldBytes(4, concatBytes(fieldVarint(1, 10), fieldVarint(2, 5))),
    ),
  );
  assert.equal(monitor.hostingCenters.length, 1);
  assert.equal(monitor.playersInQueue, 2);
  assert.equal(monitor.concurrentSessions, 10);
  assert.equal(monitor.concurrentActionSessions, 5);

  // Settings server list parser.
  assert.deepEqual(parseServerList("51.68.235.145:15120, 145.239.64.222:15130"), [
    { host: "51.68.235.145", port: 15120 },
    { host: "145.239.64.222", port: 15130 },
  ]);
  assert.deepEqual(parseServerList(""), []);

  // IRC line parser.
  const irc = parseIrcLine(":irc.hng-group.com 353 waaapbaap = #germany123 :Alice Bob");
  assert.equal(irc.prefix, "irc.hng-group.com");
  assert.equal(irc.command, "353");
  assert.deepEqual(irc.params, ["waaapbaap", "=", "#germany123", "Alice Bob"]);
  const ping = parseIrcLine("PING :abc");
  assert.equal(ping.command, "PING");
  assert.equal(ping.params[0], "abc");

  // KV cache helpers: round trip and failure tolerance.
  const store = new Map<string, string>();
  const fakeKv = {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
  };
  await kvPutJson(fakeKv as unknown as KVNamespace, "test:key", { a: 1 });
  assert.deepEqual(await kvGetJson(fakeKv as unknown as KVNamespace, "test:key"), { a: 1 });
  const brokenKv = {
    async get() {
      throw new Error("boom");
    },
    async put() {
      throw new Error("boom");
    },
  };
  assert.equal(await kvGetJson(brokenKv as unknown as KVNamespace, "test:key"), null);
  await kvPutJson(brokenKv as unknown as KVNamespace, "test:key", { a: 1 });
  assert.equal(await kvGetJson(undefined, "test:key"), null);

  console.log("unit tests passed");
}

await run();
