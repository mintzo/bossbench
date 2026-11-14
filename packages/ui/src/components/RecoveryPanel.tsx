import React from 'react';
import type { RecoveryAction, Task, TaskRecovery } from '../../../contracts/src/index';
import { Icon } from './primitives';

export function RecoveryPanel({task,busy,instructions,onInstructions,onResolve,onSettings}:{
  task:Task;busy:boolean;instructions:string;onInstructions:(value:string)=>void;
  onResolve:(action:RecoveryAction,instructions?:string)=>void;onSettings:()=>void;
}) {
  const recovery:TaskRecovery=task.intervention?.recovery ?? {kind:'blocked',summary:'Resolve the issue below, then continue from the saved work.',details:task.intervention?.prompt || task.operation?.error || 'The previous run was interrupted.',actions:['resume']};
  return <section className="question-panel recovery-panel" aria-label="Fix task issue">
    <span className="section-kicker"><Icon name="alert" size={16}/> Choose how to fix this</span>
    <h3>{recovery.summary}</h3>
    {task.automaticRepair?.stopped && <p className="field-note">{task.automaticRepair.stopped==='limit'?'The worker tried two automatic repairs. Choose how to continue.':'Automatic repair stopped because the same checks failed without a code change.'}</p>}
    <p className="field-note">Completed work is preserved. Any repair must pass verification before the result is ready.</p>
    <details className="recovery-details"><summary>Failure details</summary><pre>{recovery.details}</pre></details>
    {recovery.actions.includes('repair') && <label className="recovery-guidance">Guidance for the agent (optional)<textarea aria-label="Repair guidance" rows={3} value={instructions} onChange={event=>onInstructions(event.target.value)} placeholder="Describe the correction or anything the agent should know…"/></label>}
    <div className="answer-choices">
      {recovery.actions.includes('extend-timeout') && recovery.nextTimeoutMs && <button className="primary-button" disabled={busy} onClick={()=>onResolve('extend-timeout')}>Allow {recovery.nextTimeoutMs/60000} minutes and continue</button>}
      {recovery.actions.includes('repair') && <button className={recovery.actions[0]==='repair'?'primary-button':'secondary-button'} disabled={busy} onClick={()=>onResolve('repair',instructions.trim() || undefined)}>Fix with agent</button>}
    </div>
    <div className="recovery-manual"><p>Prefer to fix it yourself? Adjust setup or verification commands in project settings, or correct the issue locally.</p><div className="answer-choices"><button className="secondary-button" disabled={busy} onClick={onSettings}>Project settings</button><button className="secondary-button" disabled={busy || !recovery.actions.includes('resume')} onClick={()=>onResolve('resume')}>Continue after my fix</button></div></div>
  </section>;
}
