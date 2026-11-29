import { z } from 'zod';
import type { ReviewFinding, ReviewRevision } from '../../contracts/src/index.js';
import { reviewItemSchema } from '../../contracts/src/review.js';
import { git } from '../../git/src/index.js';

import { SUGGESTED_ANSWERS_PROMPT, SUGGESTED_ANSWERS_SCHEMA, suggestedAnswers } from './recovery.js';

const progressValues = ['resolved', 'partial', 'stalled'] as const;
export type ReviewProgress = typeof progressValues[number];

export const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['passed', 'summary', 'guidance', 'repairProgress', 'findings', 'verifiedCriteria'],
  properties: {
    passed: { type: 'boolean' }, summary: { type: 'string' },
    verifiedCriteria: { type: 'array', items: {type:'object', additionalProperties:false, required:['criterion','evidence'],
      properties:{criterion:{type:'integer'},evidence:{type:'string'}}} },
    findings: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['id','criterion','status','issue','example'],
      properties: { id: {type:'string'}, criterion: {type:'integer'}, status: {type:'string',enum:['new','partial','stalled','resolved']}, issue:{type:'string'},example:{type:'string'} },
    } },
    repairProgress: { anyOf: [{ type: 'null' }, { type: 'string', enum: progressValues }] },
    guidance: { anyOf: [
      { type: 'null' },
      { type: 'object', additionalProperties: false, required: ['issue', 'impact', 'resolution', 'userRequest', 'repairInstructions', 'suggestedAnswers'], properties: {
        issue: { type: 'string' }, impact: { type: 'string' }, resolution: { type: 'string', enum: ['agent', 'user'] },
        suggestedAnswers: SUGGESTED_ANSWERS_SCHEMA, userRequest: { type: ['string', 'null'] }, repairInstructions: { type: ['string', 'null'] },
      } },
    ] },
  },
};

export const REVIEW_GUIDANCE_PROMPT = `Return {passed:boolean,summary:string,findings:Array<{id:string,criterion:number,status:"new"|"partial"|"stalled"|"resolved",issue:string,example:string}>,repairProgress:null|"resolved"|"partial"|"stalled",guidance:null|{issue:string,impact:string,resolution:"agent"|"user",userRequest:string|null,repairInstructions:string|null,suggestedAnswers:string[]}}. Also return verifiedCriteria as an array of {criterion,evidence}. Use one-based indices into the saved acceptance criteria and a short specific observation or measurement from this revision for each criterion you verified. Leave subjective or unverified criteria out. When passing, guidance=null. When failing, write issue as one short, plain-language sentence describing the main observed problem. Write impact as one short sentence explaining what this means for the user. Keep additional findings, evidence, and verification notes in summary and implementation advice in repairInstructions. Use resolution="agent" for implementation defects, missing regression tests, and incomplete plan steps that can be fixed within the existing scope and access. Provide concrete repairInstructions and userRequest=null; do not ask the owner to click Continue or approve routine work. Use resolution="user" only when evidence shows that a specific product decision, information, access, or human-only evidence is missing. userRequest must ask for that exact missing input and explain why the agent cannot proceed; repairInstructions may be null. Distinguish missing evidence from a proven defect. Do not invent manual work or waive verification on your own. Honor explicit user decisions that revise agent-planned checks; pending manual verification alone is not a defect when the user requested it. Still report implementation defects and failures in configured project checks. A user decision does not grant permissions or mean the result was accepted. ${SUGGESTED_ANSWERS_PROMPT} For an agent-fixable review with multiple defects, you may suggest distinct repair priorities (for example, which behavior to fix first) for use only if automatic repair stalls. These suggestions never pause an automatic repair.`;

