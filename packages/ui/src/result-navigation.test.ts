import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectView, ResultManifest, Task } from '../../contracts/src/index';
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
  const props: React.ComponentProps<typeof TaskDetail> = { task: selected, project, providers: [{ id: 'fake', installed: true, ready: true }], busy: false, initialResultId, onClose: noop, onComplete: noop, onPreview: noop, onRetry: noop, onRecover: async () => true, onProjectSettings: noop, onStart: noop, onMoveToBacklog: noop, onCancel: noop, onApprove: noop, onAnswer: async () => true, onFeedback: async () => true, onScheduling: async () => true, onConfiguration: async () => true, onArchive: noop, onCombined: noop, onOpenTask: noop, onOpenArtifact: noop, onSaveArtifact: noop };
  return renderToStaticMarkup(React.createElement(TaskDetail, { ...props, project: selectedProject }));
}
function buttonLabels(html: string): string[] {
  return [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map(match => match[1].replace(/<[^>]*>/g, '').trim());
}
function card(selected: Task, children?: Task[]): string {
  return renderToStaticMarkup(React.createElement(TaskCard, {
    task: selected, project: { ...project, tasks: [selected, ...(children ?? [])] }, children: children ?? [], now: Date.parse(at), busy: false, onOpen: noop, onComplete: noop, onStart: noop,
    onMoveToBacklog: noop, onDrag: noop, onDragEnd: noop, onApprove: noop, onRequestChanges: noop, onArchive: noop,
  }));
}
function buttons(node: React.ReactNode): React.ReactElement<{ children?: React.ReactNode; onClick?: () => void }>[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!React.isValidElement<{ children?: React.ReactNode; onClick?: () => void }>(node)) return [];
  return [...(node.type === 'button' ? [node] : []), ...buttons(node.props.children)];
}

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
    expect(html.indexOf('result-visual')).toBeLessThan(html.indexOf('Implementation and verification'));
    expect(html.indexOf('What to review')).toBeLessThan(html.indexOf('Implementation and verification'));
    expect(html).toContain('<details class="result-technical">');
    expect(html).toContain('<details class="detail-section child-tickets">');
    expect(html).toContain('Overview summary');
    expect(html).toContain('Demo presentation data.');
    expect(html.indexOf('Your result')).toBeLessThan(html.indexOf('View activity'));
  });
  it('keeps written deliverables visible and explains missing visual evidence honestly', () => {
    const written = {...parent,result:{...parent.result,presentation:{kind:'written' as const,instructions:[],artifacts:[]}}};
    expect(detail(written).indexOf(written.result.writtenResult)).toBeLessThan(detail(written).indexOf('Implementation and verification'));
    const unavailable = {...parent,result:{...parent.result,presentation:{kind:'visual' as const,instructions:['Open Mintz, choose a presentation, and inspect Overview.'],artifacts:[],unavailableReason:'The demo requires an authenticated presentation.'}}};
    expect(detail(unavailable)).toContain('Visual review is still needed');
    expect(detail(unavailable)).toContain('The demo requires an authenticated presentation.');
    expect(detail(parent)).toContain('No review preview was saved');
    const document = {...parent,result:{...parent.result,artifacts:[{path:'.boss/tasks/parent/artifacts/result/report.pdf',sha256:'a'.repeat(64),mediaType:'application/pdf',size:100}]}};
    expect(detail(document)).toContain('report.pdf');
    expect(detail(document)).not.toContain('No review preview was saved');
    expect(buttonLabels(detail(parent))).toContain('Prepare review');
    expect(buttonLabels(detail({...parent,stage:'complete'}))).not.toContain('Prepare review');
    expect(buttonLabels(detail({...parent,resultHistory:[result('older','parent')]},'older'))).not.toContain('Prepare review');
  });
  it('blocks older mixed previews and offers a clean revision while keeping their previews readable', () => {
    const legacy = {...task('legacy'),decision:'approved' as const,result:{...result('legacy-result','legacy'),reviewSourceCommit:undefined,presentation:{kind:'visual' as const,instructions:[],artifacts:[],preview:{command:{command:'node',args:['preview.cjs']},path:'/review.html'}}}};
    const html=detail(legacy);
    expect(buttonLabels(html)).toContain('Prepare clean result');
    expect(buttonLabels(html)).toContain('Open preview');
    expect(buttonLabels(html)).not.toContain('Complete');
    expect(buttonLabels(html)).not.toContain('Approve only');
    expect(html).not.toContain('Complete when you’re ready');
    expect(buttonLabels(detail({...legacy,stage:'complete'}))).not.toContain('Prepare clean result');
    expect(buttonLabels(detail({...legacy,stage:'applying',execution:'blocked',integration:'failed'}))).toContain('Prepare clean result');
  });
  it('shows Working on the parent card and details while its ticket runs', () => {
    const waiting = { ...parent, stage: 'ready' as const, execution: 'waiting' as const, result: undefined, waitingReason: 'Waiting for delegated ticket' };
    const working = { ...child, stage: 'execution' as const, execution: 'running' as const, result: undefined };
    const tasks = [waiting, working];
    const html = detail(waiting, undefined, { ...project, tasks });
    expect(html).toContain('<span class="detail-status">Working</span>');
    expect(html).not.toContain('Waiting for delegated ticket');
    const card = renderToStaticMarkup(React.createElement(TaskCard, {
      task: waiting, project: { ...project, tasks }, children: [working], now: Date.parse(at), busy: false, onOpen: noop, onComplete: noop, onStart: noop,
      onMoveToBacklog: noop, onDrag: noop, onDragEnd: noop, onApprove: noop, onRequestChanges: noop, onArchive: noop,
    }));
    expect(card).toContain('Working now');
    expect(card).not.toContain('card-waiting');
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
      expect(labels).not.toContain('Complete'); expect(labels).not.toContain('Approve only'); expect(labels).not.toContain('Request changes');
      if (revision === 'missing-revision') expect(html).toContain('This retained revision is unavailable.');
      else expect(html).toContain('Evidence for child-old');
    }
    expect(buttonLabels(detail(parent))).toContain('Complete');
    expect(buttonLabels(detail(parent))).toContain('Approve only');
  });
  it('shows verified tickets as complete with inspection but no approval controls', () => {
    for (const html of [detail(child), card(child)]) {
      expect(html).toContain('Ticket complete');
      expect(html).toContain('Verified · no review needed');
      const labels = buttonLabels(html);
      expect(labels).not.toContain('Complete');
      expect(labels).not.toContain('Approve only');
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
    for (const html of [detail(parent), card(parent)]) {
      expect(buttonLabels(html)).toContain('Complete');
      expect(buttonLabels(html)).toContain('Approve only');
      expect(buttonLabels(html)).toContain('Request changes');
    }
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
    const link = buttons(panel).find(button => renderToStaticMarkup(button).includes('Open recorded preview'));
    expect(link).toBeDefined(); link!.props.onClick!();
    expect(onPreview).toHaveBeenCalledExactlyOnceWith('child-old');
    expect(renderToStaticMarkup(ResultPanel({ ...props, project }))).not.toContain('Open recorded preview');
    expect(renderToStaticMarkup(ResultPanel({ ...props, selected: { ...selected, sourceCommit: selected.baseCommit } }))).not.toContain('Open recorded preview');
  });
});
