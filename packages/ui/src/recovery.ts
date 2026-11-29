import type { RecoveryAction, Task, TaskRecovery } from '../../contracts/src/index';
import { AUTOMATIC_REPAIR_LIMIT, REASSESSED_REPAIR_LIMIT } from '../../contracts/src/index';
import { activeReassessment, type ReviewItem } from '../../contracts/src/review';

export function reassessingRepair(task:Task):boolean {
  return !!task.repair?.automatic && ['pending','running'].includes(activeReassessment(task)?.status ?? '');
}
export function repairProgress(task:Task):string {
  if(reassessingRepair(task))return 'Boss is reviewing the failed attempts and choosing the next step. Your existing work is preserved.';
  if(task.repair?.reviewIssue)return task.repair.reviewIssue;
  const state=task.automaticRepair;
  const attempts=task.repair?.setup?state?.setup?.attempts ?? state?.attempts:state?.attempts;
  const limit=!task.repair?.setup && state?.reassessment?.status==='repair'?REASSESSED_REPAIR_LIMIT:AUTOMATIC_REPAIR_LIMIT;
  return `Automatic ${task.repair?.setup?'setup':'verification'} repair attempt ${attempts} of ${limit}. Your existing work is preserved.`;
}
export function repairStopReason(task:Task):string|undefined {
  const state=task.automaticRepair,budget=state?.kind==='setup'?state.setup:state;
  if(state?.kind==='review') {
    if (state.review?.exhausted) return 'The reviewer still found this problem after two attempts with the revised approach.';
    return state.review?.stalled ? 'The reviewer could not verify further progress on the reported defects.' : undefined;
  }
  if(budget?.stopped==='stalled')return 'Automatic repair stopped because the same failure recurred without a code change.';
  if(budget?.stopped==='limit')return `The worker used all ${budget.attempts} automatic ${state?.kind==='setup'?'setup':'verification'} repairs${state?.kind!=='setup' && state?.reassessment?.status==='repair'?', including the revised approach from Boss':''}. Choose how to continue.`;
  return undefined;
}

export function taskRecovery(task: Task): TaskRecovery {
  return task.intervention?.recovery ?? {
    kind: 'blocked', summary: 'Work stopped before it could finish.',
    details: task.intervention?.prompt || task.operation?.error || 'The previous run was interrupted.', actions: ['resume'],
  };
}

