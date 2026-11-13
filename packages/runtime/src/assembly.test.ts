import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentRunRequest, AgentRunResponse, AppCommand } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { git } from '../../git/src/index.js';
import { BossbenchRuntime } from './index.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
class AssemblyScopeAdapter extends FakeAdapter {
  assemblies:AgentRunRequest[]=[];dependentSawOnlyInputs=false;
  override async run(request:AgentRunRequest):Promise<AgentRunResponse> {
    if(request.role==='integrator' && Array.isArray(request.context?.sources)) {
      this.assemblies.push(request);
      if(request.context?.assemblyKind==='prerequisite-inputs') {
        const plan=JSON.stringify(request.context.plan);const description=String(request.context.description);
        if(plan.includes('Parallel demo: combined') || description.includes('Parallel demo: combined') || !request.prompt.includes('Do not implement a dependent ticket')) throw new Error('Prerequisite assembly leaked the pending implementation assignment.');
        expect(request.context.changedPaths).toEqual(['alpha.txt','beta.txt']);
      }
    }
    if(request.role==='worker' && request.context?.description==='Parallel demo: combined') {
      expect(await readFile(join(request.cwd,'alpha.txt'),'utf8')).toBe('Alpha result\n');expect(await readFile(join(request.cwd,'beta.txt'),'utf8')).toBe('Beta result\n');
      await expect(readFile(join(request.cwd,'combined.txt'))).rejects.toMatchObject({code:'ENOENT'});this.dependentSawOnlyInputs=true;
    }
    return super.run(request);
  }
}
it('assembles only prerequisites and completes an already-applied family without an empty application commit',async()=>{
  const directory=await mkdtemp('/private/tmp/bossbench-assembly-scope-');const adapter=new AssemblyScopeAdapter();const runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  try {
    await runtime.initialize();const project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
    const created=(await send({type:'createTask',projectId:project.id,description:'Delegated demo: assemble prerequisites before implementing the dependent output.',start:true})).projects[0]!.tasks[0]!;await runtime.waitForIdle();
    let snapshot=await runtime.snapshot();const parent=snapshot.projects[0]!.tasks.find(task=>task.id===created.id)!;expect(parent.stage,parent.intervention?.prompt).toBe('results');expect(adapter.dependentSawOnlyInputs).toBe(true);expect(adapter.assemblies.filter(request=>request.context?.assemblyKind==='prerequisite-inputs')).toHaveLength(1);
    for(const childId of parent.childTaskIds!) {const child=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===childId)!;await send({type:'complete',projectId:project.id,taskId:child.id,resultId:child.result!.id});await runtime.waitForIdle();const done=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===childId)!;expect(done.stage,done.intervention?.prompt).toBe('complete');}
    const existingHead=await git(project.repositoryPath,['rev-parse','main']);const count=await git(project.repositoryPath,['rev-list','--count','main']);
    await send({type:'complete',projectId:project.id,taskId:parent.id,resultId:parent.result!.id});await runtime.waitForIdle();snapshot=await runtime.snapshot();const completed=snapshot.projects[0]!.tasks.find(task=>task.id===parent.id)!;
    expect(completed.stage,completed.intervention?.prompt).toBe('complete');expect(completed.operation!.appliedCommit).toBe(existingHead);expect(completed.operation!.checks.find(check=>check.command==='Independent integrated-result review')?.status).toBe('passed');expect(await git(project.repositoryPath,['rev-list','--count','main'])).toBe(count);expect(snapshot.scheduling!.queuedJobs).toBe(0);expect(snapshot.projects[0]!.tasks.every(task=>task.stage==='complete')).toBe(true);
  } finally {await runtime.shutdown();await rm(directory,{recursive:true,force:true});}
},300000);