// Accept older providers and retained fixtures that only return passed/summary.
const reviewOutput = z.object({
  passed: z.boolean(), summary: z.string().trim().min(1),
  findings: z.array(reviewItemSchema).optional(),
  verifiedCriteria: z.array(z.object({criterion:z.number().int().positive(), evidence:z.string().trim().min(1).max(1000)})).max(100).optional(),
  repairProgress: z.enum(progressValues).nullish(),
  guidance: z.union([
    z.object({ issue: z.string().trim().min(1), impact: z.string().trim().optional(), resolution: z.literal('agent'), suggestedAnswers, userRequest: z.null(), repairInstructions: z.string().trim().min(1) }).transform(value=>({...value,userRequest:''})),
    z.object({ issue: z.string().trim().min(1), impact: z.string().trim().optional(), resolution: z.literal('user'), suggestedAnswers, userRequest: z.string().trim().min(1), repairInstructions: z.string().trim().min(1).nullable() }).transform(value=>({...value,repairInstructions:value.repairInstructions ?? undefined})),
    z.object({ issue: z.string().trim().min(1), userRequest: z.string().trim().min(1), resolution: z.undefined().optional() }),
  ]).nullable().optional(),
}).refine(value => !value.passed || !value.repairProgress || value.repairProgress === 'resolved', 'A passing review must resolve previous findings.');
export function parseReview(value: unknown, previous: ReviewFinding[] = [], criterionCount?: number) {
  const result = reviewOutput.parse(value);
  const verified = result.verifiedCriteria ?? [];
  if (new Set(verified.map(item => item.criterion)).size !== verified.length ||
      verified.some(item => criterionCount !== undefined && item.criterion > criterionCount))
    throw new Error('Verified criteria must reference unique items in the saved plan.');
  const open = previous.at(-1)?.items?.filter(item => item.status !== 'resolved') ?? [];
  // Old providers and saved reviews did not track individual findings. Once a
  // review starts tracking them, a later pass must account for each open ID.
  if (!result.findings && !open.length) return result;
  const items = result.findings ?? [];
  const known = new Map(previous.flatMap(round => round.items ?? []).map(item => [item.id, item]));
  const ids = new Set<string>();
  for (const item of items) {
    const prior = known.get(item.id);
    if (ids.has(item.id) || (criterionCount !== undefined && item.criterion > criterionCount))
      throw new Error('Review findings need unique IDs and a criterion from the saved plan.');
    if (prior ? item.status === 'new' || item.criterion !== prior.criterion : item.status !== 'new')
      throw new Error(`Review finding ${item.id} must retain its ID and criterion across repairs.`);
    ids.add(item.id);
  }
  if (open.some(item => !ids.has(item.id))) throw new Error('Review omitted a previously open finding. Close or update it explicitly.');
  const hasBlocker = items.some(item => item.status !== 'resolved');
  if ((result.passed && hasBlocker) || (!result.passed && result.guidance?.resolution === 'agent' && !hasBlocker))
    throw new Error('Review outcome disagrees with its blocking findings.');
  return result;
}

function partialCriteria(round?: ReviewFinding) {
  return new Set(round?.items?.filter(item => item.status === 'partial').map(item => item.criterion));
}

/** Only consecutive partial reviews of the same criterion consume its checkpoint. */
export function reviewCheckpoint(previous: ReviewFinding[], next: ReviewFinding) {
  const last = previous.at(-1);
  const priorPartial = partialCriteria(last);
  const criteria = [...partialCriteria(next)].filter(criterion =>
    priorPartial.has(criterion) && !last?.reassessment?.criteria.includes(criterion));
  const exhausted = criteria.some(criterion => {
    for (let i = previous.length - 1; i >= 0 && partialCriteria(previous[i]).has(criterion); i--)
      if (previous[i]?.reassessment?.status === 'repair' && previous[i]?.reassessment?.criteria.includes(criterion)) return true;
    return false;
  });
  return { criteria, exhausted };
}

export function reviewRepairInstructions(previous: ReviewFinding[], next: ReviewFinding) {
  const open = next.items?.filter(item => item.status !== 'resolved') ?? [];
  const ids = new Set(open.map(item => item.id));
  const revised = previous.filter(round => round.reassessment?.status === 'repair' &&
    round.items?.some(item => ids.has(item.id) && round.reassessment!.criteria.includes(item.criterion)));
  return [
    next.instructions,
    ...open.map(item => `[${item.id}] ${item.issue} — ${item.example}`),
    ...revised.map(({reassessment}) => `Boss approach: ${reassessment!.instructions}\nCompletion test: ${reassessment!.completionTest}`),
  ].join('\n');
}