export function recoveryIssue(recovery: TaskRecovery): string {
  if (recovery.guidance) return recovery.guidance.issue;
  if (recovery.kind === 'review' || recovery.kind === 'blocked') {
    return recovery.details.replace(/^(Review needs changes|Integrated result needs changes):\s*/i, '').trim() || recovery.summary;
  }
  return recovery.summary;
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

// Retained reviews may contain an entire report in the issue field. Keep a
// readable excerpt here and the verbatim finding in the technical disclosure.
export function shortIssue(text: string, limit = 155): string {
  const firstLine = text.trim().split(/\r?\n/, 1)[0];
  const first = sentences.segment(firstLine).containing(0)?.segment.trim() ?? '';
  if (first.length <= limit) return first;
  const excerpt = first.slice(0, limit - 1);
  return (excerpt.replace(/\s+\S*$/, '') || excerpt).trimEnd() + '…';
}

export function attentionType(task: Task) {
  const request = task.intervention;
  if (request?.kind === 'permission') return 'permission';
  if (request?.kind === 'question') return request.choices.some(choice => choice.trim()) ? 'decision' : 'input';
  const recovery = request?.recovery;
  if (recovery?.actions.includes('defer-review') || (recovery?.actions.includes('repair') && recovery.guidance?.suggestedAnswers?.length)) return 'decision';
  return recovery?.guidance?.resolution === 'user' ? 'input' : 'recovery';
}

export type AttentionType = ReturnType<typeof attentionType>;

export const attentionLabels = {
  recovery: 'Recovery required', input: 'Input required', decision: 'Decision needed', permission: 'Permission needed',
};

const recoveryImpacts: Record<TaskRecovery['kind'], string> = {
  review: 'The result needs another review before it is ready.',
  checks: 'Verification is blocked by a failing check.',
  timeout: 'The timed-out command still needs to finish.',
  setup: 'Work is waiting for project setup to finish.',
  agent: 'The agent still has work to finish in this stage.',
  workspace: 'The worker needs a usable checkout to continue this task.',
  blocked: 'The saved task can continue once the blocker is resolved.',
};

export function recoverySummary(task: Task, recovery: TaskRecovery) {
  const issue = recoveryIssue(recovery);
  const headline = shortIssue(issue);
  const applied = !!task.operation?.appliedCommit;
  return {
    issue, headline,
    findings: recovery.kind === 'review' && !recovery.guidance?.impact && issue.length <= 300
      ? Array.from(sentences.segment(issue), part => part.segment.trim()).slice(0, 3) : [headline],
    impact: applied ? 'The changes are on the primary branch. Completion still needs to be confirmed.'
      : recovery.guidance?.impact || recoveryImpacts[recovery.kind],
    state: applied ? 'Changes applied · completion paused'
      : task.execution === 'running' ? 'Waiting for the current run to finish'
      : task.stage === 'planning' && !task.plan ? 'Planning paused'
      : 'Task paused · saved progress retained',
  };
}

interface RecoveryOption {
  action: RecoveryAction;
  label: string;
  description?: string;
  instructions?: string;
}

export function prioritizeFinding(item: ReviewItem) {
  return `Prioritize finding ${item.id}: ${shortIssue(item.issue)} Then verify the remaining findings.`;
}

const recheckLabels: Partial<Record<TaskRecovery['kind'], string>> = {
  workspace: 'Recheck original workspace',
  review: 'Recheck this revision',
  setup: 'Retry project setup',
  checks: 'Rerun failed checks',
};

export function recoveryOptions(task: Task, recovery: TaskRecovery): RecoveryOption[] {
  const options: RecoveryOption[] = [];
  const guidance = recovery.guidance;
  for (const action of recovery.actions) {
    switch (action) {
      case 'defer-review':
        options.push({action, label: 'Continue with known issues', description: 'Prepare this revision for your review with the open findings listed.'});
        break;
      case 'rebuild-workspace':
        options.push({action, label: 'Continue in a new workspace', description: 'Use the saved checkpoint if available, or restart from the task brief. Unfinished edits stay in the original workspace.'});
        break;
      case 'extend-timeout':
        if (recovery.nextTimeoutMs) options.push({action, label: `Allow ${recovery.nextTimeoutMs / 60_000} minutes and continue`,
          description: 'Retry the saved stage with a longer time limit per command for this task.'});
        break;
      case 'repair': {
        const suggestions = guidance?.suggestedAnswers ?? [];
        if (suggestions.length) {
          for (const answer of suggestions) options.push({action, label: answer, instructions: answer});
        } else if (guidance?.resolution !== 'user') {
          if (recovery.kind === 'review') {
            const first = recovery.reviewFinding?.items?.find(item => item.status !== 'resolved');
            options.push(first ? {action, label: 'Prioritize this finding', description: first.issue,
              instructions: prioritizeFinding(first)}
              : {action, label: 'Try a different repair approach', description: shortIssue(guidance?.repairInstructions || recoveryIssue(recovery)),
                instructions: 'Use the failed attempts to choose a different approach and verify the reported finding.'});
          } else if (recovery.kind === 'agent' && /^Review (preview could not start|capture failed):/.test(recovery.details)) {
            const preview = recovery.details.startsWith('Review preview');
            options.push({action, label: preview ? 'Repair the review preview' : 'Repair evidence capture',
              instructions: 'Fix the review handoff using the saved application revision.'});
          } else if (recovery.kind === 'timeout') {
            options.push({action, label: 'Investigate the slow command', description: 'Find the cause using the current time limit.'});
          } else if (recovery.kind === 'checks' || recovery.kind === 'setup') {
            options.push({action, label: recovery.kind === 'setup' ? 'Repair project setup' : 'Repair the failing check',
              instructions: 'Use the previous attempts to try a different fix for the root cause. Preserve the configured checks.'});
          }
        }
        break;
      }
      case 'resume': {
        const label = task.operation?.appliedCommit ? 'Recheck completion' : recheckLabels[recovery.kind] ?? 'Retry from saved progress';
        options.push({action, label, description: recovery.kind === 'workspace' ? 'Retry after restoring the checkout or finishing its Git operation.' : undefined});
        break;
      }
    }
  }
  return options;
}
