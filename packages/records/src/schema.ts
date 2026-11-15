import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ProjectRecord, ResultManifest, Task } from '../../contracts/src/index.js';
import { RepositoryError } from '../../git/src/index.js';
import { validateConversation } from './conversation.js';

export const STATE_REF = 'refs/heads/bossbench/state';
export const identity = { GIT_AUTHOR_NAME: 'Bossbench', GIT_AUTHOR_EMAIL: 'records@bossbench.local', GIT_COMMITTER_NAME: 'Bossbench', GIT_COMMITTER_EMAIL: 'records@bossbench.local' };
export function safeId(id: string): string {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) throw new RepositoryError('INVALID_RECORD', 'Record IDs must be portable path segments.');
  return id;
}
export function oid(value: string): string {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) throw new RepositoryError('INVALID_RECORD', 'A retained Git object needs an exact object ID.');
  return value;
}
export function resultVersions(task: Task): ResultManifest[] {
  return [...new Map([...(task.resultHistory ?? []), ...(task.result ? [task.result] : [])].map(result => [result.id, result])).values()];
}
/** Version 1 remains readable; its saved settings are explicit overrides, never silently changed. */
export function migrateRecord(input: ProjectRecord): ProjectRecord {
  if (![1, 2].includes(input.schemaVersion)) throw new RepositoryError('INVALID_RECORD', 'Unsupported repository record format. Upgrade Bossbench before opening it.');
  const record = structuredClone(input);
  if (record.schemaVersion === 1) {
    record.schemaVersion = 2;
    for (const task of record.tasks) task.configurationMode ??= 'override';
  }
  validate(record);
  return record;
}
export function validate(record: ProjectRecord): void {
  if (![1, 2].includes(record.schemaVersion) || !Number.isSafeInteger(record.revision) || record.revision < 0 || !Array.isArray(record.tasks)) throw new RepositoryError('INVALID_RECORD', 'Unsupported or invalid project record.');
  safeId(record.id);
  if(record.recipe.commandTimeoutMs!==undefined && (!Number.isSafeInteger(record.recipe.commandTimeoutMs) || record.recipe.commandTimeoutMs<60_000 || record.recipe.commandTimeoutMs>2*60*60_000))throw new RepositoryError('INVALID_RECORD','Project command time limits must be between one minute and two hours.');
  if (new Set(record.tasks.map(task => task.id)).size !== record.tasks.length) throw new RepositoryError('INVALID_RECORD', 'Task IDs must be unique.');
  for (const archived of record.archives ?? []) { safeId(archived.id); oid(archived.restoreCommit); if (record.tasks.some(task => task.id === archived.id)) throw new RepositoryError('INVALID_RECORD', 'A task cannot be active and archived.'); }
  validateConversation(record);
  for (const task of record.tasks) {
    safeId(task.id); safeId(task.ticketId);
    if(task.commandTimeoutMs!==undefined && (!Number.isSafeInteger(task.commandTimeoutMs) || task.commandTimeoutMs<=0 || task.commandTimeoutMs>2*60*60_000))throw new RepositoryError('INVALID_RECORD','Task command time limits must be positive and no longer than two hours.');
    if(task.repair) {safeId(task.repair.id);if(!['execution','integration'].includes(task.repair.phase) || typeof task.repair.failure!=='string' || (task.repair.instructions!==undefined && typeof task.repair.instructions!=='string') || (task.repair.automatic!==undefined && typeof task.repair.automatic!=='boolean'))throw new RepositoryError('INVALID_RECORD','Task repair requests must retain their phase and failure details.');}
    if(task.repair?.setup!==undefined && (!task.repair.setup || typeof task.repair.setup.refreshNpmLockfile!=='boolean'))throw new RepositoryError('INVALID_RECORD','Setup repair must retain its lockfile refresh choice.');
    if(task.automaticRepair && (!['execution','integration'].includes(task.automaticRepair.phase) || !Number.isSafeInteger(task.automaticRepair.attempts) || task.automaticRepair.attempts<1 || task.automaticRepair.attempts>2 || !/^[a-f0-9]{64}$/.test(task.automaticRepair.lastFailure) || (task.automaticRepair.stopped!==undefined && !['limit','stalled'].includes(task.automaticRepair.stopped))))throw new RepositoryError('INVALID_RECORD','Automatic repair must retain its bounded attempt count and failure fingerprint.');
    const history = task.resultHistory ?? [];
    if (new Set(history.map(result => result.id)).size !== history.length) throw new RepositoryError('INVALID_RECORD', 'Historical result IDs must be unique.');
    const saved = history.find(result => result.id === task.result?.id);
    if (saved && task.result) {
      const clean = (result:ResultManifest) => { const copy=JSON.parse(JSON.stringify(result)); delete copy.preview; return copy; };
      if (!isDeepStrictEqual(clean(saved),clean(task.result))) throw new RepositoryError('RESULT_IMMUTABLE','The current result must agree with its retained immutable revision.');
    }
    for (const result of resultVersions(task)) {
      safeId(result.id);
      for (const artifact of result.artifacts) {
        if (!artifact.path.startsWith(`.boss/tasks/${task.id}/artifacts/`) || path.posix.isAbsolute(artifact.path) || artifact.path.includes('\\') || artifact.path.split('/').some(part => part === '..' || part === '.')) throw new RepositoryError('INVALID_RECORD', 'Artifact references must be portable paths owned by their task.');
        if (!/^[a-f0-9]{64}$/.test(artifact.sha256) || !Number.isSafeInteger(artifact.size) || artifact.size < 0) throw new RepositoryError('INVALID_RECORD', 'Artifact hash and size must describe retained bytes.');
        if (artifact.objectId) oid(artifact.objectId);
      }
    }
  }
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (/^(?:apiKey|accessToken|refreshToken|password|credentials|authorization)$/i.test(key)) throw new RepositoryError('PRIVATE_RECORD', 'Credentials must remain outside repository records.');
      visit(child);
    }
  };
  visit(record);
}
export function portableRecord(input: ProjectRecord): ProjectRecord {
  const record = migrateRecord(JSON.parse(JSON.stringify(input)) as ProjectRecord);
  if (!record.archives?.length) delete record.archives;
  for (const task of record.tasks) for (const result of [...(task.resultHistory ?? []), ...(task.result ? [task.result] : [])]) if (result.preview) delete result.preview.url;
  return record;
}
