import type { AppCommand, AgentConfig } from '../../../packages/contracts/src/index';

export function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}

export function isSameOriginNavigation(value: string, expected: string): boolean {
  try { return isLoopbackUrl(value) && new URL(value).origin === new URL(expected).origin; }
  catch { return false; }
}

function text(value: unknown, max = 32_000): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}
function config(value: unknown): value is AgentConfig {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return ['fake', 'codex', 'claude'].includes(String(v.provider)) &&
    (v.model === undefined || text(v.model, 200)) && (v.effort === undefined || text(v.effort, 100));
}
function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 100 && value.every(item => text(item, 200) && item.trim() === item && item.trim().length > 0) && new Set(value).size === value.length;
}
function limit(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 32;
}

/** Validate the narrow desktop command surface before it reaches the runtime. */
export function validateCommand(value: unknown): asserts value is AppCommand {
  if (!value || typeof value !== 'object') throw new Error('Invalid application command.');
  const v = value as Record<string, unknown>;
  if (!text(v.commandId, 200) || !text(v.type, 100)) throw new Error('Invalid command identity.');
  if (v.type === 'createSample') {
    if (!config({ provider: v.provider })) throw new Error('Choose a supported provider.');
    return;
  }
  if (v.type === 'connectProject') {
    if (!text(v.path, 4096) || !config({ provider: v.provider }) || (v.name !== undefined && !text(v.name, 200)))
      throw new Error('Invalid project connection.');
    if (v.recipe !== undefined) {
      if (!v.recipe || typeof v.recipe !== 'object') throw new Error('Invalid project recipe.');
      const r = v.recipe as Record<string, unknown>;
      const valid = (c: unknown) => !!c && typeof c === 'object' && text((c as any).command, 4096) &&
        Array.isArray((c as any).args) && (c as any).args.every((a: unknown) => typeof a === 'string' && a.length <= 8192);
      if (!Array.isArray(r.check) || !r.check.every(valid) ||
        (r.prepare !== undefined && (!Array.isArray(r.prepare) || !r.prepare.every(valid))) ||
        (r.preview !== undefined && !valid(r.preview))) throw new Error('Invalid project recipe.');
    }
    return;
  }
  if (!text(v.projectId, 200)) throw new Error('Missing project.');
  if (v.type === 'updateDefaults') {
    if (!config(v.configuration)) throw new Error('Invalid agent configuration.');
    return;
  }
  if (v.type === 'updateScheduling') {
    const limits = v.providerLimits;
    if (!limit(v.projectLimit) || !limit(v.globalLimit) || !limits || typeof limits !== 'object' || Array.isArray(limits) ||
      !Object.entries(limits).every(([provider, value]) => ['fake', 'codex', 'claude'].includes(provider) && limit(value)))
      throw new Error('Concurrency limits must be whole numbers between 1 and 32 for supported agents.');
    return;
  }
  if (v.type === 'createTask') {
    if (!text(v.description) || typeof v.start !== 'boolean' ||
      (v.configuration !== undefined && !config(v.configuration)) ||
      (v.dependsOn !== undefined && !stringList(v.dependsOn)) ||
      (v.resources !== undefined && !stringList(v.resources))) throw new Error('Invalid task or scheduling choices.');
    return;
  }
  if (!text(v.taskId, 200)) throw new Error('Missing task.');
  if (v.type === 'updateTaskScheduling') {
    if (!stringList(v.dependsOn) || !stringList(v.resources) || v.dependsOn.includes(v.taskId))
      throw new Error('Choose unique dependencies and resource keys. A task cannot depend on itself.');
    return;
  }
  if (['startTask', 'retryTask', 'cancelTask'].includes(v.type)) return;
  if (v.type === 'complete' || v.type === 'approve') {
    if (!text(v.resultId, 200)) throw new Error('Choose a stable result first.');
    return;
  }
  if (v.type === 'answer') {
    if (!text(v.interventionId, 200) || !text(v.answer)) throw new Error('An answer is required.');
    return;
  }
  if (v.type === 'requestChanges' && text(v.feedback)) return;
  throw new Error('Unsupported application command.');
}
