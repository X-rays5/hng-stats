import { connect } from "cloudflare:sockets";

export { withTimeout } from "./util";
export { BufferedReader } from "./reader";

export interface TcpConnection {
  write(data: Uint8Array): Promise<void>;
  read(): Promise<Uint8Array | null>;
  close(): void | Promise<void>;
}

export type Connector = (host: string, port: number) => Promise<TcpConnection>;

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
