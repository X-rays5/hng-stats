export type ProtoValue = bigint | Uint8Array;

export interface ProtoField {
  field: number;
  wireType: number;
  value: ProtoValue;
}

export function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export function utf8Encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

export function utf8Decode(value: Uint8Array): string {
  return new TextDecoder().decode(value);
}

export function encodeVarint(value: number | bigint): Uint8Array {
  let v = typeof value === "bigint" ? value : BigInt(value);
  if (v < 0n) v &= (1n << 64n) - 1n;
  const bytes: number[] = [];
  while (true) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) bytes.push(b | 0x80);
    else {
      bytes.push(b);
      break;
    }
  }
  return new Uint8Array(bytes);
}

export function fieldVarint(field: number, value: number | bigint): Uint8Array {
  return concatBytes(encodeVarint((field << 3) | 0), encodeVarint(value));
}

export function fieldBytes(field: number, value: Uint8Array | string): Uint8Array {
  const bytes = typeof value === "string" ? utf8Encode(value) : value;
  return concatBytes(encodeVarint((field << 3) | 2), encodeVarint(bytes.length), bytes);
}

export function parseVarintAt(buf: Uint8Array, offset: number): [bigint, number] {
  let result = 0n;
  let shift = 0n;
  let i = offset;
  while (true) {
    if (i >= buf.length) throw new Error("Truncated protobuf varint");
    const b = buf[i++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result, i];
    shift += 7n;
    if (shift > 70n) throw new Error("Protobuf varint too long");
  }
}

export function parseProto(buf: Uint8Array): ProtoField[] {
  const out: ProtoField[] = [];
  let i = 0;
  while (i < buf.length) {
    const [tag, afterTag] = parseVarintAt(buf, i);
    i = afterTag;
    const field = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (wireType === 0) {
      const [value, next] = parseVarintAt(buf, i);
      i = next;
      out.push({ field, wireType, value });
    } else if (wireType === 2) {
      const [lenBig, next] = parseVarintAt(buf, i);
      const len = Number(lenBig);
      i = next;
      if (i + len > buf.length) throw new Error("Truncated protobuf bytes field");
      out.push({ field, wireType, value: buf.slice(i, i + len) });
      i += len;
    } else if (wireType === 1) {
      if (i + 8 > buf.length) throw new Error("Truncated protobuf fixed64");
      let v = 0n;
      for (let k = 7; k >= 0; k--) v = (v << 8n) | BigInt(buf[i + k]);
      i += 8;
      out.push({ field, wireType, value: v });
    } else if (wireType === 5) {
      if (i + 4 > buf.length) throw new Error("Truncated protobuf fixed32");
      let v = 0n;
      for (let k = 3; k >= 0; k--) v = (v << 8n) | BigInt(buf[i + k]);
      i += 4;
      out.push({ field, wireType, value: v });
    } else {
      throw new Error(`Unsupported protobuf wire type ${wireType}`);
    }
  }
  return out;
}

export function firstFieldMap(buf: Uint8Array): Map<number, ProtoValue> {
  const map = new Map<number, ProtoValue>();
  for (const f of parseProto(buf)) map.set(f.field, f.value);
  return map;
}

export function asString(value: ProtoValue | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return utf8Decode(value);
  return value.toString();
}

export function asNumber(value: ProtoValue | undefined): number {
  if (value === undefined) return 0;
  if (typeof value === "bigint") return Number(value);
  return 0;
}

export function asBigInt(value: ProtoValue | undefined): bigint {
  if (value === undefined) return 0n;
  if (typeof value === "bigint") return value;
  return 0n;
}

export function asBytes(value: ProtoValue | undefined): Uint8Array {
  if (value instanceof Uint8Array) return value;
  return new Uint8Array();
}

export function asIdString(value: ProtoValue | undefined): string {
  return asBigInt(value).toString();
}
