import type { Task, TaskRecovery } from '../../contracts/src/index';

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
  if (recovery.guidance) return recovery.guidance.userRequest;
  if (recovery.actions.includes('extend-timeout')) return 'Choose more time to rerun the timed-out command, or choose “Continue with agent” to investigate why it did not finish.';
  if (recovery.actions.includes('repair')) return 'Choose “Continue with agent” to address this issue and run the checks again. Add any missing information or directions in your reply below.';
  return 'Resolve the blocker described above, then choose “Recheck after my fix” to continue from the saved work. Use project settings if the setup needs updating.';
}
