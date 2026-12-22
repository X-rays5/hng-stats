import assert from "node:assert/strict";
import { collectSnapshot } from "../collect";
import { discoverSettings } from "../settings";
import type { Env } from "../types";
import { createNodeConnector } from "./node-tcp";

async function main(): Promise<void> {
  const username = process.env.HNG_USER;
  const password = process.env.HNG_PASS;
  if (!username || !password) {
    console.log("Skipping live integration test: HNG_USER/HNG_PASS not set");
    return;
  }

  const env = { SETTINGS_URL: process.env.SETTINGS_URL || "http://game.hng-group.com/settings.js" } as Env;
  const discovery = await discoverSettings(env, null);
  assert.equal(discovery.ok, true, `settings discovery failed: ${discovery.error}`);
  assert.ok(discovery.gameServers.length > 0, "expected at least one game server");
  assert.ok(discovery.ircServers.length > 0, "expected at least one IRC server");
  console.log(
    "discovered:",
    discovery.gameServers.map((s) => `${s.host}:${s.port}`).join(", "),
    "| irc:",
    discovery.ircServers.map((s) => `${s.host}:${s.port}`).join(", "),
  );

  const snapshot = await collectSnapshot({
    username,
    password,
    discovery,
    connector: createNodeConnector(),
  });

  console.log(
    JSON.stringify(
      {
        capturedAt: snapshot.capturedAt,
        ok: snapshot.ok,
        error: snapshot.error,
        totalOnline: snapshot.totalOnline,
        playersInWar: snapshot.playersInWar,
        irc: snapshot.irc,
        wars: snapshot.wars.map((w) => ({
          id: w.id,
          name: w.name,
          playerCount: w.playerCount,
          factions: w.factions.map((f) => ({
            tag: f.factionTag,
            templateId: f.factionTemplateId,
            ircOnline: f.ircOnline,
            playerCount: f.playerCount,
          })),
        })),
        servers: snapshot.servers,
      },
      null,
      2,
    ),
  );

  assert.equal(snapshot.ok, true, `collection failed: ${snapshot.error ?? snapshot.irc.error}`);
  assert.ok((snapshot.totalOnline ?? 0) > 0, "expected positive total online");
  assert.ok((snapshot.irc.totalUsers ?? 0) > 0, "expected positive IRC users");
  assert.ok(snapshot.wars.length >= 1, "expected at least one war");
  assert.ok(snapshot.wars[0].factions.length >= 3, "expected three factions");
  for (const faction of snapshot.wars[0].factions) {
    assert.notEqual(faction.ircOnline, null, `missing IRC count for ${faction.factionTag}`);
    assert.ok((faction.ircOnline ?? -1) >= 0, `negative IRC count for ${faction.factionTag}`);
  }
  const gameUp = snapshot.servers.filter((s) => s.type === "game" && s.status === "up");
  const chatUp = snapshot.servers.filter((s) => s.type === "chat" && s.status === "up");
  assert.ok(gameUp.length >= 1, "expected at least one game server up");
  assert.ok(chatUp.length >= 1, "expected at least one chat server up");
  assert.ok(snapshot.servers.filter((s) => s.type === "file").length >= 6, "expected file download servers");
  assert.ok(snapshot.servers.filter((s) => s.type === "web").length >= 2, "expected web/tiles servers");
  assert.ok(snapshot.servers.filter((s) => s.type === "action").length > 0, "expected action servers");
  console.log("integration test passed");
}

await main();
