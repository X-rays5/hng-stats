#!/usr/bin/env node
// Regenerate backend/assets/warMap.json and armyComposition.json from an updated
// H&G client WarDatabase. The backend embeds and serves this data at /api/wardata.
// Usage:
//   node scripts/update-warmap.mjs <WarDatabaseDir> [--out <path>] [--check]
// The directory must contain the client's `battlefield` and `capital` files.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = path.resolve(__dirname, "../backend/assets/warMap.json");
const MAP_SIZE = 2048;
const COORD_DIVISOR = 8;

const BATTLEFIELD_FIELDS = {
  1: { name: "id", type: "int64" },
  2: { name: "mapid", type: "int64" },
  3: { name: "bftitle", type: "string" },
  4: { name: "sector", type: "string" },
  5: { name: "posx", type: "float" },
  6: { name: "posy", type: "float" },
  7: { name: "gamemap", type: "int64" },
  8: { name: "rotation", type: "float" },
};

const CAPITAL_FIELDS = {
  1: { name: "id", type: "int64" },
  2: { name: "battlefieldId", type: "int64" },
  3: { name: "defaultFactionTemplateId", type: "int64" },
  4: { name: "victoryPoints", type: "int32" },
};

const ACCESSPOINT_FIELDS = {
  1: { name: "id", type: "int64" },
  3: { name: "template", type: "int64" },
  4: { name: "battlefield", type: "int64" },
};

const ACCESSPOINT_TEMPLATE_FIELDS = {
  1: { name: "id", type: "int64" },
  2: { name: "gamemap", type: "int64" },
  5: { name: "abbr", type: "string" },
};

const SUPPLYLINE_FIELDS = {
  1: { name: "id", type: "int64" },
  3: { name: "accesspoint1Id", type: "int64" },
  4: { name: "accesspoint2Id", type: "int64" },
};

const COMMAND_NODE_TEMPLATE_FIELDS = {
  1: { name: "id", type: "int64" },
  2: { name: "name", type: "string" },
  3: { name: "factionTemplateId", type: "int64" },
  13: { name: "victoryWarfundBonus", type: "int64" },
  14: { name: "participationWarfundBonus", type: "int64" },
};

const COMMAND_NODE_RESOURCE_FIELDS = {
  1: { name: "id", type: "int64" },
  2: { name: "armyResourceCategoryId", type: "int64" },
  3: { name: "commandNodeTemplateId", type: "int64" },
  4: { name: "count", type: "int64" },
};

function usage(message) {
  if (message) console.error(`error: ${message}`);
  console.error(
    "usage: node scripts/update-warmap.mjs <WarDatabaseDir> [--out <path>] [--check]\n" +
      "       HNG_WAR_DATABASE=/path/to/WarDatabase node scripts/update-warmap.mjs",
  );
  process.exit(1);
}

function parseArgs(argv) {
  let source = process.env.HNG_WAR_DATABASE || "";
  let out = DEFAULT_OUT;
  let check = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      check = true;
    } else if (arg === "--out") {
      out = path.resolve(argv[++i] || "");
      if (!argv[i]) usage("--out requires a path");
    } else if (arg === "--help" || arg === "-h") {
      usage();
    } else if (arg.startsWith("-")) {
      usage(`unknown option: ${arg}`);
    } else if (!source) {
      source = arg;
    } else {
      usage(`unexpected argument: ${arg}`);
    }
  }
  if (!source) usage("missing WarDatabase directory (pass a path or set HNG_WAR_DATABASE)");
  return { source: path.resolve(source), out, check };
}

function parseChunk(buf, offset = 0) {
  if (offset + 8 > buf.length) throw new Error("truncated chunk header");
  const total = buf.readUInt32LE(offset);
  const local = buf.readUInt32LE(offset + 4);
  if (total < 8 || offset + total > buf.length) throw new Error("invalid chunk length");
  if (local < 4 || 4 + local > total) throw new Error("invalid chunk local length");
  const dataStart = offset + 8;
  const dataEnd = dataStart + (local - 4);
  const data = buf.subarray(dataStart, dataEnd);
  const end = offset + total;
  const children = [];
  let cursor = dataEnd;
  while (cursor < end) {
    const parsed = parseChunk(buf, cursor);
    children.push(parsed.chunk);
    cursor = parsed.next;
  }
  if (cursor !== end) throw new Error("chunk children overflow");
  return { chunk: { data, children }, next: end };
}

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let cursor = offset;
  while (true) {
    if (cursor >= buf.length) throw new Error("truncated varint");
    const byte = buf[cursor];
    cursor += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, next: cursor };
    shift += 7n;
    if (shift > 63n) throw new Error("varint too long");
  }
}

