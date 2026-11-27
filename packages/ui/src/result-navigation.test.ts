import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Intervention, ProjectView, ResultManifest, Task, TaskRecovery } from '../../contracts/src/index';
import { ResultPanel } from './components/ResultPanel';
import { TaskDetail } from './components/TaskDetail';
import { TaskCard } from './components/TaskCard';

const at = '2026-01-01T00:00:00Z';
const result = (id: string, taskId: string): ResultManifest => ({ id, taskId, ticketId: 'ticket', runId: 'run', reviewSourceCommit:'a'.repeat(40), sourceCommit: 'a'.repeat(40), baseCommit: 'b'.repeat(40), summary: id, writtenResult: `Evidence for ${id}`, checks: [], artifacts: [], createdAt: at });
const task = (id: string): Task => ({ id, ticketId: `ticket-${id}`, title: id, description: id, revision: 1, createdAt: at, updatedAt: at, configuration: { provider: 'fake' }, configurationMode: 'inherit', stage: 'results', execution: 'idle', evidence: 'ready', decision: 'none', attention: 'result-ready', integration: 'none', answers: [], runs: [], history: [], result: result(`${id}-current`, id) });
const child = { ...task('child'), parentTaskId: 'parent', resultHistory: [result('child-old', 'child')] };
const parent = { ...task('parent'), childTaskIds: ['child'], result: { ...result('parent-current', 'parent'), kind: 'combined' as const, includedResults: [{ taskId: 'child', resultId: 'child-old', sourceCommit: 'a'.repeat(40), baseCommit: 'b'.repeat(40) }] } };
const project: ProjectView = { schemaVersion: 2, id: 'project', name: 'Project', primaryBranch: 'main', defaults: { provider: 'fake' }, recipe: { check: [] }, tasks: [parent, child], revision: 1, commandIds: [], createdAt: at, repositoryPath: '/sample', dirty: false };
const noop = () => {};
function detail(selected: Task, initialResultId?: string, selectedProject = project): string {
  const props: React.ComponentProps<typeof TaskDetail> = { task: selected, project, providers: [{ id: 'fake', installed: true, ready: true }], busy: false, expanded: true, onExpandedChange: noop, initialResultId, onAskBoss: noop, onClose: noop, onComplete: noop, onPreview: noop, onRecover: async () => true, onProjectSettings: noop, onStart: noop, onMoveToBacklog: noop, onCancel: noop, onApprove: noop, onAnswer: async () => true, onFeedback: async () => true, onScheduling: async () => true, onConfiguration: async () => true, onArchive: noop, onCombined: noop, onOpenTask: noop, onOpenArtifact: noop, onSaveArtifact: noop };
  return renderToStaticMarkup(React.createElement(TaskDetail, { ...props, project: selectedProject }));
}
function buttonLabels(html: string): string[] {
  return [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attributes, content]) =>
    attributes.match(/\baria-label="([^"]+)"/)?.[1] ?? content.replace(/<[^>]*>/g, '').trim());
}
function card(selected: Task, children: Task[] = [], taskActivity?: ProjectView['taskActivity']): string {
  return renderToStaticMarkup(React.createElement(TaskCard, {
    task: selected, project: { ...project, tasks: [selected, ...children], taskActivity }, children, now: Date.parse(at), busy: false, onAskBoss: noop, onOpen: noop, onComplete: noop, onStart: noop,
    onMoveToBacklog: noop, onAnswer: async () => true, onRecover: async () => true, onDrag: noop, onDragEnd: noop, onApprove: noop, onRequestChanges: noop, onArchive: noop,
  }));
}
function buttons(node: React.ReactNode): React.ReactElement<{ children?: React.ReactNode; onClick?: () => void }>[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!React.isValidElement<{ children?: React.ReactNode; onClick?: () => void }>(node)) return [];
  return [...(node.type === 'button' ? [node] : []), ...buttons(node.props.children)];
}

