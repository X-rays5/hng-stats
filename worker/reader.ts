import { concatBytes, utf8Decode } from "./proto";
import type { TcpConnection } from "./transport";

export class BufferedReader {
  private buffer: Uint8Array = new Uint8Array(0);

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
      if (this.buffer.length > maxBytes) throw new Error("Line too long");
      const chunk = await this.conn.read();
      if (!chunk) throw new Error("Connection closed");
      if (chunk.length === 0) continue;
      this.buffer = concatBytes(this.buffer, chunk);
    }
  }
}
