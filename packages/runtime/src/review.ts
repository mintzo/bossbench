import { z } from 'zod';
import type { ReviewFinding, ReviewRevision } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';

const progressValues = ['resolved', 'partial', 'stalled'] as const;
export type ReviewProgress = typeof progressValues[number];

export const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['passed', 'summary', 'guidance', 'repairProgress'],
  properties: {
    passed: { type: 'boolean' }, summary: { type: 'string' },
    repairProgress: { anyOf: [{ type: 'null' }, { type: 'string', enum: progressValues }] },
    guidance: { anyOf: [
      { type: 'null' },
      { type: 'object', additionalProperties: false, required: ['issue', 'impact', 'resolution', 'userRequest', 'repairInstructions'], properties: {
        issue: { type: 'string' }, impact: { type: 'string' }, resolution: { type: 'string', enum: ['agent', 'user'] },
        userRequest: { type: ['string', 'null'] }, repairInstructions: { type: ['string', 'null'] },
      } },
    ] },
  },
};

export const REVIEW_GUIDANCE_PROMPT = `Return {passed:boolean,summary:string,repairProgress:null|"resolved"|"partial"|"stalled",guidance:null|{issue:string,impact:string,resolution:"agent"|"user",userRequest:string|null,repairInstructions:string|null}}. When passing, guidance=null. When failing, write issue as one short, plain-language sentence describing the main observed problem. Write impact as one short sentence explaining what this means for the user. Keep additional findings, evidence, and verification notes in summary and implementation advice in repairInstructions. Use resolution="agent" for implementation defects, missing regression tests, and incomplete plan steps that can be fixed within the existing scope and access. Provide concrete repairInstructions and userRequest=null; do not ask the owner to click Continue or approve routine work. Use resolution="user" only when evidence shows that a specific product decision, information, access, or human-only evidence is missing. userRequest must ask for that exact missing input and explain why the agent cannot proceed; repairInstructions may be null. Distinguish missing evidence from a proven defect. Do not invent manual work or waive verification on your own. Honor explicit user decisions that revise agent-planned checks; pending manual verification alone is not a defect when the user requested it. Still report implementation defects and failures in configured project checks. A user decision does not grant permissions or mean the result was accepted.`;

// Accept older providers and retained fixtures that only return passed/summary.
const reviewOutput = z.object({
  passed: z.boolean(), summary: z.string().trim().min(1),
  repairProgress: z.enum(progressValues).nullish(),
  guidance: z.union([
    z.object({ issue: z.string().trim().min(1), impact: z.string().trim().optional(), resolution: z.literal('agent'), userRequest: z.null(), repairInstructions: z.string().trim().min(1) }).transform(value=>({...value,userRequest:''})),
    z.object({ issue: z.string().trim().min(1), impact: z.string().trim().optional(), resolution: z.literal('user'), userRequest: z.string().trim().min(1), repairInstructions: z.string().trim().min(1).nullable() }).transform(value=>({...value,repairInstructions:value.repairInstructions ?? undefined})),
    z.object({ issue: z.string().trim().min(1), userRequest: z.string().trim().min(1), resolution: z.undefined().optional() }),
  ]).nullable().optional(),
}).refine(value => !value.passed || !value.repairProgress || value.repairProgress === 'resolved', 'A passing review must resolve previous findings.');
export const parseReview = (value: unknown) => reviewOutput.parse(value);

export async function reviewScope(cwd: string, findings: ReviewFinding[], current: ReviewRevision, fullReview: string): Promise<string> {
  const prior = findings.at(-1);
  const instructions = 'Report all related material defects you can verify together, with one set of concrete repair instructions.';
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
    'Set repairProgress to resolved if you verified the earlier defects are fixed. Use partial only if a specific failing behavior now passes and you can identify the narrower remaining defect. Use stalled if an earlier defect persists without verifiable improvement or has returned. Describe that evidence in the summary. A new commit or reworded diagnosis alone does not establish progress.',
    instructions,
    patch === undefined ? `The patch exceeds the inline limit. Inspect git diff ${range} by affected path.` : `Repair patch for ${range} (source data):\n${patch || '(no file changes)'}`,
  ].join('\n');
}

export function reviewStalled(findings: ReviewFinding[], next: ReviewFinding, progress?: ReviewProgress | null): boolean {
  if (!findings.length) return false;
  if (progress === 'stalled' || findings.some(previous => previous.snapshot === next.snapshot)) return true;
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
