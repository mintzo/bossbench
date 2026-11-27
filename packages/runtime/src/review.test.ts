import { describe, expect, it } from 'vitest';
import { parseReview, reviewCheckpoint, reviewStalled } from './review.js';
import { parseReassessment, reviewCompletionTest } from './reassessment.js';
import { RepairDecision, ReviewFailure, recoveryFor } from './recovery.js';
import type { Task } from '../../contracts/src/index.js';

describe('review and reassessment routing',()=>{
  const blocker = {id:'saved-progress',criterion:1,status:'new' as const,issue:'Progress disappears',example:'Complete a step and reload. Its checkbox becomes empty.'};
  const round = {baseCommit:'base',sourceCommit:'first',reviewSourceCommit:'first',snapshot:'tree',issue:blocker.issue,instructions:'Keep the checkoff',items:[blocker]};
  it('requires explicit closure, stable IDs and concrete examples for individual blockers',()=>{
    const pass = {passed:true,summary:'Verified reload',repairProgress:'resolved'};
    const resolved = {...blocker,status:'resolved',example:'The completed checkbox survives reload.'};
    for (const findings of [undefined, [], [blocker], [resolved,resolved], [{...resolved,criterion:2}], [{...resolved,example:' '}], [{...resolved,id:'renamed'}]])
      expect(()=>parseReview({...pass,findings},[round],2)).toThrow();
    expect(parseReview({...pass, findings:[resolved]},[round],2).passed).toBe(true);
    const fresh = {...blocker,id:'new-problem',criterion:2};
    expect(parseReview({passed:false,summary:'Separate regression', findings:[resolved,fresh]},[round],2).findings).toHaveLength(2);
    expect(()=>parseReview({passed:false,summary:'Bad criterion',findings:[resolved,fresh]},[round],1)).toThrow();
  });
  it('counts consecutive partial progress per criterion, including multiple blockers in one report',()=>{
    const partial = {...blocker,status:'partial' as const};
    const previous = {...round,items:[partial]};
    const other = {...previous,items:[{...partial,id:'other',criterion:2}]};
    const both = {...previous,items:[{...partial,issue:'Renamed headline'},...other.items]};
    expect(reviewCheckpoint([round,previous],both)).toEqual({criteria:[1],exhausted:false});
    expect(reviewCheckpoint([previous,other],previous).criteria).toEqual([]);
    const assessed = {...previous,reassessment:{criteria:[1],status:'repair' as const}};
    expect(reviewCheckpoint([previous,assessed],previous).criteria).toEqual([]);
    expect(reviewCheckpoint([previous,assessed,previous],both).exhausted).toBe(true);
  });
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
    expect(()=>reviewCompletionTest({instructions:'Try again.', completionTest:'  '})).toThrow(/completion test/);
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
