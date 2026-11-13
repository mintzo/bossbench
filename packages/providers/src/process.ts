import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ManagedProviderProcess } from '../../processes/src/index.js';

export async function findExecutable(name: string): Promise<string | undefined> {
  const candidates = (process.env.PATH ?? '').split(':').filter(Boolean).map(path => join(path, name));
  candidates.push(join(homedir(), '.local', 'bin', name), `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`);
  for (const candidate of [...new Set(candidates)]) {
    try { await access(candidate, constants.X_OK); return candidate; } catch { /* Try the next installed location. */ }
  }
  return undefined;
}

export function abortError(): Error { return Object.assign(new Error('Agent run interrupted.'), { name: 'AbortError' }); }

export async function command(command: string, args: string[], options: { cwd?: string; input?: string | Buffer; signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  if (options.signal?.aborted) throw abortError();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ? { ...process.env, ...options.env } : undefined, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = []; const errors: Buffer[] = [];
    let exceeded = false; let length = 0;
    child.stdout.on('data', (data: Buffer) => { length += data.length; if (length > 16 * 1024 * 1024) { exceeded = true; child.kill(); } else chunks.push(data); });
    child.stderr.on('data', (data: Buffer) => { if (errors.reduce((sum, part) => sum + part.length, 0) < 64 * 1024) errors.push(data); });
    const abort = () => child.kill('SIGTERM');
    options.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeout ?? 30_000);
    const cleanup = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); };
    child.on('error', error => { cleanup(); reject(error); });
    child.on('close', (code, signal) => {
      cleanup();
      if (options.signal?.aborted) return reject(abortError());
      if (exceeded) return reject(new Error(`${command} exceeded the output limit.`));
      if (code !== 0) return reject(new Error(`${command} failed (${code ?? signal}): ${Buffer.concat(errors).toString().trim().slice(0, 4000)}`));
      resolve(Buffer.concat(chunks).toString());
    });
    child.stdin.on('error', () => {});
    child.stdin.end(options.input);
  });
}

export interface RpcMessage { id?: number | string; method?: string; params?: Record<string, any>; result?: any; error?: { code?: number; message?: string } }
export interface RpcOptions { executable: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv; requestTimeoutMs?: number; managed?: ManagedProviderProcess }

/** One owned app-server process per run. No global daemon or shared session mutation. */
export class StdioRpc {
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<number, { resolve(value: any): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  private sequence = 0;
  private closed = false;
  private tail = '';
  private stderr = '';
  private closePromise: Promise<void>;
  onMessage?: (message: RpcMessage) => void;
  onFailure?: (error: Error) => void;

  constructor(private options: RpcOptions) {
    this.child = options.managed?.child ?? spawn(options.executable, options.args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    this.closePromise = this.child.exitCode !== null || this.child.signalCode !== null ? Promise.resolve() : new Promise(resolve => this.child.once('close', () => resolve()));
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.tail += chunk;
      if (this.tail.length > 8 * 1024 * 1024) { this.fail(new Error('Codex returned an oversized protocol message.')); this.signal('SIGTERM'); return; }
      let newline: number;
      while ((newline = this.tail.indexOf('\n')) >= 0) {
        const line = this.tail.slice(0, newline); this.tail = this.tail.slice(newline + 1);
        if (!line.trim()) continue;
        let message: RpcMessage;
        try { message = JSON.parse(line); if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('Not a protocol object'); } catch { this.fail(new Error('Codex returned invalid JSON on its protocol stream.')); this.signal('SIGTERM'); return; }
        if (message.id !== undefined && !message.method) {
          const waiter = typeof message.id === 'number' ? this.pending.get(message.id) : undefined;
          if (waiter) {
            clearTimeout(waiter.timer); this.pending.delete(message.id as number);
            if (message.error) waiter.reject(new Error(`Codex: ${message.error.message ?? 'Protocol request failed'}`));
            else waiter.resolve(message.result);
          }
        } else this.onMessage?.(message);
      }
    });
    this.child.stderr.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-4000); });
    this.child.stdin.on('error', () => {});
    this.child.on('error', error => this.fail(new Error(`Could not launch Codex: ${error.message}`)));
    this.child.on('close', code => {
      if (!this.closed) this.fail(new Error(`Codex app-server exited (${code ?? 'signal'}). ${this.stderr.trim()}`));
    });
  }

  private fail(error: Error): void {
    for (const waiter of this.pending.values()) { clearTimeout(waiter.timer); waiter.reject(error); }
    this.pending.clear(); this.onFailure?.(error);
  }
  private write(message: RpcMessage): void {
    if (this.closed || !this.child.stdin.writable) throw new Error('Codex connection is closed.');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  request(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex ${method} timed out. Check the provider connection and retry.`)); }, this.options.requestTimeoutMs ?? 30_000);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write({ id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  notify(method: string, params?: Record<string, unknown>): void { this.write({ method, ...(params ? { params } : {}) }); }
  respond(id: number | string, result: unknown): void { this.write({ id, result }); }
  reject(id: number | string, message: string): void { this.write({ id, error: { code: -32601, message } }); }
  private signal(signal: NodeJS.Signals): void {
    if (!this.child.pid) return;
    try { if (process.platform !== 'win32') process.kill(-this.child.pid, signal); else this.child.kill(signal); } catch { /* Process already exited. */ }
  }
  async close(): Promise<void> {
    if (this.closed) return this.closePromise;
    this.closed = true;
    this.fail(new Error('Codex connection closed.'));
    if (this.options.managed) { await this.options.managed.stop(); return; }
    this.signal('SIGTERM');
    const timer = setTimeout(() => this.signal('SIGKILL'), 1500);
    await this.closePromise;
    clearTimeout(timer);
  }
}
