import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunRequest, AppCommand, ProjectView, Task } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { npmFixture } from '../test/npm-fixture.js';
import { BossbenchRuntime } from './index.js';

type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
class PreparedProvider extends FakeAdapter {
  requests: AgentRunRequest[]=[];
  failWorker=false;
  override async run(request:AgentRunRequest) {
    // Task implementation starts prepared; conversation and exact assembly read source.
    if(request.role!=='boss' && !request.context?.assemblyKind && request.context?.mode!=='setup-repair') expect(await readFile(join(request.cwd,'node_modules','fixture-tool','package.json'),'utf8')).toContain('fixture-tool');
    this.requests.push(request);
    if(request.role==='worker' && this.failWorker)throw new Error('Fixture interrupted worker');
    return super.run(request);
  }
}
describe('runtime worktree lifecycle',()=>{
  let root:string,runtime:BossbenchRuntime,provider:PreparedProvider,project:ProjectView;
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  const current=async(id:string)=>(await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===id)!;
  async function create(description:string):Promise<Task>{const snapshot=await send({type:'createTask',projectId:project.id,description,start:true});const id=snapshot.projects[0]!.tasks.at(-1)!.id;await runtime.waitForIdle();return current(id);}
  beforeEach(async()=>{
    root=await mkdtemp('/private/tmp/bossbench-worktree-runtime-');provider=new PreparedProvider();
    runtime=new BossbenchRuntime({dataDirectory:root,adapters:[provider]});await runtime.initialize();
    project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await npmFixture(project.repositoryPath);
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['--input-type=module','-e',"import tool from 'fixture-tool'; if(tool!=='installed')process.exit(1)"]}]}});
  });
  afterEach(async()=>{await runtime.shutdown();await rm(root,{recursive:true,force:true});});

  it('reports an unresolved setup repair and retries without reinstalling healthy dependencies',async()=>{
    await send({type:'updateRecipe',projectId:project.id,recipe:{prepare:[{command:'node',args:['-e',"throw new Error('setup fixture failure')"]}],check:[]}});
    let task=await create('Prepare a nonvisual written report.');
    expect(task.execution).toBe('blocked');expect(task.intervention!.prompt).toMatch(/Project preparation failed.*setup fixture failure/s);expect(provider.requests).toHaveLength(2);expect(provider.requests[1]!.context?.mode).toBe('setup-repair');
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
    await send({type:'retryTask',projectId:project.id,taskId:task.id});await runtime.waitForIdle();task=await current(task.id);
    expect(task.stage,task.intervention?.prompt).toBe('results');
    expect(await readFile(join(provider.requests[0]!.cwd,'.setup-count'),'utf8')).toBe('installed\n');
  },60000);

  it('keeps one task worktree across retries and revisions, then verifies in a prepared integration worktree',async()=>{
    provider.failWorker=true;let task=await create('Parallel demo: alpha');expect(task.execution,task.intervention?.prompt).toBe('blocked');
    const cwd=provider.requests.find(request=>request.role==='worker')!.cwd;
    await runtime.shutdown();provider.failWorker=false;
    runtime=new BossbenchRuntime({dataDirectory:root,adapters:[provider]});await runtime.initialize();
    await send({type:'retryTask',projectId:project.id,taskId:task.id});await runtime.waitForIdle();task=await current(task.id);expect(task.stage,task.intervention?.prompt).toBe('results');
    const original=task.result!;
    await send({type:'requestChanges',projectId:project.id,taskId:task.id,feedback:'Keep the existing alpha output and confirm its content.'});await runtime.waitForIdle();task=await current(task.id);expect(task.stage,task.intervention?.prompt).toBe('results');
    expect(provider.requests.filter(request=>request.role==='worker').every(request=>request.cwd===cwd)).toBe(true);
    expect(await readFile(join(cwd,'.setup-count'),'utf8')).toBe('installed\n');
    expect(task.result!.id).not.toBe(original.id);
    await send({type:'complete',projectId:project.id,taskId:task.id,resultId:task.result!.id});await runtime.waitForIdle();task=await current(task.id);expect(task.stage,task.intervention?.prompt).toBe('complete');
    const integration=provider.requests.find(request=>request.role==='integrator')!.cwd;expect(integration).not.toBe(cwd);
    expect(await readFile(join(project.repositoryPath,'alpha.txt'),'utf8')).toBe('Alpha result\n');
    for(const request of provider.requests) {
      expect(await git(request.cwd,['rev-parse','--git-common-dir'])).toBe(join(project.repositoryPath,'.git'));
      expect(await git(request.cwd,['rev-parse','--abbrev-ref','HEAD'])).toBe('HEAD');
    }
    await send({type:'archiveTask',projectId:project.id,taskId:task.id});
    await runtime.waitForIdle();
    expect(await git(project.repositoryPath,['worktree','list','--porcelain'])).not.toContain(cwd);
  },120000);

  it('prepares dependent assembly, combined results, and final integration',async()=>{
    let task=await create('Delegated demo: prepare alpha, beta, and combined.');
    expect(task.stage,task.intervention?.prompt).toBe('results');
    expect(task.result!.includedResults).toHaveLength(3);
    const integrators=provider.requests.filter(request=>request.role==='integrator');expect(integrators.length).toBeGreaterThanOrEqual(2);
    await send({type:'complete',projectId:project.id,taskId:task.id,resultId:task.result!.id});await runtime.waitForIdle();task=await current(task.id);
    expect(task.stage,task.intervention?.prompt).toBe('complete');
    expect(await readFile(join(project.repositoryPath,'combined.txt'),'utf8')).toBe('Alpha result\nBeta result\n');
  },120000);

  it('reuses a read-only chat worktree without installing dependencies at the same project revision',async()=>{
    for(const message of ['What does this project do?','Explain the project structure.']) {
      await send({type:'sendBossMessage',projectId:project.id,message});await runtime.waitForIdle();
    }
    const chats=provider.requests.filter(request=>request.context?.mode==='project-chat');expect(chats).toHaveLength(2);
    expect(chats[0]!.cwd).toBe(chats[1]!.cwd);
    await expect(readFile(join(chats[0]!.cwd,'.setup-count'),'utf8')).rejects.toMatchObject({code:'ENOENT'});
    await expect(readFile(join(chats[0]!.cwd,'node_modules','fixture-tool','package.json'),'utf8')).rejects.toMatchObject({code:'ENOENT'});
    expect(await git(chats[0]!.cwd,['rev-parse','--git-common-dir'])).toBe(join(project.repositoryPath,'.git'));
  },60000);

  it.each(['dependencies','prepare'] as const)('allows discussion and backlog creation with broken %s, but blocks execution',async failure=>{
    const failScript="throw new Error('setup fixture failure')";
    if(failure==='dependencies') {
      await writeFile(join(project.repositoryPath,'setup.mjs'),failScript);
      await git(project.repositoryPath,['add','setup.mjs']);
      await git(project.repositoryPath,['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Break fixture dependency setup']);
    }
    const recipe={check:[],prepare:[{command:'node',args:['-e',failScript]}]};
    await send({type:'updateRecipe',projectId:project.id,recipe});
    await send({type:'sendBossMessage',projectId:project.id,message:'What does this project do?'});await runtime.waitForIdle();
    // Saving the settings from the chat must not make setup a prerequisite for a reply.
    await send({type:'updateDefaults',projectId:project.id,configuration:project.defaults});
    await send({type:'updateScheduling',projectId:project.id,projectLimit:2,globalLimit:4,providerLimits:{}});
    await send({type:'updateRecipe',projectId:project.id,recipe});
    await send({type:'sendBossMessage',projectId:project.id,message:'Save to backlog: prepare a nonvisual written report.'});await runtime.waitForIdle();
    const state=(await runtime.snapshot()).projects[0]!;
    expect(state.conversation!.turns.map(turn=>({status:turn.status,error:turn.error}))).toEqual([{status:'complete'},{status:'complete'}]);
    expect(state.tasks).toHaveLength(1);
    const task=state.tasks[0]!;expect(task.stage).toBe('backlog');expect(task.runs).toHaveLength(0);
    expect(state.conversation!.messages.at(-1)!.taskIds).toEqual([task.id]);
    expect(provider.requests).toHaveLength(2);
    for(const request of provider.requests) {
      expect(request.context?.mode).toBe('project-chat');
      await expect(readFile(join(request.cwd,'node_modules','fixture-tool','package.json'),'utf8')).rejects.toMatchObject({code:'ENOENT'});
    }
    await send({type:'startTask',projectId:project.id,taskId:task.id});await runtime.waitForIdle();
    const started=await current(task.id);
    expect(started.execution).toBe('blocked');expect(started.intervention!.prompt).toMatch(/Project preparation failed.*setup fixture failure/s);
    expect(provider.requests).toHaveLength(4);expect(provider.requests[3]!.context?.mode).toBe('setup-repair');
  },60000);
});