describe('board recovery actions', () => {
  it('shows the reviewer finding and repair number while a worker tool is active',()=>{
    const issue='Posting titles lose accented characters.';
    const finding={issue,instructions:'Decode the declared charset.',baseCommit:'a'.repeat(40),sourceCommit:'b'.repeat(40),reviewSourceCommit:'b'.repeat(40),snapshot:'c'.repeat(64)};
    const repairing:Task={...task('Import posting'),stage:'execution',execution:'running',attention:'none',evidence:'preparing',
      repair:{id:'repair',phase:'execution',automatic:true,failure:'Review needs changes',reviewIssue:issue},
      automaticRepair:{kind:'review',phase:'execution',attempts:0,lastFailure:'c'.repeat(64),review:{findings:[finding]}}};
    const html=card(repairing,[],{[repairing.id]:{heartbeatAt:at,entries:[{id:'tool',label:'Editing file',source:'agent',kind:'tool',status:'running',role:'worker',startedAt:at,updatedAt:at}]}});
    expect(html).toContain('Review repair 1');expect(html).toContain(issue);expect(html).toContain('Editing file');
    expect(html).not.toContain('Fixing checks');
  });
  it('offers the available repair and resume actions for an interrupted task', () => {
    const recovery: TaskRecovery = {
      kind: 'agent', summary: 'Work stopped', details: 'Work stopped', actions: ['repair', 'resume'],
    };
    const intervention: Intervention = { id: 'recovery', kind: 'recovery', prompt: recovery.details, recovery, choices: [], createdAt: at };
    const interrupted: Task = {
      ...task('interrupted'), stage: 'execution', execution: 'interrupted', attention: 'recovery', result: undefined,
      intervention,
    };
    expect(buttonLabels(card(interrupted))).toEqual(expect.arrayContaining(['Fix and rerun with agent', 'I fixed it — recheck saved work']));

    const resumeOnly: Task = { ...interrupted, intervention: { ...intervention, recovery: { ...recovery, actions: ['resume'] } } };
    const resumeLabels = buttonLabels(card(resumeOnly));
    expect(resumeLabels).toContain('I fixed it — recheck saved work');
    expect(resumeLabels).not.toContain('Fix and rerun with agent');
    expect(buttonLabels(card({ ...interrupted, execution: 'running' }))).not.toContain('I fixed it — recheck saved work');
  });
});

describe('in-progress card time', () => {
  const ago = (seconds: number) => new Date(Date.parse(at) - seconds * 1000).toISOString();
  const elapsed = (html: string) => html.match(/class="card-time">(.*?)<\/span>/)?.[1].replace(/<[^>]+>/g, '').trim();

  it('keeps counting from queue entry through planning and verification after the start event is gone', () => {
    const active = { ...task('active'), result: undefined, evidence: 'preparing' as const };
    const queued = { at: ago(120), state: 'waiting', stage: 'planning' } as const;
    const planning = { at: ago(90), state: 'working', stage: 'planning' } as const;
    const execution = { at: ago(65), state: 'working', stage: 'execution' } as const;
    const validation = { at: ago(15), state: 'working', stage: 'validation' } as const;
    const activity: ProjectView['taskActivity'] = { active: { entries: [
      { id: 'review', label: 'Reviewer is checking the result', role: 'reviewer', source: 'agent', status: 'running', startedAt: ago(10), updatedAt: ago(1) },
    ] } };

    expect(elapsed(card({ ...active, stage: 'validation', execution: 'running', timing: { commands: [], transitions: [queued, planning, execution, validation] } }, [], activity))).toBe('2m 0s');
    expect(elapsed(card({ ...active, stage: 'planning', execution: 'running', timing: { commands: [], transitions: [queued, planning] } }))).toBe('2m 0s');
    expect(elapsed(card({ ...active, stage: 'planning', execution: 'queued', timing: { commands: [], transitions: [queued] } }))).toBe('2m 0s');
  });

  it('starts at the latest entry into In progress after a pause, review, or recovery', () => {
    const active = { ...task('active'), stage: 'validation', execution: 'running', result: undefined } as const;
    const boundaries = [
      { at: ago(50), state: 'backlog', stage: 'backlog' },
      { at: ago(50), state: 'review', stage: 'results' },
      { at: ago(50), state: 'blocked', stage: 'validation' },
    ] as const;
    for (const boundary of boundaries) {
      const timing: Task['timing'] = { commands: [], transitions: [
        { at: ago(300), state: 'working', stage: 'execution' }, boundary,
        { at: ago(25), state: 'waiting', stage: 'planning' },
        { at: ago(10), state: 'working', stage: 'validation' },
      ] };
      expect(elapsed(card({ ...active, timing }))).toBe('25s');
    }
  });

  it('uses the parent run when a delegated ticket supplies the live action', () => {
    const waiting: Task = { ...parent, stage: 'ready', execution: 'waiting', result: undefined, timing: { commands: [], transitions: [
      { at: ago(180), state: 'working', stage: 'planning' }, { at: ago(120), state: 'waiting', stage: 'ready' },
    ] } };
    const working: Task = { ...child, stage: 'execution', execution: 'running', result: undefined, timing: { commands: [], transitions: [
      { at: ago(30), state: 'working', stage: 'execution' },
    ] } };
    expect(elapsed(card(waiting, [working]))).toBe('3m 0s');
  });

  it('uses the runtime start event for an older running task without timing history', () => {
    const active = { ...task('active'), stage: 'execution', execution: 'running', result: undefined } as const;
    expect(elapsed(card(active, [], { active: { entries: [
      { id: 'start', label: 'Starting task', source: 'runtime', status: 'complete', startedAt: ago(75), updatedAt: ago(70) },
    ] } }))).toBe('1m 15s');
  });
});

