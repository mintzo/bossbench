import { randomUUID } from 'node:crypto';
import type { ActivityEntry, AgentEvent, RunRole, TaskActivity } from '../../contracts/src/index.js';

const clean = (text: string, limit: number) => text.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, limit);
const now = () => new Date().toISOString();
const LIMIT = 60;

/** Bounded, in-memory telemetry. Only configured project commands record output. */
export class ActivityLog {
  private value: TaskActivity = { entries: [] };
  constructor(private changed: () => void) {}
  snapshot(): TaskActivity { return structuredClone(this.value); }
  touch(): void { this.value.lastEventAt = now(); this.changed(); }
  heartbeat(): void { this.value.heartbeatAt = now(); }
  start(label: string, detail?: string, role?: RunRole, kind?: ActivityEntry['kind']): string {
    const id = randomUUID();
    this.update({ id, label, detail, role, kind, source: role ? 'agent' : 'runtime', status: 'running' });
    return id;
  }
  private update(input: Omit<ActivityEntry, 'startedAt' | 'updatedAt'>): void {
    const previous = this.value.entries.find(entry => entry.id === input.id);
    const entry = { ...input, label: clean(input.label, 120), detail: input.detail ? clean(input.detail, 300) : undefined, startedAt: previous?.startedAt ?? now(), updatedAt: now() };
    this.value.entries = [...this.value.entries.filter(item => item.id !== entry.id), entry];
    // Prefer retaining active operations, but bound even malformed provider streams.
    while (this.value.entries.length > LIMIT) {
      const finished = this.value.entries.findIndex(item => item.status !== 'running');
      this.value.entries.splice(finished < 0 ? 0 : finished, 1);
    }
    this.touch();
  }
  event(parentId: string, role: RunRole, event: AgentEvent): void {
    if (!this.value.entries.some(entry => entry.id === parentId && entry.status === 'running')) return;
    if (event.activity) this.update({ ...event.activity, id: `${parentId}/${event.activity.id}`, parentId, source: 'agent', role });
    else this.touch();
  }
  finish(id: string, status: Exclude<ActivityEntry['status'], 'running'>, output?: string): void {
    for (const entry of [...this.value.entries]) {
      if (entry.status === 'running' && (entry.id === id || entry.parentId === id)) {
        // A missing tool completion is not evidence the tool succeeded.
        this.update({ ...entry, output: entry.id === id ? output?.slice(-2400) : undefined, status: entry.id === id ? status : status === 'complete' ? 'interrupted' : status });
      }
    }
  }
  stop(): void {
    for (const entry of [...this.value.entries]) if (entry.status === 'running') this.finish(entry.id, 'interrupted');
  }
}
