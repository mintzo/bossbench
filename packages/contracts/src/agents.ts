import type { ProjectAgentRole, ProjectRecord, Task } from './index.js';
import { activeReassessment } from './review.js';

type ProjectAgents = Pick<ProjectRecord, 'defaults' | 'agentOverrides'>;
type TaskAgentRole = Exclude<ProjectAgentRole, 'boss'>;

export function projectAgentConfiguration(project: ProjectAgents, role: ProjectAgentRole) {
  return project.agentOverrides?.[role] ?? project.defaults;
}

export function taskAgentConfiguration(project: ProjectAgents, task: Pick<Task, 'configurationMode' | 'configuration'>, role: TaskAgentRole) {
  return task.configurationMode === 'inherit' ? projectAgentConfiguration(project, role) : task.configuration;
}

/** The first expected agent for admission. Resuming a saved checkpoint can skip this phase. */
export function nextTaskAgentRole(task: Task, integration = task.stage === 'applying'): TaskAgentRole {
  const repair = task.automaticRepair;
  if (task.repair?.automatic && repair?.phase === (integration ? 'integration' : 'execution') && activeReassessment(task)?.status === 'pending') return 'planning';
  if (!integration && !task.repair) {
    if (task.stage === 'validation') return 'planning';
    if (task.stage === 'planning' && task.evidence !== 'superseded' && task.runs.at(-1)?.role === 'reviewer') return 'planning';
  }
  if (integration || task.parentTaskId || (task.childTaskIds?.length && !task.feedback && !task.repair)) return 'coding';
  if (!task.plan || task.plan.question || (task.evidence === 'superseded' && !task.repair)) return 'planning';
  return 'coding';
}
