import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentRunRequest, AgentRunResponse, AppCommand } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { git } from '../../git/src/index.js';
import { BossbenchRuntime } from './index.js';
import { npmFixture } from '../test/npm-fixture.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
class AssemblyScopeAdapter extends FakeAdapter {
  assemblies:AgentRunRequest[]=[];dependentSawOnlyInputs=false;presentations:AgentRunRequest[]=[];
  override async run(request:AgentRunRequest):Promise<AgentRunResponse> {
    if(request.context?.mode==='result-presentation') {
      this.presentations.push(request);
      expect(await readFile(join(request.cwd,'combined.txt'),'utf8')).toBe('Alpha result\nBeta result\n');
      expect(await git(request.cwd,['ls-tree','--name-only','HEAD'])).not.toContain('review-only-');
      return {text:'The complete report is ready.',structured:{applicationCommit:await git(request.cwd,['rev-parse','HEAD']),summary:'The complete report is ready.',writtenResult:'Alpha result\nBeta result',presentation:{kind:'written',instructions:['Read the combined report.'],artifacts:[],capture:[],preview:null,unavailableReason:null}}};
    }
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
    const response=await super.run(request);
    if(request.role==='worker') {
      expect(await git(request.cwd,['ls-tree','--name-only','HEAD'])).not.toContain('review-only-');
      const applicationCommit=await git(request.cwd,['rev-parse','HEAD']);
      await writeFile(join(request.cwd,`review-only-${applicationCommit}.html`),'Ticket preview only');
      await git(request.cwd,['add','.']);await git(request.cwd,['commit','-m','Retain ticket preview']);
      response.structured={...response.structured as object,applicationCommit};
    }
    return response;
  }
}
it('assembles only prerequisites and completes an already-applied family without an empty application commit',async()=>{
  const directory=await mkdtemp('/private/tmp/bossbench-assembly-scope-');const adapter=new AssemblyScopeAdapter();const runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  try {
    await runtime.initialize();const project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
    const created=(await send({type:'createTask',projectId:project.id,description:'Delegated demo: assemble prerequisites before implementing the dependent output.',start:true})).projects[0]!.tasks[0]!;await runtime.waitForIdle();
    let snapshot=await runtime.snapshot();const parent=snapshot.projects[0]!.tasks.find(task=>task.id===created.id)!;expect(parent.stage,parent.intervention?.prompt).toBe('results');expect(adapter.dependentSawOnlyInputs).toBe(true);expect(adapter.assemblies.filter(request=>request.context?.assemblyKind==='prerequisite-inputs')).toHaveLength(1);
    expect(adapter.presentations).toHaveLength(1);
    expect(parent.result).toMatchObject({summary:'The complete report is ready.',writtenResult:'Alpha result\nBeta result',presentation:{kind:'written',instructions:['Read the combined report.']}});
    for(const childId of parent.childTaskIds!) {const child=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===childId)!;await send({type:'complete',projectId:project.id,taskId:child.id,resultId:child.result!.id});await runtime.waitForIdle();const done=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===childId)!;expect(done.stage,done.intervention?.prompt).toBe('complete');}
    expect(await git(project.repositoryPath,['ls-tree','--name-only','main'])).not.toContain('review-only-');
    const existingHead=await git(project.repositoryPath,['rev-parse','main']);const count=await git(project.repositoryPath,['rev-list','--count','main']);
    await send({type:'complete',projectId:project.id,taskId:parent.id,resultId:parent.result!.id});await runtime.waitForIdle();snapshot=await runtime.snapshot();const completed=snapshot.projects[0]!.tasks.find(task=>task.id===parent.id)!;
    expect(completed.stage,completed.intervention?.prompt).toBe('complete');expect(completed.operation!.appliedCommit).toBe(existingHead);expect(completed.operation!.checks.find(check=>check.command==='Independent integrated-result review')?.status).toBe('passed');expect(await git(project.repositoryPath,['rev-list','--count','main'])).toBe(count);expect(snapshot.scheduling!.queuedJobs).toBe(0);expect(snapshot.projects[0]!.tasks.every(task=>task.stage==='complete')).toBe(true);
  } finally {await runtime.shutdown();await rm(directory,{recursive:true,force:true});}
},300000);

