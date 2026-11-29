import type { ProjectRecord, Task } from '../../contracts/src/index.js';

// User decisions stay separate from the agent's original plan and repair advice.
// Include the family so a combined result does not reinstate a child's waived check.
export function userGuidance(project: ProjectRecord, task: Task) {
  const ids = new Set([task.id, ...(task.parentTaskId ? [task.parentTaskId] : []), ...(task.childTaskIds ?? [])]);
  return project.tasks.filter(item => ids.has(item.id)).map(item => ({
    taskId: item.id, title: item.title, answers: structuredClone(item.answers), feedback: item.feedback,
    ...(item.evidence === 'ready' && item.result?.deferredReview ? {deferredIssue: item.result.deferredReview.finding.issue} : {}),
  }));
}

export const USER_GUIDANCE_PROMPT = `Apply the user's explicit instructions in User guidance when interpreting the saved agent-generated plan. Later user decisions can revise agent-planned verification, including deferring browser tests to manual review. Do not require a test the user explicitly deferred merely because the old plan included it. A promise of manual review is pending verification, not a passing test or acceptance: state the limitation in the result. Do not invent a waiver, ignore implementation defects, change configured project checks, or expand permissions. Configured project checks still run and must pass. For combined results and integration, preserve the supplied task-specific user decisions. A deferredIssue is a known limitation of that ticket revision the user chose to carry forward. Disclose it and continue checking for new defects.`;
