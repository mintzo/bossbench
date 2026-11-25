import React from 'react';
import type { RecoveryAction, Task } from '../../../contracts/src/index';
import { recoveryActionLabels, recoveryIssue, recoveryRequest, repairStopReason, taskRecovery } from '../recovery';
import { Icon } from './primitives';

export function RecoveryPanel({task,busy,instructions,onInstructions,onResolve,onSettings}:{
  task:Task;busy:boolean;instructions:string;onInstructions:(value:string)=>void;
  onResolve:(action:RecoveryAction,instructions?:string)=>void;onSettings:()=>void;
}) {
  const recovery = taskRecovery(task);
  return <section className="question-panel recovery-panel" aria-label="Fix task issue">
    <span className="section-kicker"><Icon name="alert" size={16}/> Needs attention</span>
    <div className="recovery-explanation"><h3>What is blocking this?</h3><p>{recoveryIssue(recovery)}</p></div>
    <div className="recovery-explanation"><h3>{recovery.guidance?.resolution==='agent' || (repairStopReason(task) && recovery.guidance?.resolution!=='user')?'How to continue':'What I need from you'}</h3><p>{recoveryRequest(recovery)}</p></div>
    {repairStopReason(task) && <p className="field-note">{repairStopReason(task)}</p>}
    <p className="field-note">Completed work is preserved. Any repair must pass verification before the result is ready.</p>
    {recovery.actions.includes('repair') && <label className="recovery-guidance">Your reply or guidance (optional)<textarea aria-label="Your reply or guidance" rows={3} value={instructions} onChange={event=>onInstructions(event.target.value)} placeholder="Answer the request above or tell the agent how to proceed…"/></label>}
    <div className="answer-choices">
      {recovery.actions.includes('extend-timeout') && recovery.nextTimeoutMs && <button className="primary-button" disabled={busy} onClick={()=>onResolve('extend-timeout')}>Allow {recovery.nextTimeoutMs/60000} minutes and continue</button>}
      {recovery.actions.includes('repair') && <button className={recovery.actions[0]==='repair'?'primary-button':'secondary-button'} disabled={busy} onClick={()=>onResolve('repair',instructions.trim() || undefined)}>{recoveryActionLabels.repair}</button>}
    </div>
    {recovery.actions.includes('repair') && <p className="field-note">Continue with agent sends your reply to the worker and reviewer. You can defer agent-planned tests to manual review; configured project checks still run.</p>}
    <div className="recovery-manual"><p>Already resolved the issue yourself? Recheck the saved work to continue.</p><div className="answer-choices"><button className="secondary-button" disabled={busy} onClick={onSettings}>Project settings</button><button className="secondary-button" disabled={busy || !recovery.actions.includes('resume')} onClick={()=>onResolve('resume')}>{recoveryActionLabels.resume}</button></div></div>
    <details className="recovery-details"><summary>Technical failure details</summary><pre>{recovery.details}</pre></details>
  </section>;
}