function maybeUnzipChunk(chunk, depth = 0) {
  if (depth > 16 || chunk.children.length === 0) return chunk;
  const first = chunk.children[0];
  if (first.data.toString("utf8") !== "zipchunk" || first.children.length === 0) return chunk;
  const zipped = first.children[0].data;
  let cursor = 0;
  let raw = null;
  while (cursor < zipped.length) {
    const tag = readVarint(zipped, cursor);
    cursor = tag.next;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (wire === 2) {
      const len = readVarint(zipped, cursor);
      cursor = len.next;
      const end = cursor + Number(len.value);
      if (end > zipped.length) throw new Error("truncated zipchunk payload");
      if (field === 1 && raw === null) raw = zipped.subarray(cursor, end);
      cursor = end;
    } else if (wire === 0) {
      cursor = readVarint(zipped, cursor).next;
    } else {
      throw new Error("unsupported zipchunk field wire type");
    }
  }
  if (raw === null) return chunk;
  const decompressed = zlib.gunzipSync(raw);
  const parsed = parseSingleChunk(decompressed);
  return maybeUnzipChunk(parsed, depth + 1);
}

function parseSingleChunk(buf) {
  const parsed = parseChunk(buf, 0);
  if (parsed.next !== buf.length) throw new Error("trailing bytes after chunk");
  return parsed.chunk;
}

function collectTableEntries(root, tableName) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.data.toString("utf8") === tableName && node.children.length > 0) {
      for (const child of node.children) out.push(child.data);
      continue;
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push(node.children[i]);
    }
  }
  return out;
}

