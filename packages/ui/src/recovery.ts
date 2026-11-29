import type { Task, TaskRecovery } from '../../contracts/src/index';
import { AUTOMATIC_REPAIR_LIMIT, REASSESSED_REPAIR_LIMIT } from '../../contracts/src/index';
import { activeReassessment } from '../../contracts/src/review';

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
    if (state.review?.exhausted) return 'Two more reviews reported partial progress on the same criterion after Boss revised the approach.';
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
  return request?.recovery?.guidance?.resolution === 'user' ? 'input' : 'recovery';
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

export function recoveryOptions(task: Task, recovery: TaskRecovery) {
  return recovery.actions.filter(action => action !== 'extend-timeout' || !!recovery.nextTimeoutMs).map(action => {
    const requiresAnswer = action === 'repair' && recovery.guidance?.resolution === 'user';
    let label: string, description: string;
    switch (action) {
      case 'rebuild-workspace':
        label = 'Continue in a new workspace';
        description = 'Use the saved checkpoint if available, or restart from the task brief. Unfinished edits stay in the original workspace.';
        break;
      case 'repair':
        label = requiresAnswer ? 'Send answer and resume' : 'Fix and rerun with agent';
        description = requiresAnswer ? 'The agent uses your answer to continue from saved work.'
          : 'The agent works from saved progress and reruns checks after the repair.';
        break;
      case 'extend-timeout':
        label = `Allow ${recovery.nextTimeoutMs! / 60_000} minutes and continue`;
        description = 'Retry the saved stage with a longer time limit per command for this task.';
        break;
      case 'resume':
        if (recovery.kind === 'workspace') {
          label = 'Recheck original workspace';
          description = 'Use this after restoring the checkout or finishing its Git operation.';
        } else {
          label = task.operation?.appliedCommit ? 'Recheck completion' : 'I fixed it — recheck saved work';
          description = task.operation?.appliedCommit ? 'Check the existing commit and finish recording the result.'
            : 'Bossbench retries the saved stage with your fix.';
        }
        break;
    }
    return { action, label, description, requiresAnswer };
  });
}

export type RecoveryOption = ReturnType<typeof recoveryOptions>[number];
