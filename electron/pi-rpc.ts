import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";

export interface RpcStartOptions {
  executable: string;
  args: string[];
  env?: Record<string, string>;
  cwd: string;
}

/** Maximum buffered line (characters) before an unterminated line is dropped. */
export const MAX_RPC_LINE_CHARS = 64 * 1024 * 1024;

interface PendingCommand {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  command: string;
}

const DEFAULT_TIMEOUTS: Record<string, number> = {
  prompt: 45_000,
  compact: 600_000,
  export_html: 60_000,
  get_messages: 30_000,
  get_entries: 30_000,
  get_tree: 30_000,
};

export class PiRpc extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private decoder = new StringDecoder("utf8");
  private buffer = "";
  private droppingLine = false;
  private pending = new Map<string, PendingCommand>();
  private nextId = 1;
  private stopping = false;
  private stderrTail = "";
  private startedAt = 0;
  private stopEpoch = 0;

  get isRunning(): boolean {
    return Boolean(this.proc && this.proc.exitCode === null && !this.proc.killed);
  }

  getStderrTail(): string {
    return this.stderrTail;
  }

  async start(options: RpcStartOptions): Promise<void> {
    if (this.proc) await this.stop();

    this.stopping = false;
    this.decoder = new StringDecoder("utf8");
    this.buffer = "";
    this.droppingLine = false;
    this.stderrTail = "";
    this.stopEpoch += 1;
    const epoch = this.stopEpoch;

    const child = spawn(options.executable, options.args, {
      cwd: options.cwd,
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        TERM: process.env.TERM || "xterm-256color",
        ...options.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = child;
    this.startedAt = Date.now();

    await new Promise<void>((resolve, reject) => {
      const onSpawn = () => {
        child.off("error", onError);
        resolve();
      };
      const onError = (error: Error) => {
        child.off("spawn", onSpawn);
        if (this.proc === child) this.proc = null;
        reject(new Error(`Failed to start pi: ${error.message}`));
      };
      child.once("spawn", onSpawn);
      child.once("error", onError);
    });

    child.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk, epoch));
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      this.stderrTail = (this.stderrTail + text).slice(-12_000);
      process.stderr.write(`[pi-rpc] ${text}`);
    });
    child.on("exit", (code, signal) => {
      if (epoch !== this.stopEpoch) return;
      const wasStopping = this.stopping;
      this.proc = null;
      this.flushDecoder(epoch);
      const tail = this.stderrTail;
      this.rejectAll(new Error(wasStopping ? "Pi RPC stopped" : `Pi RPC exited (${code ?? signal})`));
      if (!wasStopping) {
        this.emit("exit", { code, signal, stderrTail: tail, uptimeMs: Date.now() - this.startedAt });
      }
    });
    child.stdin.on("error", (error) => {
      process.stderr.write(`[pi-rpc] stdin error: ${error.message}\n`);
    });
  }

  writeRaw(record: Record<string, unknown>): void {
    const child = this.proc;
    if (!child || !child.stdin.writable) throw new Error("Pi RPC is not running");
    const line = `${JSON.stringify(record)}\n`;
    const ok = child.stdin.write(line, "utf8");
    if (!ok) {
      child.stdin.once("drain", () => undefined);
    }
  }

  async command<T = any>(command: Record<string, any>, timeoutMs?: number): Promise<T> {
    if (!this.proc || !this.proc.stdin.writable) throw new Error("Pi RPC is not running");
    const id = typeof command.id === "string" && command.id ? command.id : `d-${this.nextId++}`;
    const payload: { id: string; type?: string; [key: string]: any } = { ...command, id };
    const commandName = String(payload.type || "unknown");
    const timeout = timeoutMs ?? DEFAULT_TIMEOUTS[commandName] ?? 30_000;

    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout after ${timeout}ms for "${commandName}"`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, command: commandName });
      try {
        this.writeRaw(payload);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private onStdout(chunk: Buffer, epoch: number): void {
    if (epoch !== this.stopEpoch) return;
    const text = this.decoder.write(chunk);
    if (!text) return;
    this.ingestText(text);
  }

  private ingestText(text: string): void {
    let start = 0;
    if (this.droppingLine) {
      const newline = text.indexOf("\n");
      if (newline < 0) return;
      this.droppingLine = false;
      start = newline + 1;
      if (start >= text.length) return;
    }
    let newline = text.indexOf("\n", start);
    if (this.buffer.length > 0) {
      if (newline < 0) {
        const chunkLength = text.length - start;
        if (this.buffer.length + chunkLength > MAX_RPC_LINE_CHARS) {
          // Check the cap before concatenating an oversized chunk so an
          // unterminated giant line cannot allocate a huge string first.
          const preview =
            this.buffer.length >= 400
              ? this.buffer.slice(0, 400)
              : `${this.buffer}${text.slice(start, start + (400 - this.buffer.length))}`;
          this.emitParseError(`RPC line exceeded maximum length (${MAX_RPC_LINE_CHARS} chars) and was dropped`, preview);
          this.buffer = "";
          this.droppingLine = true;
          return;
        }
        this.buffer += text.slice(start);
        return;
      }
      const headLength = this.buffer.length + (newline - start);
      if (headLength > MAX_RPC_LINE_CHARS) {
        const preview =
          this.buffer.length >= 400
            ? this.buffer.slice(0, 400)
            : `${this.buffer}${text.slice(start, start + (400 - this.buffer.length))}`;
        this.emitParseError(`RPC line exceeded maximum length (${MAX_RPC_LINE_CHARS} chars) and was dropped`, preview);
      } else {
        this.handleRawLine(newline > start ? `${this.buffer}${text.slice(start, newline)}` : this.buffer);
      }
      this.buffer = "";
      start = newline + 1;
      newline = text.indexOf("\n", start);
    }
    while (newline >= 0) {
      if (newline - start > MAX_RPC_LINE_CHARS) {
        this.emitParseError(`RPC line exceeded maximum length (${MAX_RPC_LINE_CHARS} chars) and was dropped`, text.slice(start, start + 400));
      } else {
        this.handleRawLine(text.slice(start, newline));
      }
      start = newline + 1;
      newline = text.indexOf("\n", start);
    }
    if (start < text.length) {
      const remainingLength = text.length - start;
      if (remainingLength > MAX_RPC_LINE_CHARS) {
        this.emitParseError(`RPC line exceeded maximum length (${MAX_RPC_LINE_CHARS} chars) and was dropped`, text.slice(start, start + 400));
        this.buffer = "";
        this.droppingLine = true;
      } else {
        this.buffer = text.slice(start);
      }
    }
  }

  private handleRawLine(rawLine: string): void {
    let line = rawLine;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line.length > 0) this.handleLine(line);
  }

  private emitParseError(error: string, line: string): void {
    this.emit("record", { type: "desktop:parse-error", error, line: line.slice(0, 400) });
  }

  private flushDecoder(epoch: number): void {
    if (epoch !== this.stopEpoch) return;
    const tail = this.decoder.end();
    if (tail) {
      if (this.droppingLine) {
        const newline = tail.indexOf("\n");
        if (newline >= 0) {
          this.droppingLine = false;
          this.ingestText(tail.slice(newline + 1));
        }
      } else {
        this.ingestText(tail);
      }
    }
    if (this.droppingLine) {
      this.droppingLine = false;
      this.buffer = "";
      return;
    }
    if (this.buffer.length === 0) return;
    if (!this.buffer.trim()) {
      this.buffer = "";
      return;
    }
    const line = this.buffer.endsWith("\r") ? this.buffer.slice(0, -1) : this.buffer;
    this.buffer = "";
    if (line.length > MAX_RPC_LINE_CHARS) {
      this.emitParseError(`RPC line exceeded maximum length (${MAX_RPC_LINE_CHARS} chars) and was dropped`, line.slice(0, 400));
      return;
    }
    this.handleLine(line);
  }

  private handleLine(line: string): void {
    let record: any;
    try {
      record = JSON.parse(line);
    } catch (error) {
      this.emitParseError(error instanceof Error ? error.message : String(error), line);
      return;
    }
    if (!record || typeof record !== "object") return;

    if (record.type === "response" && typeof record.id === "string") {
      const pending = this.pending.get(record.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(record.id);
        if (record.success) pending.resolve(record.data);
        else pending.reject(new Error(record.error || `${pending.command} failed`));
        return;
      }
    }
    this.emit("record", record);
  }

  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  stop(): Promise<void> {
    const child = this.proc;
    if (!child) return Promise.resolve();
    this.stopping = true;
    this.stopEpoch += 1;
    this.proc = null;
    this.rejectAll(new Error("Pi RPC stopped"));
    // A fast-exiting child may have exited before the start() exit listener ran.
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();

    return new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        clearTimeout(termTimer);
        clearTimeout(killTimer);
        resolve();
      };
      child.once("exit", done);
      const termTimer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }, 350);
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        done();
      }, 2200);
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
    });
  }
}