function decodeMessage(data, fields) {
  const result = {};
  let cursor = 0;
  while (cursor < data.length) {
    const tag = readVarint(data, cursor);
    cursor = tag.next;
    const number = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (wire === 0) {
      const decoded = readVarint(data, cursor);
      cursor = decoded.next;
      const field = fields[number];
      if (!field) continue;
      if (field.type === "int64") {
        result[field.name] = BigInt.asIntN(64, decoded.value);
      } else if (field.type === "int32") {
        result[field.name] = Number(BigInt.asIntN(32, decoded.value));
      } else if (field.type === "bool") {
        result[field.name] = decoded.value !== 0n;
      }
    } else if (wire === 2) {
      const len = readVarint(data, cursor);
      cursor = len.next;
      const end = cursor + Number(len.value);
      if (end > data.length) throw new Error("truncated length-delimited field");
      const field = fields[number];
      if (field?.type === "string") {
        result[field.name] = data.subarray(cursor, end).toString("utf8");
      }
      cursor = end;
    } else if (wire === 5) {
      if (cursor + 4 > data.length) throw new Error("truncated float field");
      const field = fields[number];
      if (field?.type === "float") {
        result[field.name] = data.readFloatLE(cursor);
      }
      cursor += 4;
    } else if (wire === 1) {
      if (cursor + 8 > data.length) throw new Error("truncated double field");
      cursor += 8;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire}`);
    }
  }
  return result;
}

function readTable(directory, fileName, tableName, fields) {
  const filePath = path.join(directory, fileName);
  if (!fs.existsSync(filePath)) throw new Error(`missing WarDatabase file: ${filePath}`);
  const root = maybeUnzipChunk(parseSingleChunk(fs.readFileSync(filePath)));
  return collectTableEntries(root, tableName).map((entry) => decodeMessage(entry, fields));
}

function roundCoord(value) {
  const clamped = Math.min(MAP_SIZE, Math.max(0, value / COORD_DIVISOR));
  return Math.round(clamped * 100) / 100;
}

function buildWarMap(sourceDir) {
  const battlefieldsRaw = readTable(sourceDir, "battlefield", "battlefield", BATTLEFIELD_FIELDS);
  const capitalsRaw = readTable(sourceDir, "capital", "capital", CAPITAL_FIELDS);
  const accesspointsRaw = readTable(sourceDir, "accesspoint", "accesspoint", ACCESSPOINT_FIELDS);
  const accesspointTemplatesRaw = readTable(
    sourceDir,
    "accesspointtemplate",
    "accesspointtemplate",
    ACCESSPOINT_TEMPLATE_FIELDS,
  );
  const supplylinesRaw = readTable(sourceDir, "supplyline", "supplyline", SUPPLYLINE_FIELDS);

  // Preserve the original layout order used by the existing frontend data file.
  const orderedBattlefields = [...battlefieldsRaw].reverse();
  const orderedCapitals = [...capitalsRaw].reverse();

  const capitalIds = new Set(orderedCapitals.map((capital) => capital.battlefieldId.toString()));
  const battlefields = orderedBattlefields.map((battlefield) => ({
    id: battlefield.id.toString(),
    name: battlefield.bftitle ?? "",
    x: roundCoord(battlefield.posx ?? 0),
    y: roundCoord(battlefield.posy ?? 0),
    gamemap: (battlefield.gamemap ?? 0n).toString(),
    capital: capitalIds.has(battlefield.id.toString()),
  }));
  const battlefieldNames = new Map(battlefields.map((battlefield) => [battlefield.id, battlefield.name]));

  const capitals = orderedCapitals.map((capital) => {
    const battlefieldId = capital.battlefieldId.toString();
    return {
      battlefieldId,
      name: battlefieldNames.get(battlefieldId) ?? "",
      defaultFactionTemplateId: Number(capital.defaultFactionTemplateId ?? 0n),
      victoryPoints: Number(capital.victoryPoints ?? 0),
    };
  });

  const accesspointTemplateAbbr = new Map(
    accesspointTemplatesRaw.map((template) => [template.id.toString(), template.abbr ?? ""]),
  );
  const accesspointsById = new Map(
    accesspointsRaw.map((accesspoint) => [accesspoint.id.toString(), accesspoint]),
  );
  const connections = [];
  const usedAccessPointTemplateIds = new Set();
  for (const supplyline of supplylinesRaw) {
    const fromAccessPoint = accesspointsById.get(supplyline.accesspoint1Id.toString());
    const toAccessPoint = accesspointsById.get(supplyline.accesspoint2Id.toString());
    if (!fromAccessPoint || !toAccessPoint) continue;
    const from = fromAccessPoint.battlefield.toString();
    const to = toAccessPoint.battlefield.toString();
    if (from === to) continue;
    if (!battlefieldNames.has(from) || !battlefieldNames.has(to)) continue;
    const fromAccessPointTemplateId = fromAccessPoint.template.toString();
    const toAccessPointTemplateId = toAccessPoint.template.toString();
    usedAccessPointTemplateIds.add(fromAccessPointTemplateId);
    usedAccessPointTemplateIds.add(toAccessPointTemplateId);
    connections.push({
      id: supplyline.id.toString(),
      from,
      to,
      fromAccessPointTemplateId,
      toAccessPointTemplateId,
    });
  }
  const accessPointAbbr = Object.fromEntries(
    [...usedAccessPointTemplateIds]
      .sort()
      .map((templateId) => [templateId, accesspointTemplateAbbr.get(templateId) ?? ""]),
  );

  return { mapSize: MAP_SIZE, battlefields, capitals, accessPointAbbr, connections };
}

function buildArmyComposition(sourceDir) {
  const templatesRaw = readTable(
    sourceDir,
    "commandnodetemplate",
    "commandnodetemplate",
    COMMAND_NODE_TEMPLATE_FIELDS,
  );
  const relationsRaw = readTable(
    sourceDir,
    "commandnodetemplatearmyresourcetemplaterelation",
    "commandnodetemplatearmyresourcetemplaterelation",
    COMMAND_NODE_RESOURCE_FIELDS,
  );

  const byId = new Map();
  for (const template of templatesRaw) {
    const id = template.id.toString();
    byId.set(id, {
      name: template.name ?? "",
      factionTemplateId: Number(template.factionTemplateId ?? 0n),
      victoryWarfundBonus: Number(template.victoryWarfundBonus ?? 0n),
      participationWarfundBonus: Number(template.participationWarfundBonus ?? 0n),
      resources: [],
    });
  }
  for (const relation of relationsRaw) {
    const templateId = relation.commandNodeTemplateId.toString();
    const template = byId.get(templateId);
    if (!template) continue;
    template.resources.push({
      categoryId: relation.armyResourceCategoryId.toString(),
      count: Number(relation.count ?? 0n),
    });
  }
  const templates = {};
  for (const id of [...byId.keys()].sort((a, b) => Number(a) - Number(b))) {
    const template = byId.get(id);
    template.resources.sort((a, b) => Number(a.categoryId) - Number(b.categoryId));
    templates[id] = template;
  }
  return { templates };
}

function main() {
  const { source, out, check } = parseArgs(process.argv.slice(2));
  const generated = buildWarMap(source);
  const generatedText = JSON.stringify(generated);
  const armyOut = path.join(path.dirname(out), "armyComposition.json");
  const generatedArmy = buildArmyComposition(source);
  const generatedArmyText = JSON.stringify(generatedArmy);

  if (check) {
    if (!fs.existsSync(out)) {
      console.error(`war map file is missing: ${out}`);
      process.exit(1);
    }
    const current = JSON.parse(fs.readFileSync(out, "utf8"));
    if (JSON.stringify(current) !== generatedText) {
      console.error(`war map is out of date: ${out}`);
      process.exit(1);
    }
    if (!fs.existsSync(armyOut)) {
      console.error(`army composition file is missing: ${armyOut}`);
      process.exit(1);
    }
    const currentArmy = JSON.parse(fs.readFileSync(armyOut, "utf8"));
    if (JSON.stringify(currentArmy) !== generatedArmyText) {
      console.error(`army composition file is out of date: ${armyOut}`);
      process.exit(1);
    }
    console.log(
      `war map is up to date: ${generated.battlefields.length} battlefields, ${generated.capitals.length} capitals, ${generated.connections.length} connections, ${Object.keys(generatedArmy.templates).length} assault team templates`,
    );
    return;
  }

  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, generatedText, "utf8");
  fs.writeFileSync(armyOut, generatedArmyText, "utf8");
  console.log(
    `updated ${out}: ${generated.battlefields.length} battlefields, ${generated.capitals.length} capitals, ${generated.connections.length} connections`,
  );
  console.log(
    `updated ${armyOut}: ${Object.keys(generatedArmy.templates).length} assault team templates`,
  );
}

try {
  main();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
