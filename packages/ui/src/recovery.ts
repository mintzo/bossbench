import type { Task, TaskRecovery } from '../../contracts/src/index';
import { AUTOMATIC_REPAIR_LIMIT, REASSESSED_REPAIR_LIMIT } from '../../contracts/src/index';

export const recoveryActionLabels = {
  repair: 'Continue with agent',
  resume: 'Recheck after my fix',
};

export function reassessingRepair(task:Task):boolean {
  return !!task.repair?.automatic && ['pending','running'].includes(task.automaticRepair?.reassessment?.status ?? '');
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
  if(state?.kind==='review')return state.review?.stalled ? 'The reviewer could not verify further progress on the reported defects.' : undefined;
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

export function recoveryRequest(recovery: TaskRecovery): string {
  if(recovery.guidance?.resolution==='agent') return recovery.actions.includes('repair')?`${recovery.guidance.repairInstructions ? `Proposed fix: ${recovery.guidance.repairInstructions} ` : ''}Automatic work has stopped. Choose “Continue with agent” to retry from the saved work. You can add guidance to change the approach.`:'Resolve the reported blocker, then choose “Recheck after my fix” to continue from the saved work.';
  if (recovery.guidance) return recovery.guidance.userRequest;
  if (recovery.actions.includes('extend-timeout')) return 'Choose more time to rerun the timed-out command, or choose “Continue with agent” to investigate why it did not finish.';
  if (recovery.actions.includes('repair')) return 'Choose “Continue with agent” to address this issue and run the checks again. Add any missing information or directions in your reply below.';
  return 'Resolve the blocker described above, then choose “Recheck after my fix” to continue from the saved work. Use project settings if the setup needs updating.';
}
