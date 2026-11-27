import React from 'react';
import type { BossThread, ProjectView, Task } from '../../../contracts/src/index';
import { isTicketComplete, needsAttention, taskStatus } from '../model';
import { isWorking } from '../operations';
import { BossCore, type BossCoreStatus } from './BossCore';
import { Icon, type IconName } from './primitives';

export function bossCounts(project: ProjectView) {
  return {
    running: project.tasks.filter(isWorking).length,
    attention: project.tasks.filter(needsAttention).length,
    completed: project.tasks.filter(task => task.stage === 'complete' || isTicketComplete(task)).length,
  };
}

interface Command { label: string; detail: string; icon: IconName; prompt: string }

function projectCommands(project: ProjectView, counts: ReturnType<typeof bossCounts>): Command[] {
  const commands: Command[] = [
    { label: 'Give me a project briefing', detail: 'Progress, decisions and next steps', icon: 'activity', prompt: 'Give me a project briefing. What is running, what changed and where do you need my input?' },
    { label: 'Plan a new feature', detail: 'Break an idea into actionable tasks', icon: 'branch', prompt: 'Help me plan a new feature. ' },
  ];
  if (counts.attention) commands.unshift({ label: 'Help resolve blocked tasks', detail: 'Review what needs my attention', icon: 'alert', prompt: 'Review the tasks that need attention and recommend how we should resolve each one.' });
  else if (counts.completed && counts.completed === project.tasks.length) commands.unshift({ label: 'Review the implementation', detail: 'Look over completed work and checks', icon: 'check', prompt: 'Review the completed work, its acceptance criteria and the verification results.' });
  else if (project.tasks.length) commands.push({ label: 'What should we work on next?', detail: 'Review priorities and dependencies', icon: 'grid', prompt: 'What should we work on next? Consider open tasks, priorities and dependencies.' });
  return commands;
}

function projectBrief(total: number, counts: ReturnType<typeof bossCounts>) {
  if (counts.attention) return {
    heading: 'Let’s clear the blockers.',
    summary: `${counts.attention} ${counts.attention === 1 ? 'task needs' : 'tasks need'} your attention.`,
  };
  if (counts.running) return {
    heading: 'Work is underway.',
    summary: `${counts.running} ${counts.running === 1 ? 'task is' : 'tasks are'} in progress across the project.`,
  };
  if (total && total === counts.completed) return { heading: 'The work is complete.', summary: 'Review what shipped or plan the next feature.' };
  if (total) return { heading: 'Let’s plan the next move.', summary: 'Review the backlog and decide where to focus.' };
  return { heading: 'What are we building?', summary: 'Describe your first goal and plan the work with Boss.' };
}

function taskCommands(needsDecision: boolean): Command[] {
  const commands: Command[] = [
    { label: 'Review the worker’s progress', detail: 'Latest updates and acceptance criteria', icon: 'activity', prompt: 'Review the worker’s progress on this task and compare it to the acceptance criteria.' },
    { label: 'Check dependencies', detail: 'See which tasks this work relies on', icon: 'branch', prompt: 'Check this task’s dependencies and explain what can proceed.' },
  ];
  if (needsDecision) commands.unshift({ label: 'Recommend an approach', detail: 'Use project decisions and related work', icon: 'spark', prompt: 'Explain what is blocking this task and recommend an approach, using related tasks and previous decisions.' });
  return commands;
}

export function BossHome({ project, state, thread, task, notifications, decisionControls, onSuggestion, onOpenTask, onOpenArchives }: {
  project: ProjectView; state: BossCoreStatus; thread?: BossThread; task?: Task; notifications?: React.ReactNode; decisionControls?: React.ReactNode;
  onOpenArchives?: () => void; onSuggestion: (message: string) => void; onOpenTask: (id: string) => void;
}) {
  const counts = bossCounts(project);
  const decision = thread?.kind === 'decision';
  const question = decision && task?.intervention?.id === thread?.interventionId ? task?.intervention?.prompt : undefined;
  const scoped = !!thread && thread.kind !== 'project';
  const archived = scoped && !task ? project.archives?.find(item => item.id === thread.taskId) : undefined;
  const overview = projectBrief(project.tasks.length, counts);
  if (scoped) {
    overview.heading = decision ? question || thread.question || thread.title : task?.title ?? archived?.title ?? thread.title;
    overview.summary = decision ? task?.title ?? archived?.title ?? '' : task?.description ||
      (archived ? 'This task is archived. Its discussion and saved decisions are available here.' : 'This task’s discussion is saved in project history.');
  }
  const commands = task ? taskCommands(decision ? !!question : needsAttention(task)) : scoped ? [
    { label: 'Review the task history', detail: 'Revisit this discussion and its decisions', icon: 'clock' as const, prompt: 'Review this task conversation and its saved decisions.' },
  ] : projectCommands(project, counts);
  return <div className="boss-home">
    <section className="boss-overview" data-kind={thread?.kind || 'project'}>
      <div className="boss-overview-copy">
        <span className="boss-kicker">{scoped ? decision ? 'Decision conversation' : 'Task conversation' : 'Your AI project manager'}</span>
        <h3>{overview.heading}</h3>{overview.summary && <p>{overview.summary}</p>}
      </div>
      <div className="boss-scope-core"><BossCore state={state} size={64}/></div>
      {task ? <button className="boss-overview-task" onClick={() => onOpenTask(task.id)}><Icon name="grid" size={13}/>{taskStatus(task, project.tasks)}<span>View task</span><Icon name="arrow" size={13}/></button> : scoped ? (archived && onOpenArchives && <button className="boss-overview-task" onClick={onOpenArchives}><Icon name="folder" size={13}/>Archived<span>View archived tasks</span><Icon name="arrow" size={13}/></button>) :
        <dl className="boss-stats">{([['Running', counts.running], ['Attention', counts.attention], ['Completed', counts.completed]] as const).map(([label, count]) =>
          <div key={label} data-stat={label}><dt><i/>{label}</dt><dd>{String(count).padStart(2, '0')}</dd></div>)}</dl>}
    </section>
    {decision && decisionControls}
    {!scoped && notifications}
    <section className="boss-commands"><h3 className="boss-kicker">Suggested commands</h3>
      {commands.map(command => <button key={command.label} onClick={() => onSuggestion(command.prompt)}>
        <span className="boss-command-icon"><Icon name={command.icon} size={16}/></span><span><strong>{command.label}</strong><small>{command.detail}</small></span><Icon name="arrow" size={14}/>
      </button>)}
    </section>
  </div>;
}
