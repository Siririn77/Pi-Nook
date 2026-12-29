import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";

export interface RpcStartOptions {
  binary: string;
  cwd: string;
  sessionPath?: string | null;
  extraArgs?: string[];
}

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

    const args = ["--mode", "rpc"];
    if (options.sessionPath) args.push("--session", options.sessionPath);
    if (options.extraArgs?.length) args.push(...options.extraArgs);

    this.stopping = false;
    this.decoder = new StringDecoder("utf8");
    this.buffer = "";
    this.stderrTail = "";
    this.stopEpoch += 1;
    const epoch = this.stopEpoch;

    const child = spawn(options.binary, args, {
      cwd: options.cwd,
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        TERM: process.env.TERM || "xterm-256color",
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
    this.buffer += this.decoder.write(chunk);
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      let line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.length > 0) this.handleLine(line);
      index = this.buffer.indexOf("\n");
    }
  }

  private flushDecoder(epoch: number): void {
    if (epoch !== this.stopEpoch) return;
    const tail = this.decoder.end();
    if (tail) this.buffer += tail;
    if (this.buffer.trim()) {
      const line = this.buffer.endsWith("\r") ? this.buffer.slice(0, -1) : this.buffer;
      this.buffer = "";
      this.handleLine(line);
    } else {
      this.buffer = "";
    }
  }

  private handleLine(line: string): void {
    let record: any;
    try {
      record = JSON.parse(line);
    } catch (error) {
      this.emit("record", {
        type: "desktop:parse-error",
        error: error instanceof Error ? error.message : String(error),
        line: line.slice(0, 400),
      });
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
