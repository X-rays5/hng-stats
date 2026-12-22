import net from "node:net";
import type { Connector, TcpConnection } from "../src/transport";

export function createNodeConnector(): Connector {
  return function connectNode(host: string, port: number): Promise<TcpConnection> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host, port });
      let settled = false;
      const queue: Uint8Array[] = [];
      const waiters: ((value: Uint8Array | null) => void)[] = [];
      let ended = false;

      const flushEnded = () => {
        ended = true;
        while (waiters.length) waiters.shift()!(null);
      };

      const onErrorBeforeConnect = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      sock.once("error", onErrorBeforeConnect);
      sock.once("connect", () => {
        if (settled) return;
        settled = true;
        sock.removeListener("error", onErrorBeforeConnect);
        sock.on("error", flushEnded);
        sock.on("close", flushEnded);
        sock.on("data", (data: Buffer) => {
          const chunk = new Uint8Array(data);
          if (waiters.length) waiters.shift()!(chunk);
          else queue.push(chunk);
        });
        resolve({
          async write(data: Uint8Array): Promise<void> {
            await new Promise<void>((res, rej) => {
              sock.write(Buffer.from(data), (err) => (err ? rej(err) : res()));
            });
          },
          async read(): Promise<Uint8Array | null> {
            if (queue.length) return queue.shift()!;
            if (ended) return null;
            return await new Promise<Uint8Array | null>((res) => waiters.push(res));
          },
          close(): void {
            try {
              sock.destroy();
            } catch {
              // ignore
            }
          },
        });
      });
    });
  };
}
