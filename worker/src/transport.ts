import { connect } from "cloudflare:sockets";
import { concatBytes, utf8Decode } from "./proto";
import { withTimeout } from "./util";

export { withTimeout } from "./util";

export interface TcpConnection {
  write(data: Uint8Array): Promise<void>;
  read(): Promise<Uint8Array | null>;
  close(): void | Promise<void>;
}

export type Connector = (host: string, port: number) => Promise<TcpConnection>;

export class BufferedReader {
  private buffer = new Uint8Array(0);

  constructor(private conn: TcpConnection) {}

  async readExact(n: number): Promise<Uint8Array> {
    while (this.buffer.length < n) {
      const chunk = await this.conn.read();
      if (!chunk) throw new Error("Connection closed");
      if (chunk.length === 0) continue;
      this.buffer = concatBytes(this.buffer, chunk);
    }
    const out = this.buffer.slice(0, n);
    this.buffer = this.buffer.slice(n);
    return out;
  }

  async readLine(maxBytes = 65536): Promise<string> {
    while (true) {
      const idx = this.buffer.indexOf(10);
      if (idx >= 0) {
        let line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 1);
        if (line.length > 0 && line[line.length - 1] === 13) line = line.slice(0, -1);
        return utf8Decode(line);
      }
      if (this.buffer.length > maxBytes) throw new Error("IRC line too long");
      const chunk = await this.conn.read();
      if (!chunk) throw new Error("Connection closed");
      if (chunk.length === 0) continue;
      this.buffer = concatBytes(this.buffer, chunk);
    }
  }
}

export async function openTcp(host: string, port: number, timeoutMs = 6000): Promise<TcpConnection> {
  const socket = connect({ hostname: host, port });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      socket.opened,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          try {
            socket.close();
          } catch {
            // ignore
          }
          reject(new Error(`TCP connect to ${host}:${port} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  let closed = false;

  return {
    async write(data: Uint8Array): Promise<void> {
      await writer.write(data);
    },
    async read(): Promise<Uint8Array | null> {
      while (true) {
        const result = await reader.read();
        if (result.done) return null;
        if (result.value && result.value.length > 0) return result.value;
      }
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        void reader.cancel().catch(() => {});
      } catch {
        // ignore
      }
      try {
        void writer.close().catch(() => {});
      } catch {
        // ignore
      }
      try {
        socket.close();
      } catch {
        // ignore
      }
    },
  };
}
