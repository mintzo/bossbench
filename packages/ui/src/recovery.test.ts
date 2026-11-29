import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Task, TaskRecovery } from '../../contracts/src/index';
import { RecoveryPanel } from './components/RecoveryPanel';
import { recoveryOptions, repairProgress, repairStopReason } from './recovery';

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
    expect(html).toMatch(/primary-button[^>]*>Allow 30 minutes and continue/);
    expect(html).toContain('Investigate the slow command');
    expect(html).toContain('Retry from saved progress');
    const capped = panel({ kind: 'timeout', summary: 'Command timed out.', details: 'Maximum limit', actions: ['extend-timeout', 'repair', 'resume'] });
    expect(capped).not.toContain('minutes and continue');
  });

  it('offers choices grounded in the open findings alongside custom instructions and an independent recheck', () => {
    const finding = {baseCommit:'base',sourceCommit:'source',reviewSourceCommit:'review',snapshot:'snapshot',issue:'Search misses roles and duplicates postings.',
      instructions:'Improve posting identity.',items:[{id:'duplicate',criterion:1,status:'partial' as const,issue:'One posting appears twice.',example:'Two links share the same posting number.'}]};
    const recovery: TaskRecovery = {kind:'review',summary:'Review paused',details:'Original review evidence',
      actions:['defer-review','repair','resume'],guidance:{issue:finding.issue,resolution:'agent',userRequest:''},reviewFinding:finding};
    const html = panel(recovery);
    for (const text of ['Continue with known issues','Prioritize this finding',finding.items[0]!.issue,'Recheck this revision','Write a different response','Original review evidence'])
      expect(html).toContain(text);
    expect(html).toContain('aria-label="Prioritize finding: One posting appears twice."');
    expect(recoveryOptions({} as Task,recovery).find(option=>option.action==='repair')?.instructions).toContain(finding.items[0]!.id);
  });

  it('submits the offered answer verbatim and keeps a free-text alternative', () => {
    const recovery: TaskRecovery = {kind:'setup',summary:'A version must be chosen.',details:'Version conflict',actions:['repair','resume'],
      guidance:{issue:'Two versions are supported.',resolution:'user',userRequest:'Which version should the agent target?',suggestedAnswers:['Keep version 2','Target version 3']}};
    expect(recoveryOptions({} as Task,recovery).slice(0,2)).toEqual(recovery.guidance!.suggestedAnswers!.map(answer=>({action:'repair',label:answer,instructions:answer})));
    expect(panel(recovery)).toContain('Retry project setup');
    expect(panel(recovery)).toContain('Your instructions');
    delete recovery.guidance!.suggestedAnswers;
    expect(panel(recovery)).toMatch(/<details class="recovery-guidance" open/);
    expect(panel(recovery)).toMatch(/<textarea[^>]*required/);
    expect(panel(recovery)).toMatch(/disabled[^>]*>Send and continue/);
  });

  it('keeps hard blockers on the recheck path, including when the user writes a note', () => {
    const html = panel({kind:'blocked',summary:'Setup needs access.',details:'Authentication expired.',actions:['resume']}, true);
    expect(html).toContain('Authentication expired.');
    expect(html).toMatch(/disabled[^>]*>Retry from saved progress/);
    expect(html).toMatch(/disabled[^>]*>Send and recheck/);
    expect(html).not.toContain('Continue with known issues');
    expect(html).not.toContain('Send and continue');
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