describe('cancelled task actions', () => {
  it('offers restart and archive on both the card and the current task details', () => {
    for (const render of [card, detail]) {
      const html = render({ ...task('cancelled'), stage: 'cancelled' });
      expect(buttonLabels(html)).toContain('Restart task');
      expect(buttonLabels(html)).toContain('Archive task');
      expect(buttonLabels(html)).not.toContain('Cancel task');
      expect(buttonLabels(html)).not.toContain('Complete');
      const childHtml = render({ ...child, stage: 'cancelled' });
      expect(buttonLabels(childHtml)).toContain('Restart task');
      expect(buttonLabels(childHtml)).not.toContain('Archive task');
    }
  });
  it('disables restart while stopping, archiving, or awaiting recovery', () => {
    for (const render of [card, detail]) {
      for (const patch of [{ execution: 'running' }, { archiveState: 'archiving' }, { execution: 'blocked' }] as Partial<Task>[]) {
        expect(render({ ...task('cancelled'), stage: 'cancelled', ...patch })).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*(?:Restart task|Stopping…)<\/button>/);
      }
    }
  });
});

describe('combined-result revision navigation', () => {
  it('leads with review media and instructions while keeping engineering details collapsed', () => {
    const artifact = {path:'.boss/tasks/parent/artifacts/result/proof.png',sha256:'a'.repeat(64),mediaType:'image/png',size:100};
    const selected = {...parent, result:{...parent.result,summary:'The Overview now starts with the presentation summary.',writtenResult:'Changed components and ran the build.',artifacts:[artifact],presentation:{kind:'visual' as const,instructions:['Check the guest and registered audience breakdown.'],artifacts:[{path:artifact.path,label:'Overview summary',caption:'Demo presentation data.'}]}}};
    const html = detail(selected);
    expect(html.indexOf('result-visual')).toBeLessThan(html.indexOf('Implementation details'));
    expect(html.indexOf('Acceptance criteria')).toBeLessThan(html.indexOf('Implementation details'));
    expect(html).toContain('<details class="result-technical">');
    expect(html).toContain('<section class="detail-section child-tickets">');
    expect(html).toContain('Overview summary');
    expect(html).toContain('Demo presentation data.');
    expect(html).toContain('Fixture data');
    expect(html).toMatch(/role="tab"[^>]+aria-selected="true"[^>]*>Review<\/button>/);
  });
  it('shows recorded criterion evidence alongside human review items and keeps approval explicit', () => {
    const selected = {...parent, result:{...parent.result,
      acceptance:[{criterion:'No horizontal overflow', evidence:'Measured at a 390px viewport.'}],
      presentation:{kind:'visual' as const, instructions:['Review the visual balance.'], artifacts:[]},
    }};
    const html = detail(selected);
    expect(html).toContain('Verified by reviewer');
    expect(html).toContain('Measured at a 390px viewport.');
    expect(html).toContain('0 of 1 manually reviewed');
    expect(html).toContain('Review the visual balance.');
    expect(buttonLabels(html)).toContain('Approve &amp; apply');
  });
  it('keeps written deliverables visible and explains missing visual evidence honestly', () => {
    const written = {...parent,result:{...parent.result,presentation:{kind:'written' as const,instructions:[],artifacts:[]}}};
    expect(detail(written)).toContain('<div class="written-result">' + written.result.writtenResult + '</div>');
    const unavailable = {...parent,result:{...parent.result,presentation:{kind:'visual' as const,instructions:['Open Mintz, choose a presentation, and inspect Overview.'],artifacts:[],unavailableReason:'The demo requires an authenticated presentation.'}}};
    expect(detail(unavailable)).toContain('Visual review is still needed');
    expect(detail(unavailable)).toContain('The demo requires an authenticated presentation.');
    expect(detail(unavailable)).toContain('Manual verification pending');
    expect(detail(parent)).toContain('No review preview was saved');
    const document = {...parent,result:{...parent.result,artifacts:[{path:'.boss/tasks/parent/artifacts/result/report.pdf',sha256:'a'.repeat(64),mediaType:'application/pdf',size:100}]}};
    expect(detail(document)).toContain('report.pdf');
    expect(detail(document)).not.toContain('No review preview was saved');
    expect(buttonLabels(detail(parent))).toContain('Prepare review');
    expect(buttonLabels(detail({...parent,stage:'complete'}))).not.toContain('Prepare review');
    expect(buttonLabels(detail({...parent,resultHistory:[result('older','parent')]},'older'))).not.toContain('Prepare review');
  });
  it('shows Working on the parent card and details while its ticket runs', () => {
    const waiting = { ...parent, stage: 'ready' as const, execution: 'waiting' as const, result: undefined, waitingReason: 'Waiting for delegated ticket' };
    const working = { ...child, stage: 'execution' as const, execution: 'running' as const, result: undefined };
    const tasks = [waiting, working];
    const html = detail(waiting, undefined, { ...project, tasks });
    expect(html).toContain('<span class="detail-status">Working</span>');
    expect(html).toMatch(/role="tab"[^>]+aria-selected="true"[^>]*>Activity<\/button>/);
    expect(html).not.toContain('Waiting for delegated ticket');
    const cardHtml = card(waiting, [working]);
    expect(cardHtml).toContain('Working now');
    expect(cardHtml).not.toContain('card-waiting');
  });
  it('opens the brief for unresolved questions even when a result exists', () => {
    const task = { ...parent, execution: 'waiting' as const, intervention: { id: 'question', kind: 'question' as const, prompt: 'Choose a color', choices: ['Blue'], createdAt: at } };
    const html = detail(task);
    expect(html).toMatch(/role="tab"[^>]+aria-selected="true"[^>]*>Brief<\/button>/);
    expect(html).toContain('Choose a color');
    expect(buttonLabels(html)).not.toContain('Approve &amp; apply');
  });
  it('offers Move to backlog for in-progress details and Start task once deferred', () => {
    const working = { ...child, stage: 'execution' as const, execution: 'running' as const, evidence: 'pending' as const, result: undefined };
    expect(buttonLabels(detail(working))).toContain('Move to backlog');
    const paused = { ...working, stage: 'backlog' as const, execution: 'idle' as const };
    expect(buttonLabels(detail(paused))).toContain('Start task');
    expect(buttonLabels(detail(paused))).not.toContain('Move to backlog');
    expect(buttonLabels(detail({ ...parent, stage: 'backlog' }))).not.toContain('Refresh combined result');
    expect(buttonLabels(detail({ ...child, stage: 'applying' }))).not.toContain('Move to backlog');
  });
  it('offers Prepare/Refresh on an unfinished root outcome and hides it after completion', () => {
    expect(buttonLabels(detail(parent))).toContain('Refresh combined result');
    expect(buttonLabels(detail({ ...parent, result: undefined, stage: 'ready', evidence: 'preparing' }))).toContain('Prepare combined result');
    expect(buttonLabels(detail({ ...parent, stage: 'complete' }))).not.toContain('Refresh combined result');
    expect(buttonLabels(detail({ ...parent, stage: 'cancelled' }))).not.toContain('Refresh combined result');
  });
  it('opens the exact child revision recorded by the selected parent result', () => {
    const onOpenTask = vi.fn();
    const panel = ResultPanel({ task: parent, project, selected: parent.result, onSelect: noop, onPreview: noop, onOpenTask, onOpenArtifact: noop, onSaveArtifact: noop });
    const link = buttons(panel).find(button => renderToStaticMarkup(button).includes('Recorded ticket revision'));
    expect(link).toBeDefined(); link!.props.onClick!();
    expect(onOpenTask).toHaveBeenCalledExactlyOnceWith('child', 'child-old');
  });
  it('never enables current acceptance when the pinned revision is old or missing', () => {
    for (const revision of ['child-old', 'missing-revision']) {
      const html = detail(child, revision); const labels = buttonLabels(html);
      expect(labels).toContain('Return to current result');
      expect(labels).not.toContain('Approve &amp; apply'); expect(labels).not.toContain('Approve result'); expect(labels).not.toContain('Request changes');
      if (revision === 'missing-revision') expect(html).toContain('This retained revision is unavailable.');
      else expect(html).toContain('Evidence for child-old');
    }
    expect(buttonLabels(detail(parent))).toContain('Approve &amp; apply');
    expect(buttonLabels(detail(parent))).toContain('Approve result');
  });
  it('shows verified tickets as complete with inspection but no approval controls', () => {
    for (const html of [detail(child), card(child)]) {
      expect(html).toContain('Ticket complete');
      expect(html).toContain('Verified · no review needed');
      const labels = buttonLabels(html);
      expect(labels).not.toContain('Complete');
      expect(labels).not.toContain('Approve only');
      expect(labels).not.toContain('Approve &amp; apply');
      expect(labels).not.toContain('Approve result');
      expect(labels).not.toContain('Request changes');
      expect(html).not.toContain('The current revision needs a new decision.');
      expect(html).not.toContain('Applied and verified');
    }
    expect(buttonLabels(card(child))).toContain('View result');
    expect(card(child)).toContain('Ticket complete</span>');
    expect(buttonLabels(detail(child))).toContain('View parent task');
    const approved = detail({ ...child, decision: 'approved', acceptedResultId: child.result!.id });
    expect(approved).toContain('This ticket will be applied with the parent task.');
    expect(approved).not.toContain('Complete when you’re ready');
    expect(buttonLabels(detail(parent))).toEqual(expect.arrayContaining(['Approve &amp; apply', 'Approve result', 'Request changes']));
    expect(buttonLabels(card(parent))).toEqual(expect.arrayContaining(['Complete', 'Approve only', 'Request changes']));
  });
  it('counts finished ticket work immediately while the parent and remaining tickets continue', () => {
    const working = { ...child, id: 'working', stage: 'execution' as const, execution: 'running' as const, result: undefined };
    const revised = { ...child, id: 'revised', evidence: 'superseded' as const };
    const waiting = { ...parent, stage: 'ready' as const, execution: 'waiting' as const, result: undefined, childTaskIds: [child.id, working.id, revised.id] };
    const children = [child, working, revised];
    expect(card(waiting, children)).toContain('1/3 tickets verified');
    expect(card(waiting, children)).toContain('Working now');
    expect(buttonLabels(card(waiting, children))).not.toContain('Complete');
    expect(detail(waiting, undefined, { ...project, tasks: [waiting, ...children] })).toContain('<span>1/3 complete</span>');
    expect(card(parent, [child])).toContain('1/1 tickets verified');
    expect(card(parent, [{ ...child, evidence: 'superseded' }])).toContain('0/1 tickets verified');
    expect(card(parent, [{ ...child, stage: 'complete', integration: 'applied' }])).toContain('1/1 tickets verified');
  });
  it('starts an old web result at its exact revision without inventing live preview readiness', () => {
    const onPreview = vi.fn();
    const selected = child.resultHistory[0];
    const props = { task: child, project: { ...project, recipe: { check: [], preview: { command: 'node', args: ['server.mjs'] } } }, selected, onSelect: noop, onPreview, onOpenTask: noop, onOpenArtifact: noop, onSaveArtifact: noop };
    const panel = ResultPanel(props);
    const html = renderToStaticMarkup(panel);
    expect(html).toContain('Starts from this recorded revision');
    expect(html).not.toContain('Ready to open');
    expect(html).toContain('Open recorded preview');
    expect(renderToStaticMarkup(ResultPanel({ ...props, project }))).not.toContain('Open recorded preview');
    expect(renderToStaticMarkup(ResultPanel({ ...props, selected: { ...selected, sourceCommit: selected.baseCommit } }))).not.toContain('Open recorded preview');
  });
});
