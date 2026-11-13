import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentRunRequest, AgentRunResponse, AppCommand } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { git } from '../../git/src/index.js';
import { BossbenchRuntime } from './index.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
type Review = {request:AgentRunRequest;head:string;changedPaths:string[]};
class BaselineReviewer extends FakeAdapter {
  reviews:Review[]=[];
  override async run(request:AgentRunRequest):Promise<AgentRunResponse> {
    if(request.role==='reviewer') {
      const context=request.context ?? {};const base=context.baseCommit,source=context.sourceCommit,primary=context.primaryBaseCommit;
      if(typeof base!=='string' || typeof source!=='string' || typeof primary!=='string') return {text:'Review requires explicit baseline and source revisions.',structured:{passed:false,summary:'Review requires explicit baseline and source revisions.'}};
      const head=await git(request.cwd,['rev-parse','HEAD']);
      const changedPaths=(await git(request.cwd,['diff','--name-only',`${base}..${source}`])).split('\n').filter(Boolean);
      this.reviews.push({request,head,changedPaths});
      if(head!==source || !request.prompt.includes(`${base}..${source}`) || !request.prompt.includes(`primaryBaseCommit=${primary}`)) return {text:'The review prompt does not identify its actual result delta.',structured:{passed:false,summary:'The review prompt does not identify its actual result delta.'}};
    }
    return super.run(request);
  }
}
it('provides actual ticket and current-primary review baselines, including isolated prerequisite assembly',async()=>{
  const directory=await mkdtemp('/private/tmp/bossbench-review-baseline-');const adapter=new BaselineReviewer();const runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  try {
    await runtime.initialize();const project=(await send({type:'createSample',provider:'fake'})).projects[0]!;
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
    const created=(await send({type:'createTask',projectId:project.id,description:'Delegated demo: review each ticket against its own baseline.',start:true})).projects[0]!.tasks[0]!;await runtime.waitForIdle();
    const ready=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===created.id)!;expect(ready.stage,ready.intervention?.prompt).toBe('results');
    const alpha=adapter.reviews.find(review=>review.request.context?.description==='Parallel demo: alpha')!;expect(alpha.changedPaths).toEqual(['alpha.txt']);expect(alpha.head).toBe(alpha.request.context!.sourceCommit);expect(alpha.request.context!.sourceCommit).not.toBe(alpha.request.context!.baseCommit);
    const dependent=adapter.reviews.find(review=>review.request.context?.description==='Parallel demo: combined')!;expect(dependent.changedPaths).toEqual(['combined.txt']);expect(dependent.request.context!.baseCommit).not.toBe(dependent.request.context!.primaryBaseCommit);expect(dependent.request.prompt).toMatch(/prerequisite/);
    await writeFile(join(project.repositoryPath,'external.txt'),'Independent current-primary change\n');await git(project.repositoryPath,['add','external.txt']);await git(project.repositoryPath,['-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Advance current primary before integration review']);const expectedBase=await git(project.repositoryPath,['rev-parse','HEAD']);
    await send({type:'complete',projectId:project.id,taskId:ready.id,resultId:ready.result!.id});await runtime.waitForIdle();const complete=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===ready.id)!;expect(complete.stage,complete.intervention?.prompt).toBe('complete');
    const integrated=adapter.reviews.find(review=>review.request.context?.expectedBase)!;expect(integrated.request.context).toMatchObject({expectedBase,baseCommit:expectedBase,primaryBaseCommit:expectedBase,acceptedBaseCommit:ready.result!.baseCommit,acceptedPrimaryBaseCommit:ready.result!.primaryBaseCommit,acceptedSourceCommit:ready.result!.sourceCommit});expect(integrated.head).toBe(complete.operation!.appliedCommit);expect(integrated.changedPaths).toEqual(['alpha.txt','beta.txt','combined.txt']);expect(integrated.request.prompt).toContain(`acceptedBaseCommit=${ready.result!.baseCommit}`);
  } finally {await runtime.shutdown();await rm(directory,{recursive:true,force:true});}
},300000);
