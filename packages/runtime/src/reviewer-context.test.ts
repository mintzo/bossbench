import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentRunRequest, AgentRunResponse, AppCommand, BossPlan } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { git } from '../../git/src/index.js';
import { BossbenchRuntime } from './index.js';
import { userGuidance } from './guidance.js';
import { reviewScope } from './review.js';

it('includes a handoff-only repair patch and preserves its exact range when too large to inline',async()=>{
  const cwd=await mkdtemp('/private/tmp/bossbench-review-patch-');
  try {
    await git(cwd,['init','-b','main']);
    const commit=async(content:string)=>{
      await writeFile(join(cwd,'preview.txt'),content);
      await git(cwd,['add','preview.txt']);
      await git(cwd,['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Update preview']);
      return git(cwd,['rev-parse','HEAD']);
    };
    const source=await commit('original');
    const finding={baseCommit:source,sourceCommit:source,reviewSourceCommit:source,issue:'Preview is incomplete.',instructions:'Update the preview.',snapshot:'a'.repeat(64)};
    const handoff=await commit('updated preview');
    const small=await reviewScope(cwd,[finding],{...finding,reviewSourceCommit:handoff},'Full review');
    expect(small).toContain('+updated preview');
    const large=await commit('long preview'.repeat(4000));
    const oversized=await reviewScope(cwd,[finding],{...finding,reviewSourceCommit:large},'Full review');
    expect(oversized).toContain(`Inspect git diff ${source}..${large} by affected path`);
    expect(oversized).not.toContain('long preview');
  } finally {await rm(cwd,{recursive:true,force:true});}
});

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

it('retains manual-review decisions through repair, restart, combined review, and integration',async()=>{
  const instruction='No new browser tests; I will verify the browser behavior manually in review.';
  class ManualReviewer extends FakeAdapter {
    requests:AgentRunRequest[]=[];
    override async run(request:AgentRunRequest):Promise<AgentRunResponse> {
      this.requests.push(request);
      const guidance=request.context?.userGuidance as ReturnType<typeof userGuidance> | undefined;
      const deferred=guidance?.some(item=>item.answers.some(answer=>answer.answer===instruction));
      const description=request.context?.description;
      if(request.role==='reviewer' && description==='Parallel demo: alpha' && !deferred) {
        return {text:'Browser launch blocked.',structured:{passed:false,summary:'Browser launch blocked.',guidance:{issue:'Browser launch needs access.',resolution:'user',userRequest:'How should browser verification proceed?',repairInstructions:null}}};
      }
      const response=await super.run(request);
      if(request.role==='boss' && /delegated demo/i.test(String(description))) {
        (response.structured as BossPlan).tickets![0]!.steps.push('Run an automated browser smoke.');
      }
      if(request.role==='worker' && deferred) {
        (response.structured as {writtenResult:string}).writtenResult+=' Browser verification was deferred by the user and remains pending manual review.';
      }
      return response;
    }
  }
  const directory=await mkdtemp('/private/tmp/bossbench-manual-review-');const adapter=new ManualReviewer();
  let runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  try {
    await runtime.initialize();const project=(await send({type:'createSample',provider:'fake'})).projects[0]!;
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
    const parent=(await send({type:'createTask',projectId:project.id,description:'Delegated demo: manual browser review.',start:true})).projects[0]!.tasks[0]!;
    await runtime.waitForIdle();
    const alpha=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.description==='Parallel demo: alpha')!;
    expect(alpha.execution).toBe('blocked');
    await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});await runtime.initialize();
    await send({type:'resolveRecovery',projectId:project.id,taskId:alpha.id,interventionId:alpha.intervention!.id,action:'repair',instructions:instruction});await runtime.waitForIdle();
    const ready=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===parent.id)!;
    expect(ready.stage,ready.intervention?.prompt).toBe('results');
    expect(ready.result!.writtenResult).toContain('pending manual review');
    const repair=adapter.requests.findLast(request=>request.role==='worker' && request.context?.description==='Parallel demo: alpha')!;
    expect(repair.context!.plan).toEqual(alpha.plan);
    expect(repair.prompt).toContain('Later user decisions can revise agent-planned verification');
    const assertGuidance=(request:AgentRunRequest)=>{
      expect(request.context!.userGuidance).toEqual(expect.arrayContaining([expect.objectContaining({taskId:alpha.id,answers:expect.arrayContaining([expect.objectContaining({answer:instruction})])})]));
      expect(request.prompt).toContain(instruction);
    };
    assertGuidance(adapter.requests.findLast(request=>request.role==='reviewer' && request.context?.description==='Parallel demo: alpha')!);
    assertGuidance(adapter.requests.findLast(request=>request.role==='reviewer' && request.context?.description===parent.description)!);
    // A new primary forces independent integration review after restart.
    await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});await runtime.initialize();
    await writeFile(join(project.repositoryPath,'external.txt'),'Independent change\n');await git(project.repositoryPath,['add','external.txt']);await git(project.repositoryPath,['-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Advance main']);
    await send({type:'complete',projectId:project.id,taskId:ready.id,resultId:ready.result!.id});await runtime.waitForIdle();
    const complete=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===parent.id)!;
    expect(complete.stage,complete.intervention?.prompt).toBe('complete');
    assertGuidance(adapter.requests.findLast(request=>request.role==='reviewer' && request.context?.expectedBase)!);
  } finally {await runtime.shutdown();await rm(directory,{recursive:true,force:true});}
},300000);
