import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Task, TaskRecovery } from '../../contracts/src/index';
import { RecoveryPanel } from './components/RecoveryPanel';
import { repairProgress, repairStopReason } from './recovery';

function panel(recovery: TaskRecovery, busy = false) {
  const task = { execution: 'blocked', intervention: { kind: 'recovery', prompt: recovery.details, recovery } } as Task;
  return renderToStaticMarkup(React.createElement(RecoveryPanel, { task, busy, onResolve: vi.fn(), onActivity: vi.fn() }));
}

describe('task recovery prompt', () => {
  it('offers a fresh workspace with the consequence for unfinished edits visible before choosing', () => {
    const html = panel({kind:'workspace',summary:'The worker cannot continue in its saved workspace.',
      details:'Unfinished Git operation',actions:['rebuild-workspace','resume']});
    expect(html).toMatch(/primary-button[^>]*>Continue in a new workspace/);
    expect(html).toContain('Unfinished edits stay in the original workspace');
    expect(html).toContain('Recheck original workspace');
    expect(html).not.toContain('Fix and rerun with agent');
  });
  it('recommends the available timeout extension and retains both alternatives', () => {
    const html = panel({ kind: 'timeout', summary: 'A command ran out of time.', details: 'npm run test exceeded 120s',
      actions: ['extend-timeout', 'repair', 'resume'], nextTimeoutMs: 30 * 60_000 });
    expect(html).toMatch(/Recommended[\s\S]+primary-button[^>]*>Allow 30 minutes and continue/);
    expect(html).toMatch(/Other options[\s\S]+Fix and rerun with agent[\s\S]+I fixed it — recheck saved work/);
    expect(html).toContain('time limit per command');
    const capped = panel({ kind: 'timeout', summary: 'Command timed out.', details: 'Maximum limit', actions: ['extend-timeout', 'repair', 'resume'] });
    expect(capped).not.toContain('minutes and continue');
    expect(capped).toMatch(/primary-button[^>]*>Fix and rerun with agent/);
  });

  it('keeps optional instructions and full review evidence in closed disclosures', () => {
    const issue = 'The preview opens a blank editor. ' + 'Other findings follow. '.repeat(25);
    const html = panel({ kind: 'review', summary: 'Review found an issue.', details: 'Raw verification output',
      actions: ['repair', 'resume'], guidance: { issue, impact: 'The saved draft cannot be reviewed.', resolution: 'agent',
        userRequest: '', repairInstructions: 'Load the draft from the saved record.' } });
    const visible = html.split('<details')[0];
    expect(visible).toContain('The preview opens a blank editor.');
    expect(visible).toContain('The saved draft cannot be reviewed.');
    expect(visible).toContain('saved progress retained');
    expect(visible).not.toContain('Other findings');
    expect(visible).not.toContain('Load the draft');
    expect(visible).not.toContain('textarea');
    expect(html).toContain('<details class="recovery-guidance">');
    expect(html.split('<details class="recovery-details">')[1]).toContain(issue);
    expect(html).toContain('Raw verification output');
    expect(html).toContain('Load the draft');
  });

  it('shows requested input before repair and leaves manual recheck available', () => {
    const html = panel({ kind: 'setup', summary: 'A version must be chosen.', details: 'Version conflict', actions: ['repair', 'resume'],
      guidance: { issue: 'Two versions are supported.', resolution: 'user', userRequest: 'Which version should the agent target?' } });
    expect(html.split('<details')[0]).toContain('Which version should the agent target?');
    expect(html).toContain('Input required');
    expect(html).toMatch(/<textarea[^>]*required/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Send answer and resume/);
    expect(html).toMatch(/<button((?!disabled)[^>])*>I fixed it — recheck saved work/);
    expect(html).not.toContain('(optional)');
  });

  it('preserves legacy diagnoses and requests, and excludes unavailable actions', () => {
    const manual: TaskRecovery = { kind: 'blocked', summary: 'Setup needs access.', details: 'Authentication expired.', actions: ['resume'] };
    const html = panel(manual, true);
    expect(html).toContain('Authentication expired.');
    expect(html).toMatch(/disabled[^>]*>I fixed it — recheck saved work/);
    expect(html).not.toContain('Fix and rerun');
    expect(html).not.toContain('<textarea');
    const old = panel({ kind: 'review', summary: 'Repair incomplete.', details: 'Review needs changes: Native dragging verification is missing.', actions: ['repair'] });
    expect(old.split('<details')[0]).toContain('Native dragging verification is missing.');
    const legacyGuidance = panel({ ...manual, actions: ['repair', 'resume'], guidance: { issue: 'Missing verification.', userRequest: 'Share the verification steps.' } });
    expect(legacyGuidance.split('<details')[0]).toContain('Share the verification steps.');
    expect(legacyGuidance).not.toMatch(/disabled[^>]*>Fix and rerun/);
  });
  it('shows separate setup counts, reassessment progress, and the final verification limit',()=>{
    const task={repair:{automatic:true,setup:{refreshNpmLockfile:false}},automaticRepair:{attempts:2,kind:'setup',setup:{attempts:1,stopped:'stalled'}}} as Task;
    expect(repairProgress(task)).toContain('setup repair attempt 1 of 2');expect(repairStopReason(task)).toContain('same failure');
    delete task.repair!.setup;task.automaticRepair!.kind='verification';task.automaticRepair!.reassessment={status:'running'};
    expect(repairProgress(task)).toContain('Boss is reviewing');
    task.automaticRepair!.reassessment={status:'repair'};task.automaticRepair!.attempts=4;task.automaticRepair!.stopped='limit';
    expect(repairProgress(task)).toContain('verification repair attempt 4 of 4');expect(repairStopReason(task)).toContain('including the revised approach from Boss');
  });
});
