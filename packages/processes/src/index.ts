import { randomUUID } from 'node:crypto';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { CommandSpec } from '../../contracts/src/index.js';

const exec = promisify(execFile);
const pause = (ms: number) => new Promise<void>(accept => setTimeout(accept, ms));
const interrupted = () => Object.assign(new Error('Process interrupted.'), { name: 'AbortError' });
const live = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
const groupLive = (pid?: number) => { if (!pid || process.platform === 'win32') return false; try { process.kill(-pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
export interface ResourceLease { id: string; root: string; env: Record<string, string>; writableRoots: string[] }
export interface RecoveryIssue { leaseId: string; processId: string; key?: string; pid?: number; projectId?: string; taskId?: string; attemptId?: string; message: string }
export interface ManagedPreview { key: string; url: string; port: number; pid: number; leaseId: string; stop(): Promise<void> }
export interface ProcessOptions { directory: string; stopGraceMs?: number; killGraceMs?: number }
export interface RunOptions { command: CommandSpec; cwd: string; lease: ResourceLease; signal?: AbortSignal; timeoutMs?: number; env?: NodeJS.ProcessEnv }
export class CommandTimeoutError extends Error {
  constructor(message:string,readonly timeoutMs:number) { super(message); this.name='CommandTimeoutError'; }
}
export class PreviewStartupError extends Error {
  constructor(message: string) { super(message); this.name = 'PreviewStartupError'; }
}
export interface PreviewOptions extends RunOptions { key: string; readinessPath?: string; preferredPort?: number; onExit?: (reason: string, status?: 'stopped' | 'unknown') => void }
interface ProcessRecord { schemaVersion: 1; id: string; leaseId: string; managerId: string; launchToken: string; kind: 'command' | 'preview' | 'provider'; key?: string; projectId?: string; taskId?: string; attemptId?: string; cwd: string; command: string; startedAt: string; parentPid: number; pid?: number; port?: number; state: 'starting' | 'running' | 'stopping' | 'exited' | 'failed' | 'unknown'; exitCode?: number | null; signal?: string | null; finishedAt?: string; message?: string }
interface Owned { record: ProcessRecord; child: ChildProcessWithoutNullStreams; closed: Promise<void>; write: Promise<void>; stopPromise?: Promise<void> }
export interface ManagedProviderProcess { child: ChildProcessWithoutNullStreams; stop(): Promise<void> }
const registry = new Map<string, { manager: ProcessResources; lease: ResourceLease }>();

/** Extra provider roots can only come from a live, runtime-created lease in this process. */
export function validateProviderResources(env?: Record<string, string>, roots?: string[]): string[] {
  if (!env && !roots?.length) return [];
  const entry = registry.get(env?.BOSSBENCH_RUN_ID ?? '');
  if (!entry || !env || roots?.length !== 1 || roots[0] !== entry.lease.root) throw new Error('Provider writable resources must be assigned by the active Bossbench runtime.');
  for (const [key, value] of Object.entries(env)) if (entry.lease.env[key] !== value) throw new Error(`Unrecognized provider resource environment: ${key}.`);
  for (const [key, value] of Object.entries(entry.lease.env)) if (env[key] !== value) throw new Error(`Missing provider resource environment: ${key}.`);
  return [...entry.lease.writableRoots];
}

export async function startProviderProcess(options: { command: string; args: string[]; cwd?: string; env: NodeJS.ProcessEnv; resourceEnv: Record<string, string>; writableRoots: string[]; preserveNativeCache?: boolean }): Promise<ManagedProviderProcess> {
  validateProviderResources(options.resourceEnv, options.writableRoots);
  const entry = registry.get(options.resourceEnv.BOSSBENCH_RUN_ID)!;
  return entry.manager.providerProcess(entry.lease, options);
}

/** Machine-local resource and process ownership; no unknown PID is ever signalled. */
export class ProcessResources {
  private directory: string;
  private managerId = randomUUID();
  private leases = new Map<string, ResourceLease>();
  private releasing = new Set<string>();
  private identities = new Map<string, { projectId: string; taskId: string; attemptId: string }>();
  private owned = new Map<string, Owned>();
  private previews = new Map<string, { promise: Promise<ManagedPreview>; options: PreviewOptions; abort: AbortController }>();
  private recoveries = new Map<string, ProcessRecord>();
  private reservedPorts = new Set<number>();
  private closed = false;
  constructor(private options: ProcessOptions) { this.directory = resolve(options.directory); }

  async initialize(): Promise<RecoveryIssue[]> {
    await mkdir(join(this.directory, 'manifests'), { recursive: true, mode: 0o700 });
    for (const name of await readdir(join(this.directory, 'manifests'))) {
      if (!name.endsWith('.json')) continue;
      let record: ProcessRecord;
      try { record = JSON.parse(await readFile(join(this.directory, 'manifests', name), 'utf8')); } catch { continue; }
      if (record.schemaVersion !== 1 || typeof record.id !== 'string' || typeof record.leaseId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(record.id) || !/^[A-Za-z0-9_-]+$/.test(record.leaseId) || !['starting', 'running', 'stopping', 'unknown'].includes(record.state)) continue;
      if (record.pid !== undefined && (!Number.isSafeInteger(record.pid) || record.pid <= 0)) record.pid = undefined;
      if (!record.projectId || !record.taskId) {
        try {
          const identity = JSON.parse(await readFile(join(this.directory, 'leases', record.leaseId, 'lease.json'), 'utf8'));
          for (const key of ['projectId', 'taskId', 'attemptId'] as const) if (typeof identity[key] === 'string') record[key] = identity[key];
        } catch { /* Legacy or interrupted lease metadata remains unknown. */ }
      }
      if (record.pid === undefined || live(record.pid) || groupLive(record.pid)) {
        record.state = 'unknown'; record.message = 'A previous process may still be running. Bossbench cannot establish ownership after restart and will not kill it or start a duplicate preview.';
        this.recoveries.set(record.id, record);
      } else { record.state = 'exited'; record.finishedAt = new Date().toISOString(); record.message = 'The previous process is no longer alive; it was not adopted or signalled.'; }
      await this.writeRecord(record);
    }
    return this.recoveryIssues();
  }
  recoveryIssues(): RecoveryIssue[] { return [...this.recoveries.values()].map(record => ({ leaseId: record.leaseId, processId: record.id, key: record.key, pid: record.pid, projectId: record.projectId, taskId: record.taskId, attemptId: record.attemptId, message: record.message! })); }
  async reconcile(): Promise<RecoveryIssue[]> {
    for (const [id, record] of this.recoveries) if (record.pid !== undefined && !live(record.pid) && !groupLive(record.pid)) {
      record.state = 'exited'; record.finishedAt = new Date().toISOString(); record.message = 'The previous process is no longer alive.';
      await this.writeRecord(record); this.recoveries.delete(id);
    }
    return this.recoveryIssues();
  }
  async allocate(identity: { projectId: string; taskId: string; attemptId: string }): Promise<ResourceLease> {
    if (this.closed) throw new Error('Process resources are shutting down.');
    const id = randomUUID(); const path = join(this.directory, 'leases', id);
    for (const name of ['data', 'tmp', 'browser', 'cache']) await mkdir(join(path, name), { recursive: true, mode: 0o700 });
    const root = await realpath(path);
    const lease: ResourceLease = { id, root, writableRoots: [root], env: {
      BOSSBENCH_RUN_ID: id, BOSSBENCH_RUN_DATA_DIR: join(root, 'data'), BOSSBENCH_RUN_BROWSER_DIR: join(root, 'browser'),
      BOSSBENCH_RUN_CACHE_DIR: join(root, 'cache'), BOSSBENCH_RUN_DATABASE_PATH: join(root, 'data', 'database.sqlite'),
      TMPDIR: join(root, 'tmp'), TMP: join(root, 'tmp'), TEMP: join(root, 'tmp'), XDG_CACHE_HOME: join(root, 'cache'),
    } };
    await writeFile(join(root, 'lease.json'), JSON.stringify({ schemaVersion: 1, ...identity, id, root, managerId: this.managerId, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
    this.leases.set(id, lease); this.identities.set(id, { ...identity }); registry.set(id, { manager: this, lease }); return structuredClone(lease);
  }
  private assertLease(lease: ResourceLease): void {
    const actual = this.leases.get(lease.id);
    if (!actual || this.releasing.has(lease.id) || actual.root !== lease.root || JSON.stringify(actual.env) !== JSON.stringify(lease.env) || JSON.stringify(actual.writableRoots) !== JSON.stringify(lease.writableRoots)) throw new Error('Unknown, released, or altered execution resource lease.');
  }
  private async writeRecord(record: ProcessRecord): Promise<void> {
    const target = join(this.directory, 'manifests', `${record.id}.json`); const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(record, null, 2), { mode: 0o600 }); await rename(temporary, target);
  }
  private save(owned: Owned): Promise<void> {
    const snapshot = structuredClone(owned.record);
    owned.write = owned.write.catch(() => undefined).then(() => this.writeRecord(snapshot)); return owned.write;
  }
  private async start(lease: ResourceLease, command: CommandSpec, cwd: string, kind: ProcessRecord['kind'], details: { key?: string; port?: number; env?: NodeJS.ProcessEnv; nativeCache?: NodeJS.ProcessEnv } = {}): Promise<Owned> {
    if (this.closed) throw new Error('Process resources are shutting down.'); this.assertLease(lease);
    const record: ProcessRecord = { schemaVersion: 1, id: randomUUID(), leaseId: lease.id, ...this.identities.get(lease.id), managerId: this.managerId, launchToken: randomUUID(), kind, key: details.key, port: details.port, cwd: resolve(cwd), command: command.command, startedAt: new Date().toISOString(), parentPid: process.pid, state: 'starting' };
    // Persist launch intent before creating the child, including the unknown-PID crash window.
    await this.writeRecord(record);
    if (this.closed || this.releasing.has(lease.id) || !this.leases.has(lease.id)) { record.state = 'failed'; record.message = 'Shutdown or resource release prevented process launch.'; await this.writeRecord(record); throw new Error(record.message); }
    const isNode = command.command === 'node';
    // Provider transports supply their complete environment; re-merging the host
    // would resurrect credentials/backends they intentionally removed.
    const child = spawn(isNode ? process.execPath : command.command, command.args, { cwd, env: { ...(kind === 'provider' ? {} : process.env), ...details.env, ...lease.env, ...details.nativeCache, BOSSBENCH_LAUNCH_TOKEN: record.launchToken, ...(isNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let closed!: () => void;
    const owned: Owned = { record, child, closed: new Promise(accept => { closed = accept; }), write: Promise.resolve() };
    this.owned.set(record.id, owned);
    child.stdin.on('error', () => {});
    child.once('error', error => { record.state = 'failed'; record.message = error.message; void this.save(owned); });
    child.once('close', (code, signal) => {
      const descendants = groupLive(child.pid);
      record.state = descendants ? 'running' : record.state === 'failed' ? 'failed' : 'exited'; record.exitCode = code; record.signal = signal;
      if (descendants) record.message = 'The launch process exited, but its owned process group still has background children.';
      else record.finishedAt = new Date().toISOString();
      const complete = () => { if (!descendants) this.owned.delete(record.id); closed(); };
      void this.save(owned).then(complete, complete);
    });
    record.pid = child.pid; if (child.pid) record.state = 'running';
    try { await this.save(owned); return owned; }
    catch (error) { await this.stop(owned).catch(() => undefined); throw error; }
  }
  private signal(owned: Owned, signal: NodeJS.Signals): void {
    if (!this.owned.has(owned.record.id) || !owned.child.pid) return;
    try { if (process.platform === 'win32') owned.child.kill(signal); else process.kill(-owned.child.pid, signal); } catch { /* Owned group already exited. */ }
  }
  private stop(owned: Owned): Promise<void> {
    if (owned.stopPromise) return owned.stopPromise;
    owned.stopPromise = (async () => {
      if (!this.owned.has(owned.record.id)) { await owned.closed; return; }
      owned.record.state = 'stopping'; void this.save(owned).catch(() => undefined); this.signal(owned, 'SIGTERM');
      let stopPolling = false;
      const stoppedGroup = async () => { await owned.closed; while (!stopPolling && groupLive(owned.child.pid)) await pause(20); };
      const groupExit = stoppedGroup();
      const graceful = await Promise.race([groupExit.then(() => true), pause(this.options.stopGraceMs ?? 1500).then(() => false)]);
      if (!graceful) this.signal(owned, 'SIGKILL');
      const stopped = graceful || await Promise.race([groupExit.then(() => true), pause(this.options.killGraceMs ?? 2000).then(() => false)]);
      stopPolling = true;
      if (!stopped) throw new Error(`Owned ${owned.record.kind} process did not stop within the shutdown deadline. Its lease is retained.`);
      owned.record.state = 'exited'; owned.record.finishedAt = new Date().toISOString();
      await this.save(owned); this.owned.delete(owned.record.id);
    })(); return owned.stopPromise;
  }
  async providerProcess(lease: ResourceLease, options: { command: string; args: string[]; cwd?: string; env: NodeJS.ProcessEnv; preserveNativeCache?: boolean }): Promise<ManagedProviderProcess> {
    const nativeCache = options.preserveNativeCache ? Object.fromEntries(['TMPDIR','TMP','TEMP','XDG_CACHE_HOME'].map(key => [key, options.env[key]])) : undefined;
    const owned = await this.start(lease, { command: options.command, args: options.args }, options.cwd ?? lease.root, 'provider', { env: options.env, nativeCache });
    return { child: owned.child, stop: () => this.stop(owned) };
  }
  async run(options: RunOptions): Promise<string> {
    if (options.signal?.aborted) throw interrupted();
    const owned = await this.start(options.lease, options.command, options.cwd, 'command', { env: options.env });
    let output = ''; let reason: 'abort' | 'timeout' | undefined; let stopFailed!: (error: Error) => void;
    const stopFailure = new Promise<never>((_accept, reject) => { stopFailed = reject; });
    const capture = (data: Buffer) => { output = (output + data.toString()).slice(-128000); };
    owned.child.stdout.on('data', capture); owned.child.stderr.on('data', capture); owned.child.stdin.end();
    const abort = () => { reason = 'abort'; void this.stop(owned).catch(stopFailed); };
    options.signal?.addEventListener('abort', abort, { once: true }); if (options.signal?.aborted) abort();
    const timeoutMs = options.timeoutMs ?? 120_000;
    const timer = setTimeout(() => { reason = 'timeout'; void this.stop(owned).catch(stopFailed); }, timeoutMs);
    try {
      await Promise.race([owned.closed, stopFailure]);
      // A command that backgrounds work must not return while those writers remain alive.
      if (this.owned.has(owned.record.id)) await this.stop(owned);
      if (reason === 'abort') throw interrupted();
      if (reason === 'timeout') {
        const command = [options.command.command, ...options.command.args].map(argument => /\s|["']/.test(argument) ? JSON.stringify(argument) : argument).join(' ');
        throw new CommandTimeoutError(`Command timed out after ${timeoutMs / 1000}s: ${command}${output.trim() ? `\nLast output:\n${output.trimEnd()}` : '\nNo output was captured.'}`,timeoutMs);
      }
      if (owned.record.exitCode !== 0) throw new Error(`${options.command.command} exited ${owned.record.exitCode ?? 'without a code'}: ${owned.record.message ?? output}`);
      return output;
    } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); }
  }
  private async reserve(preferred?: number): Promise<{ port: number; release(): Promise<void> }> {
    const server = createServer();
    await new Promise<void>((accept, reject) => { server.once('error', reject); server.listen(preferred ?? 0, '127.0.0.1', accept); });
    const address = server.address(); if (!address || typeof address === 'string') { server.close(); throw new Error('Could not lease a preview port.'); }
    const port = address.port;
    if (this.reservedPorts.has(port)) { server.close(); return this.reserve(); }
    this.reservedPorts.add(port);
    return { port, release: () => new Promise((accept, reject) => server.close(error => error ? reject(error) : accept())) };
  }
  private async ownsListener(port: number, pid: number): Promise<boolean> {
    // Verify that a successful HTTP response came from the owned child group, not a port-race winner.
    try {
      const members = new Set([pid]);
      try {
        const { stdout: groups } = await exec('ps', ['-axo', 'pid=,pgid='], { timeout: 2000 });
        for (const line of groups.trim().split('\n')) { const [member, group] = line.trim().split(/\s+/).map(Number); if (member && group === pid) members.add(member); }
      } catch { /* A direct listener can still be proven without a process-table query. */ }
      // Restrict lsof to our group. Scanning every system process can exceed the readiness deadline.
      const { stdout } = await exec(process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof', ['-nP', '-a', '-p', [...members].join(','), `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], { timeout: 3000 });
      const listeners = stdout.split('\n').filter(line => /^p\d+$/.test(line)).map(line => Number(line.slice(1)));
      return listeners.some(listener => members.has(listener));
    } catch { /* No verified owned listener yet. */ }
    return false;
  }
  async startPreview(options: PreviewOptions): Promise<ManagedPreview> {
    this.assertLease(options.lease);
    const existing = this.previews.get(options.key);
    if (existing) {
      if (existing.options.lease.id === options.lease.id && existing.options.cwd === options.cwd) return existing.promise;
      throw new Error('A preview already owns this task key. Stop it before replacing the result.');
    }
    const abort = new AbortController();
    const launched = { ...options, signal: options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal };
    const promise = (async () => {
      await this.reconcile();
      if ([...this.recoveries.values()].some(record => record.kind === 'preview' && record.key === options.key)) throw new Error('A previous preview may still be alive. Stop it outside Bossbench or wait for it to exit before retrying; no duplicate was launched.');
      return this.launchPreview(launched);
    })();
    this.previews.set(options.key, { promise, options, abort });
    void promise.catch(() => { if (this.previews.get(options.key)?.promise === promise) this.previews.delete(options.key); });
    return promise;
  }
  private async launchPreview(options: PreviewOptions): Promise<ManagedPreview> {
    let lastError = 'Preview did not become ready.';
    const readinessPath = options.readinessPath ?? '/';
    for (let attempt = 0; attempt < 3; attempt++) {
      if (options.signal?.aborted) throw interrupted();
      let reservation: Awaited<ReturnType<ProcessResources['reserve']>>;
      try { reservation = await this.reserve(attempt === 0 ? options.preferredPort : undefined); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') { lastError = 'Requested preview port was already occupied.'; continue; } throw error; }
      const port = reservation.port;
      try { await reservation.release(); } catch (error) { this.reservedPorts.delete(port); throw error; }
      let owned: Owned;
      const command = { ...options.command, args: options.command.args.map(argument => argument.replaceAll('{port}', String(port))) };
      try { owned = await this.start(options.lease, command, options.cwd, 'preview', { key: options.key, port, env: { PORT: String(port), HOST: '127.0.0.1', BOSSBENCH_PREVIEW_ATTEMPT: String(attempt + 1) } }); }
      catch (error) { this.reservedPorts.delete(port); throw error; }
      let errors = ''; let ready = false; let status: number | undefined;
      let unverifiedListener = false;
      owned.child.stdout.on('data', () => {}); owned.child.stderr.on('data', data => { errors = (errors + String(data)).slice(-4000); }); owned.child.stdin.end();
      const abort = () => { void this.stop(owned).catch(() => {}); };
      options.signal?.addEventListener('abort', abort, { once: true });
      const url = `http://127.0.0.1:${port}`;
      const readinessUrl = new URL(readinessPath, url);
      const deadline = Date.now() + (options.timeoutMs ?? 10_000);
      try {
        while (Date.now() < deadline && this.owned.has(owned.record.id) && !options.signal?.aborted) {
          if (/EADDRINUSE|address already in use/i.test(errors)) break;
          try {
            const response = await fetch(readinessUrl, { signal: AbortSignal.timeout(400), redirect: 'error' });
            status = response.status;
            void response.body?.cancel().catch(() => undefined);
            if (response.ok) {
              if (owned.child.pid && owned.child.exitCode === null && owned.child.signalCode === null && await this.ownsListener(port, owned.child.pid) && this.owned.has(owned.record.id)) { ready = true; break; }
              unverifiedListener = true;
            }
          } catch { /* Waiting for this owned process to listen. */ }
          await pause(80);
        }
        if (options.signal?.aborted) throw interrupted();
        if (ready) {
          void owned.closed.then(async () => {
            if (this.owned.has(owned.record.id)) await this.stop(owned);
            this.reservedPorts.delete(port);
            const current = this.previews.get(options.key); if (current?.options.lease.id === options.lease.id) this.previews.delete(options.key);
            options.onExit?.(owned.record.message ?? `Preview stopped (${owned.record.exitCode ?? owned.record.signal ?? 'terminated'}).`, 'stopped');
          }).catch(error => { options.onExit?.(`Preview process ownership needs recovery: ${String(error)}`, 'unknown'); });
          return { key: options.key, url, port, pid: owned.child.pid!, leaseId: options.lease.id, stop: () => this.stop(owned) };
        }
        const exit = owned.child.exitCode ?? owned.child.signalCode;
        lastError = [
          status === undefined ? undefined : `${readinessPath} returned HTTP ${status}.`,
          exit === null ? undefined : `Preview process exited (${exit}).`,
          owned.record.message,
          errors.trim(),
        ].filter(Boolean).join('\n') || `No HTTP response from ${readinessPath} within the preview startup window.`;
      } finally {
        options.signal?.removeEventListener('abort', abort);
        if (!ready) { await this.stop(owned); this.reservedPorts.delete(port); }
      }
      if (/EADDRINUSE|address already in use/i.test(lastError)) continue;
      if (unverifiedListener) throw new Error(`Preview listener ownership could not be verified. ${lastError}`);
      break;
    }
    throw new PreviewStartupError(`Preview could not start at ${readinessPath}. ${lastError}`);
  }
  async stopPreview(key: string): Promise<void> {
    const current = this.previews.get(key); current?.abort.abort();
    if (current) await current.promise.catch(() => undefined);
    for (const owned of [...this.owned.values()]) if (owned.record.kind === 'preview' && owned.record.key === key) await this.stop(owned);
    this.previews.delete(key);
  }
  async release(leaseId: string): Promise<void> {
    this.releasing.add(leaseId);
    for (const owned of [...this.owned.values()]) if (owned.record.leaseId === leaseId) await this.stop(owned);
    this.leases.delete(leaseId); this.identities.delete(leaseId); registry.delete(leaseId);
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    for (const preview of this.previews.values()) preview.abort.abort();
    await Promise.allSettled([...this.previews.values()].map(preview => preview.promise));
    const results = await Promise.allSettled([...this.owned.values()].map(owned => this.stop(owned)));
    for (const id of this.leases.keys()) registry.delete(id);
    this.leases.clear(); this.previews.clear();
    const failed = results.find(result => result.status === 'rejected'); if (failed?.status === 'rejected') throw failed.reason;
  }
}
