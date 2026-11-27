import { reviewReferenceSchema } from '../../../packages/contracts/src/presentation';
import type { AppCommand } from '../../../packages/contracts/src/index';
import { MAX_COMMAND_TIMEOUT_MS, MAX_PROJECT_NAME_LENGTH } from '../../../packages/contracts/src/index';
import { agentConfigurationSchema, projectAgentOverridesSchema } from '../../../packages/contracts/src/agent-schema';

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

function text(value: unknown, max = 20_000): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}
const bossId = (value: unknown) => text(value, 200) && /^[A-Za-z0-9_-]+$/.test(value);
const config = (value: unknown) => agentConfigurationSchema.safeParse(value).success;
function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 100 && value.every(item => text(item, 200) && item.trim() === item && item.trim().length > 0) && new Set(value).size === value.length;
}
function limit(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 32;
}
function recipe(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  const command = (c: unknown) => !!c && typeof c === 'object' && text((c as any).command, 4096) && Array.isArray((c as any).args) && (c as any).args.length <= 200 && (c as any).args.every((arg: unknown) => typeof arg === 'string' && arg.length <= 8192);
  const commands = (v: unknown) => Array.isArray(v) && v.length <= 100 && v.every(command);
  return (r.commandTimeoutMs === undefined || (typeof r.commandTimeoutMs === 'number' && Number.isSafeInteger(r.commandTimeoutMs) && r.commandTimeoutMs >= 60_000 && r.commandTimeoutMs <= MAX_COMMAND_TIMEOUT_MS)) &&
    commands(r.check) && (r.prepare === undefined || commands(r.prepare)) && (r.capture === undefined || commands(r.capture)) &&
    (r.browserCheck === undefined || (commands(r.browserCheck) && (!(r.browserCheck as unknown[]).length || command(r.preview)))) &&
    (r.preview === undefined || command(r.preview)) && (r.inspection === undefined || (typeof r.inspection === 'string' && r.inspection.length <= 20000)) &&
    (r.artifacts === undefined || (Array.isArray(r.artifacts) && r.artifacts.length <= 100 && r.artifacts.every(isSafeArtifactPath)));
}
export function isSafeArtifactPath(value: unknown): value is string {
  return text(value, 4096) && !value.startsWith('/') && !value.includes('\\') && !value.includes('\0') && !value.split('/').some(part => part === '..' || part === '.' || part === '') && !/^[a-z]:/i.test(value);
}

/** Validate the narrow desktop command surface before it reaches the runtime. */
export function validateCommand(value: unknown): asserts value is AppCommand {
  if (!value || typeof value !== 'object') throw new Error('Invalid application command.');
  const v = value as Record<string, unknown>;
  if (!text(v.commandId, 200) || !text(v.type, 100)) throw new Error('Invalid command identity.');
  if (v.type === 'refreshProviders') return;
  if (v.type === 'createSample') {
    if (!config({ provider: v.provider })) throw new Error('Choose a supported provider.');
    return;
  }
  if (v.type === 'connectProject') {
    if (!text(v.path, 4096) || !config({ provider: v.provider }) || (v.name !== undefined && !text(v.name, 200)))
      throw new Error('Invalid project connection.');
    if (v.recipe !== undefined && !recipe(v.recipe)) throw new Error('Invalid project recipe.');
    return;
  }
  if (!text(v.projectId, 200)) throw new Error('Missing project.');
  if (v.type === 'reorderProject') {
    if ((v.beforeProjectId !== null && !text(v.beforeProjectId, 200)) || v.beforeProjectId === v.projectId)
      throw new Error('Choose another project or the end of the list.');
    return;
  }
  if (v.type === 'renameProject') {
    const name = typeof v.name === 'string' ? v.name.trim() : '';
    if (!text(name, MAX_PROJECT_NAME_LENGTH) || /[\r\n\0]/.test(name))
      throw new Error(`Enter a project name on one line, up to ${MAX_PROJECT_NAME_LENGTH} characters.`);
    return;
  }
  if (v.type === 'openBossConversation') {
    if (!bossId(v.conversationId) || !['project','task','decision'].includes(String(v.kind)) ||
        (v.kind === 'project' ? v.taskId !== undefined : !bossId(v.taskId)) ||
        (v.kind === 'decision' ? !bossId(v.interventionId) : v.interventionId !== undefined)) throw new Error('Choose a valid conversation context.');
    return;
  }
  if (v.type === 'reviewBossActions') {
    if (!bossId(v.turnId) || typeof v.approve !== 'boolean') throw new Error('Choose a pending Boss proposal.');
    return;
  }
  if (v.type === 'undoBossAction') {
    if (!bossId(v.eventId)) throw new Error('Choose a completed Boss action.');
    return;
  }
  if (v.type === 'sendBossMessage') {
    if (v.review !== undefined && !reviewReferenceSchema.safeParse(v.review).success) throw new Error('Invalid review reference.');
    if (v.conversationId !== undefined && !bossId(v.conversationId)) throw new Error('Choose a valid conversation.');
    if (!text(v.message, 20_000) || !v.message.trim()) throw new Error('Write a message of up to 20,000 characters.');
    return;
  }
  if (v.type === 'retryBossMessage' || v.type === 'cancelBossMessage') {
    if (!text(v.turnId, 200) || !v.turnId.trim()) throw new Error('Choose a conversation reply.');
    return;
  }
  if (v.type === 'updateRecipe') { if (!recipe(v.recipe)) throw new Error('Invalid project recipe.'); return; }
  if (v.type === 'updateDefaults') {
    if (!config(v.configuration)) throw new Error('Invalid agent configuration.');
    if (v.agentOverrides !== undefined && !projectAgentOverridesSchema.safeParse(v.agentOverrides).success) throw new Error('Invalid project agent overrides.');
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
  if (v.type === 'updateTaskConfiguration') { if (v.configuration !== undefined && !config(v.configuration)) throw new Error('Invalid task agent configuration.'); return; }
  if (['prepareCombinedResult', 'archiveTask', 'restoreTask'].includes(v.type)) return;
  if (v.type === 'updateTaskScheduling') {
    if (!stringList(v.dependsOn) || !stringList(v.resources) || v.dependsOn.includes(v.taskId))
      throw new Error('Choose unique dependencies and resource keys. A task cannot depend on itself.');
    return;
  }
  if (['startTask', 'retryTask', 'cancelTask', 'moveToBacklog'].includes(v.type)) return;
  if (v.type === 'resolveRecovery') {
    if (!text(v.interventionId, 200) || !v.interventionId.trim() ||
      !['repair', 'extend-timeout', 'resume'].includes(String(v.action)) || typeof v.action !== 'string' ||
      (v.instructions !== undefined && (typeof v.instructions !== 'string' || v.instructions.length > 20_000)) ||
      Object.keys(v).some(key => !['type', 'commandId', 'projectId', 'taskId', 'interventionId', 'action', 'instructions'].includes(key)))
      throw new Error('Choose a valid recovery action and provide at most 20,000 characters of guidance.');
    return;
  }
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