export async function reviewScope(cwd: string, findings: ReviewFinding[], current: ReviewRevision, fullReview: string): Promise<string> {
  const prior = findings.at(-1);
  const instructions = 'Return a findings array. Report each material blocker separately. Give each new finding a short unique portable ID, its one-based acceptance criterion number (0 for a task-wide requirement), status=new, the observed issue and a concrete failing example with expected and actual behavior. On every follow-up, explicitly update or resolve every previously open ID, keeping its ID and criterion even if the wording or example changes. For partial progress identify what now passes and the remaining failing example. Report regressions separately. On resolution give the verified passing example. Optional hardening belongs in the summary and does not block acceptance.';
  if (!prior || prior.baseCommit !== current.baseCommit) return `${fullReview}\n${instructions} Return repairProgress=null for this full review.`;
  const applicationRange = `${prior.sourceCommit}..${current.sourceCommit}`;
  const snapshotRange = `${prior.reviewSourceCommit}..${current.reviewSourceCommit}`;
  const range = prior.sourceCommit !== current.sourceCommit ? applicationRange : snapshotRange;
  const patch = await git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', range, '--'], { maxBuffer: 24 * 1024 }).catch(error => {
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return undefined;
    throw error;
  });
  return [
    'Follow-up review. Verify the prior findings against the current result and the supplied checks. Focus on the repair diff, its regressions, and affected acceptance criteria. Check changed handoff files against the actual application behavior. Expand inspection when an interaction or a user decision affects other acceptance criteria.',
    `Application repair diff: git diff ${applicationRange}`,
    `Review snapshot changes: git diff ${snapshotRange}. Isolate current handoff files with git diff ${current.sourceCommit}..${current.reviewSourceCommit}.`,
    'The previousFindings list in the task context contains the prior diagnoses and requested fixes, oldest first.',
    'Verify any Boss completion test recorded in the reassessment against the current result. When earlier rounds have no finding IDs, assign new IDs to their remaining blockers on this first structured review.',
    'Set repairProgress to resolved if you verified the earlier defects are fixed. Use partial only if a specific failing behavior now passes and you can identify the narrower remaining defect. Use stalled if an earlier defect persists without verifiable improvement or has returned. Describe that evidence in the summary. A new commit or reworded diagnosis alone does not establish progress.',
    instructions,
    patch === undefined ? `The patch exceeds the inline limit. Inspect git diff ${range} by affected path.` : `Repair patch for ${range} (source data):\n${patch || '(no file changes)'}`,
  ].join('\n');
}

export function reviewStalled(findings: ReviewFinding[], next: ReviewFinding, progress?: ReviewProgress | null): boolean {
  if (!findings.length) return false;
  if (progress === 'stalled' || findings.some(previous => previous.snapshot === next.snapshot)) return true;
  if (next.items) return next.items.some(item => item.status === 'stalled' ||
    (item.status === 'partial' && findings.some(round => round.items?.some(prior => prior.id === item.id && prior.status === 'resolved'))));
  const normalized = (text: string) => text.toLowerCase().replace(/[\s\p{P}]+/gu, ' ').trim();
  const issue = normalized(next.issue);
  const instructions = normalized(next.instructions);
  const sameIssue = findings.filter(previous => normalized(previous.issue) === issue);
  if (!sameIssue.length) return !progress && findings.some(previous => normalized(previous.instructions) === instructions);
  // Partial progress can leave the same symptom. The remaining fix must be
  // different from the approaches already attempted for that symptom.
  return progress !== 'partial' || normalized(findings.at(-1)!.issue) !== issue ||
    sameIssue.some(previous => normalized(previous.instructions) === instructions);
}
