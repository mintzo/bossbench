import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { startProviderProcess, type ManagedProviderProcess } from '../../processes/src/index.js';

/** SDK spawning is synchronous; buffer its protocol until the durable launch receipt exists. */
export class ClaudeProcess extends EventEmitter implements SpawnedProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private launched: Promise<ManagedProviderProcess>;
  private stopping?: Promise<void>;
  constructor(options: SpawnOptions, resourceEnv: Record<string, string>, writableRoots: string[], stderr: (text: string) => void) {
    super();
    this.stdin.on('error', () => {});
    this.launched = startProviderProcess({ command: options.command, args: options.args, cwd: options.cwd, env: options.env, resourceEnv, writableRoots, preserveNativeCache: true });
    void this.launched.then(owned => {
      owned.child.stdin.on('error', () => {});
      this.stdin.pipe(owned.child.stdin); owned.child.stdout.pipe(this.stdout);
      owned.child.stderr.on('data', data => stderr(String(data)));
      owned.child.on('error', error => this.emit('error', error));
      owned.child.once('exit', (code, signal) => { this.exitCode = code; this.signalCode = signal; this.emit('exit', code, signal); });
      if (options.signal.aborted || this.killed) void this.stop().catch(() => {});
    }, error => { this.exitCode = 1; this.stdout.end(); this.emit('error', error); this.emit('exit', 1, null); });
    options.signal.addEventListener('abort', () => { void this.stop().catch(() => {}); }, { once: true });
  }
  kill(_signal: NodeJS.Signals = 'SIGTERM'): boolean { this.killed = true; void this.stop().catch(() => {}); return true; }
  stop(): Promise<void> {
    this.killed = true;
    return this.stopping ??= this.launched.then(owned => owned.stop());
  }
}
