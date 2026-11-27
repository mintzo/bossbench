import { describe, expect, it } from 'vitest';
import { parseReview, reviewStalled } from './review.js';
import { parseReassessment } from './reassessment.js';
import { RepairDecision, ReviewFailure, recoveryFor } from './recovery.js';
import type { Task } from '../../contracts/src/index.js';

describe('review and reassessment routing',()=>{
  it('detects unchanged deliverables and returning defects independently of the latest wording or commit',()=>{
    const first={baseCommit:'base',sourceCommit:'first',reviewSourceCommit:'first',snapshot:'tree1',issue:'Title missing.',instructions:'Save title'};
    const second={...first,sourceCommit:'second',snapshot:'tree2',issue:'Encoding incorrect.'};
    expect(reviewStalled([first],{...second,snapshot:first.snapshot},'resolved')).toBe(true);
    expect(reviewStalled([first,second],{...first,snapshot:'tree3',issue:'TITLE missing!'},'resolved')).toBe(true);
    expect(reviewStalled([first],second,'resolved')).toBe(false);
    expect(reviewStalled([first],{...first,snapshot:'tree2'},'partial')).toBe(true);
    expect(reviewStalled([first],{...first,snapshot:'tree2',instructions:'Persist titles on the remaining import path.'},'partial')).toBe(false);
    expect(()=>parseReview({passed:true,summary:'Incomplete repair.',repairProgress:'stalled'})).toThrow();
  });
  it('accepts legacy reviews and actionable agent repairs without manufacturing a user question',()=>{
    expect(parseReview({passed:false,summary:'Missing regression.'}).guidance).toBeUndefined();
    expect(parseReview({passed:false,summary:'Missing regression.',guidance:{issue:'Queued transitions are lost.',impact:'Recent changes can disappear.',resolution:'agent',repairInstructions:'Handle queued events and test same-token login.',userRequest:null}}).guidance).toMatchObject({resolution:'agent',userRequest:'',impact:'Recent changes can disappear.'});
  });
  it('rejects a user blocker without a real question or an agent repair without instructions',()=>{
    for(const guidance of [
      {issue:'Missing access.',resolution:'user',userRequest:null,repairInstructions:null},
      {issue:'Missing regression.',resolution:'agent',userRequest:null,repairInstructions:null},
      {issue:'Bad routing.',resolution:'unknown',userRequest:'Click continue.'},
    ])expect(()=>parseReview({passed:false,summary:'Blocked',guidance})).toThrow();
    expect(()=>parseReassessment({status:'needs-input',summary:'Missing intent.',instructions:null,question:null})).toThrow();
    expect(()=>parseReassessment({status:'repair',summary:'Retry.',instructions:null,question:null})).toThrow();
  });
  it('allows an honest stop without inventing user input',()=>{
    expect(parseReassessment({status:'stop',summary:'No credible revised approach found.',instructions:null,question:null}).status).toBe('stop');
  });
  it('keeps publication guards authoritative over an agent repair recommendation',()=>{
    const task={stage:'applying',operation:{appliedCommit:'a'.repeat(40)}} as Task;
    const guidance={issue:'The authentication regression remains.',resolution:'agent' as const,userRequest:'',repairInstructions:'Fix the event handling.'};
    for(const error of [new RepairDecision(guidance),new ReviewFailure('Integrated result needs changes: authentication regression.','tree',undefined,guidance)]) {
      expect(recoveryFor(task,error.message,error).actions).toEqual(['resume']);
    }
  });
});
