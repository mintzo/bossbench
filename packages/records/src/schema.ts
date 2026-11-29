import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { DeferredReview, ReviewFinding, ProjectRecord, ResultManifest, Task } from '../../contracts/src/index.js';
import { AUTOMATIC_REPAIR_LIMIT, REASSESSED_REPAIR_LIMIT } from '../../contracts/src/index.js';
import { RepositoryError } from '../../git/src/index.js';
import { presentationSchema } from '../../contracts/src/presentation.js';
import { projectAgentOverridesSchema } from '../../contracts/src/agent-schema.js';
import { reviewItemSchema } from '../../contracts/src/review.js';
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
  if (record.requirements !== undefined && (typeof record.requirements !== 'string' || record.requirements.length > 20_000)) throw new RepositoryError('INVALID_RECORD', 'Project requirements must be bounded text.');
  if (record.agentOverrides !== undefined && !projectAgentOverridesSchema.safeParse(record.agentOverrides).success) throw new RepositoryError('INVALID_RECORD', 'Invalid project agent overrides.');
  if(record.recipe.commandTimeoutMs!==undefined && (!Number.isSafeInteger(record.recipe.commandTimeoutMs) || record.recipe.commandTimeoutMs<60_000 || record.recipe.commandTimeoutMs>2*60*60_000))throw new RepositoryError('INVALID_RECORD','Project command time limits must be between one minute and two hours.');
  if (new Set(record.tasks.map(task => task.id)).size !== record.tasks.length) throw new RepositoryError('INVALID_RECORD', 'Task IDs must be unique.');
  for (const archived of record.archives ?? []) {
    safeId(archived.id);
    oid(archived.restoreCommit);
    if (record.tasks.some(task => task.id === archived.id)) throw new RepositoryError('INVALID_RECORD', 'A task cannot be active and archived.');
    if (archived.answers !== undefined && (!Array.isArray(archived.answers) || archived.answers.some(answer => !answer || typeof answer.question !== 'string' || typeof answer.answer !== 'string'))) throw new RepositoryError('INVALID_RECORD', 'Archived decisions must retain their question and answer.');
  }
  validateConversation(record);
  for (const task of record.tasks) {
    safeId(task.id); safeId(task.ticketId);
    if(task.commandTimeoutMs!==undefined && (!Number.isSafeInteger(task.commandTimeoutMs) || task.commandTimeoutMs<=0 || task.commandTimeoutMs>2*60*60_000))throw new RepositoryError('INVALID_RECORD','Task command time limits must be positive and no longer than two hours.');
    if(task.repair) {safeId(task.repair.id);if(!['execution','integration'].includes(task.repair.phase) || typeof task.repair.failure!=='string' || (task.repair.instructions!==undefined && typeof task.repair.instructions!=='string') || (task.repair.automatic!==undefined && typeof task.repair.automatic!=='boolean'))throw new RepositoryError('INVALID_RECORD','Task repair requests must retain their phase and failure details.');}
    if(task.repair?.setup!==undefined && (!task.repair.setup || typeof task.repair.setup.refreshNpmLockfile!=='boolean'))throw new RepositoryError('INVALID_RECORD','Setup repair must retain its lockfile refresh choice.');
    if (task.repair?.review !== undefined) oid(task.repair.review?.applicationCommit);
    if(task.repair?.reviewIssue!==undefined && (typeof task.repair.reviewIssue!=='string' || !task.repair.reviewIssue.trim()))throw new RepositoryError('INVALID_RECORD','Review repairs need a finding.');
    if(task.intervention?.recovery?.reviewFinding) validateReviewFinding(task.intervention.recovery.reviewFinding);
    if(task.automaticRepair) validateAutomaticRepair(task.automaticRepair);
    const history = task.resultHistory ?? [];
    if (new Set(history.map(result => result.id)).size !== history.length) throw new RepositoryError('INVALID_RECORD', 'Historical result IDs must be unique.');
    const saved = history.find(result => result.id === task.result?.id);
    if (saved && task.result) {
      const clean = (result:ResultManifest) => { const copy=JSON.parse(JSON.stringify(result)); delete copy.preview; return copy; };
      if (!isDeepStrictEqual(clean(saved),clean(task.result))) throw new RepositoryError('RESULT_IMMUTABLE','The current result must agree with its retained immutable revision.');
    }
    for (const result of resultVersions(task)) {
      safeId(result.id);
      if (result.deferredReview) {
        validateDeferredReview(result.deferredReview);
        const {finding} = result.deferredReview;
        if (finding.sourceCommit !== result.sourceCommit || finding.baseCommit !== result.baseCommit || finding.reviewSourceCommit !== (result.reviewSourceCommit ?? result.sourceCommit))
          throw new RepositoryError('INVALID_RECORD','Deferred findings must belong to the reviewed revision.');
      }
      if (result.reviewSourceCommit) oid(result.reviewSourceCommit);
      if (result.acceptance !== undefined && (!Array.isArray(result.acceptance) || result.acceptance.some(item =>
        !item || typeof item.criterion !== 'string' || (item.evidence !== undefined && typeof item.evidence !== 'string'))))
        throw new RepositoryError('INVALID_RECORD', 'Invalid revision acceptance criteria.');
      if (result.presentation) {
        const parsed = presentationSchema.safeParse(result.presentation);
        if (!parsed.success || parsed.data.artifacts.some(item => !result.artifacts.some(artifact => artifact.path === item.path))) throw new RepositoryError('INVALID_RECORD', 'Result presentation must reference its own retained artifacts and a local preview.');
      }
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
function validateReviewFinding(finding: ReviewFinding): void {
  if(!finding || typeof finding.issue!=='string' || !finding.issue.trim() || typeof finding.instructions!=='string' || !finding.instructions.trim() || !/^[a-f0-9]{64}$/.test(finding.snapshot))throw new RepositoryError('INVALID_RECORD','Review findings need a diagnosis, guidance and a revision fingerprint.');
  oid(finding.baseCommit);oid(finding.sourceCommit);oid(finding.reviewSourceCommit);
  if (finding.items !== undefined && (!Array.isArray(finding.items) || finding.items.some(item => !reviewItemSchema.safeParse(item).success) ||
    new Set(finding.items.map(item => item.id)).size !== finding.items.length))
    throw new RepositoryError('INVALID_RECORD','Review items need distinct IDs, a criterion and a verification example.');
  const assessment = finding.reassessment;
  if (assessment) {
    const partial = new Set(finding.items?.filter(item => item.status === 'partial').map(item => item.criterion));
    if (!Array.isArray(assessment.criteria) || !assessment.criteria.length || assessment.criteria.some(criterion => !partial.has(criterion)) ||
        !['pending','running','repair','needs-input','stop'].includes(assessment.status) ||
        (['repair','needs-input','stop'].includes(assessment.status) && !assessment.summary?.trim()) ||
        (assessment.status === 'repair' && (!assessment.completionTest?.trim() || !assessment.instructions?.trim())) ||
        (assessment.status === 'needs-input' && !assessment.question?.trim()))
      throw new RepositoryError('INVALID_RECORD','A review reassessment must retain its criteria, decision and authorized completion test.');
  }
}
function validateDeferredReview(deferred: DeferredReview) {
  validateReviewFinding(deferred.finding);
  if (typeof deferred.report !== 'string' || !deferred.report.trim())
    throw new RepositoryError('INVALID_RECORD','A deferred review must retain the failed review report.');
}
function validateAutomaticRepair(state:NonNullable<Task['automaticRepair']>):void {
  const invalid=()=>{throw new RepositoryError('INVALID_RECORD','Automatic repair must retain its bounded budgets and reassessment.');};
  const budget=(value:{attempts:number;lastFailure:string;stopped?:string},min:number,max:number)=>Number.isSafeInteger(value.attempts) && value.attempts>=min && value.attempts<=max && /^[a-f0-9]{64}$/.test(value.lastFailure) && (value.stopped===undefined || ['limit','stalled'].includes(value.stopped));
  if (state.deferredReview) validateDeferredReview(state.deferredReview);
  const assessment=state.reassessment;
  if(!['execution','integration'].includes(state.phase) || (state.kind!==undefined && !['setup','verification','review'].includes(state.kind)) ||
    !budget(state,state.kind?0:1,assessment?.status==='repair'?REASSESSED_REPAIR_LIMIT:AUTOMATIC_REPAIR_LIMIT))invalid();
  if(state.setup && (!state.kind || !budget(state.setup,1,AUTOMATIC_REPAIR_LIMIT)))invalid();
  if(state.kind==='setup' && !state.setup)invalid();
  if(state.kind==='review' && !state.review)invalid();
  if(state.review) {
    const {findings,stalled,exhausted}=state.review;
    if(!Array.isArray(findings) || !findings.length || (stalled!==undefined && typeof stalled!=='boolean') || (exhausted!==undefined && typeof exhausted!=='boolean'))invalid();
    findings.forEach(validateReviewFinding);
  }
  if(assessment) {
    if(!state.kind || !['pending','running','repair','needs-input','stop'].includes(assessment.status))invalid();
    for(const field of ['summary','instructions','question'] as const)if(assessment[field]!==undefined && (typeof assessment[field]!=='string' || !assessment[field]!.trim()))invalid();
    if(['pending','running','needs-input','stop'].includes(assessment.status) && state.attempts!==AUTOMATIC_REPAIR_LIMIT)invalid();
    if(assessment.status==='repair' && (state.attempts<=AUTOMATIC_REPAIR_LIMIT || !assessment.summary || !assessment.instructions || assessment.question))invalid();
    if(assessment.status==='needs-input' && (!assessment.summary || !assessment.question))invalid();
    if(assessment.status==='stop' && (!assessment.summary || assessment.question || assessment.instructions))invalid();
  }
}
export function portableRecord(input: ProjectRecord): ProjectRecord {
  const record = migrateRecord(JSON.parse(JSON.stringify(input)) as ProjectRecord);
  if (!record.archives?.length) delete record.archives;
  for (const task of record.tasks) for (const result of [...(task.resultHistory ?? []), ...(task.result ? [task.result] : [])]) if (result.preview) delete result.preview.url;
  return record;
}