it.each(['check-before-setup','interrupted','extra-change','decision'] as const)('verifies assembly before dependency setup and safely recovers %s',async mode=>{
  class InterruptedAssembly extends FakeAdapter {
    assemblies:AgentRunRequest[]=[];
    committed?:string;
    override async run(request:AgentRunRequest):Promise<AgentRunResponse> {
      if(request.context?.assemblyKind!=='combined-evidence')return super.run(request);
      this.assemblies.push(request);
      expect(request.prompt).toContain('Do not run dependency installation, builds, tests');
      await expect(readFile(join(request.cwd,'node_modules','fixture-tool','package.json'))).rejects.toMatchObject({code:'ENOENT'});
      if(mode==='decision')return {text:'Decision needed',structured:{status:'needs-decision',summary:'Cannot combine the supplied changes.',commit:null,question:{prompt:'Which conflicting behavior should be retained?',choices:[]}}};
      const result=await super.run(request);
      if(mode==='extra-change') {
        await writeFile(join(request.cwd,'unexpected.txt'),'Not part of any supplied ticket\n');
        await git(request.cwd,['add','unexpected.txt']);
        await git(request.cwd,['-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','--amend','--no-edit']);
      }
      this.committed=await git(request.cwd,['rev-parse','HEAD']);
      if(mode==='check-before-setup')return {text:'Dependencies missing',structured:{...(result.structured as object),status:'needs-decision',question:{prompt:'How should the missing dependencies be supplied?',choices:[]}}};
      throw new Error('Assembly connection lost after commit');
    }
  }
  const directory=await mkdtemp('/private/tmp/bossbench-assembly-recovery-');const adapter=new InterruptedAssembly();
  let runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  try {
    await runtime.initialize();const project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await npmFixture(project.repositoryPath);
    const primary=await git(project.repositoryPath,['rev-parse','HEAD']);
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['--input-type=module','-e',"import tool from 'fixture-tool';if(tool!=='installed')process.exit(1);console.log('Dependencies installed before verification')"]}]}});
    const created=(await send({type:'createTask',projectId:project.id,description:'Delegated demo: recover saved assembly.',start:true})).projects[0]!.tasks[0]!;await runtime.waitForIdle();
    let parent=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===created.id)!;
    if(mode==='interrupted' || mode==='extra-change') {
      expect(parent.execution,parent.intervention?.prompt).toBe('blocked');
      expect(parent.intervention!.prompt).toContain('Assembly connection lost');
      await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});await runtime.initialize();
      await send({type:'resolveRecovery',projectId:project.id,taskId:parent.id,interventionId:parent.intervention!.id,action:'resume'});await runtime.waitForIdle();
      parent=(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===created.id)!;
    }
    expect(adapter.assemblies).toHaveLength(1);
    const workspace=adapter.assemblies[0]!.cwd;
    if(mode==='extra-change' || mode==='decision') {
      expect(parent.execution).toBe('blocked');expect(parent.result).toBeUndefined();
      expect(parent.intervention!.prompt).toContain(mode==='decision'?'Which conflicting behavior':'changes more than the accepted result');
      await expect(readFile(join(workspace,'.setup-count'))).rejects.toMatchObject({code:'ENOENT'});
      if(mode==='extra-change')expect(await readFile(join(workspace,'unexpected.txt'),'utf8')).toBe('Not part of any supplied ticket\n');
    } else {
      expect(parent.stage,parent.intervention?.prompt).toBe('results');expect(parent.result!.sourceCommit).toBe(adapter.committed);
      expect(parent.result!.checks[0]).toMatchObject({status:'passed',output:'Dependencies installed before verification\n'});
      expect(await readFile(join(workspace,'.setup-count'),'utf8')).toBe('installed\n');
    }
    expect(await git(project.repositoryPath,['rev-parse','HEAD'])).toBe(primary);
  } finally {await runtime.shutdown();await rm(directory,{recursive:true,force:true});}
},180000);
