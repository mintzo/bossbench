import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest, AppCommand, BossChatResponse, ProjectView } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { RecordsStore } from '../../records/src/index.js';
import { ProcessResources } from '../../processes/src/index.js';
import { git } from '../../git/src/index.js';
import { BossbenchRuntime } from './index.js';
type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
class ObservedChat extends FakeAdapter {
  requests:AgentRunRequest[]=[];holdChat=false;holdWorker=false;writeDuringChat=false;private gates=new Map<()=>void,'chat'|'worker'>();
  chatResponse?: BossChatResponse;
  release(kind?:'chat'|'worker'){if(!kind||kind==='chat')this.holdChat=false;if(!kind||kind==='worker')this.holdWorker=false;for(const [release,type]of this.gates)if(!kind||kind===type)release();}
  override async run(request:AgentRunRequest){
    this.requests.push(request);const chat=request.context?.mode==='project-chat';
    if(chat)request.onEvent?.({type:'usage',usage:{status:'measured',totalTokens:25,measurementId:request.id}});
    if((chat&&this.holdChat)||(request.role==='worker'&&this.holdWorker))await new Promise<void>((resolve,reject)=>{const finish=()=>{this.gates.delete(finish);request.signal?.removeEventListener('abort',abort);resolve();};const abort=()=>{this.gates.delete(finish);request.signal?.removeEventListener('abort',abort);reject(new Error('Provider acknowledged stop.'));};this.gates.set(finish,chat?'chat':'worker');request.signal?.addEventListener('abort',abort,{once:true});if(request.signal?.aborted)abort();});
    if(chat&&this.writeDuringChat)await writeFile(join(request.cwd,'unauthorized.txt'),'This chat must remain read-only.\n');
    if (chat && this.chatResponse) return { text: this.chatResponse.reply, structured: this.chatResponse };
    return super.run(request);
  }
}
async function eventually(predicate:()=>Promise<boolean>|boolean){const deadline=Date.now()+60000;while(!await predicate()){if(Date.now()>deadline)throw new Error('Expected asynchronous state did not arrive.');await new Promise(resolve=>setTimeout(resolve,20));}}
describe('persistent Boss project conversation',()=>{
  let directory:string,runtime:BossbenchRuntime,project:ProjectView,adapter:ObservedChat;const instances=new Set<BossbenchRuntime>();
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  const view=async()=>(await runtime.snapshot()).projects.find(item=>item.id===project.id)!;
  async function start(){const instance=new BossbenchRuntime({dataDirectory:directory,adapters:[adapter]});instances.add(instance);await instance.initialize();return instance;}
  async function chat(message:string){await send({type:'sendBossMessage',projectId:project.id,message});await runtime.waitForIdle();return view();}
  beforeEach(async()=>{directory=await mkdtemp('/private/tmp/bossbench-chat-');adapter=new ObservedChat();runtime=await start();project=(await send({type:'createSample',provider:'fake'})).projects[0]!;await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});});
  afterEach(async()=>{adapter.release();vi.restoreAllMocks();for(const instance of instances)await instance.shutdown();instances.clear();await rm(directory,{recursive:true,force:true});});
  it('persists general discussion without tasks, then creates only linked requested backlog and started work',async()=>{
    const initial=await git(project.repositoryPath,['rev-parse','main']);let state=await chat('Hello');expect(state.tasks).toHaveLength(0);expect(state.conversation!.messages).toHaveLength(2);
    state=await chat('How would we fix a signup bug?');expect(state.tasks).toHaveLength(0);expect(state.conversation!.turns.every(turn=>turn.status==='complete')).toBe(true);
    const firstRunIds=state.conversation!.runs.map(run=>run.id);await runtime.shutdown();runtime=await start();expect((await view()).conversation!.runs.map(run=>run.id)).toEqual(firstRunIds);
    state=await chat('Save to backlog: investigate the signup button');expect(state.tasks).toHaveLength(1);expect(state.tasks[0]!.stage).toBe('backlog');expect(state.tasks[0]!.runs).toHaveLength(0);expect(state.conversation!.messages.at(-1)!.taskIds).toEqual([state.tasks[0]!.id]);
    state=await chat('Write a nonvisual written report about the sample');expect(state.tasks).toHaveLength(2);expect(state.tasks[1]!.stage,state.tasks[1]!.intervention?.prompt).toBe('results');expect(state.tasks[1]!.runs.map(run=>run.role)).toEqual(['boss','worker','reviewer']);expect(state.conversation!.runs.every(run=>run.role==='boss')).toBe(true);expect(state.conversation!.runs.at(-1)!.usage!.totalTokens).toBe(25);expect(await git(project.repositoryPath,['rev-parse','main'])).toBe(initial);
    const second=adapter.requests.filter(request=>request.context?.mode==='project-chat')[1]!;expect((second.context!.conversation as {role:string}[]).map(message=>message.role)).toEqual(['user','assistant','user']);expect(second.context!.project).toMatchObject({id:project.id,name:project.name,defaults:{provider:'fake'},recipe:{check:[]}});
  },180000);
  it('rolls back an unsaved initial message so a subsequent send cannot be stuck behind an orphan queue entry',async()=>{
    const save=RecordsStore.prototype.save;let fail=true;vi.spyOn(RecordsStore.prototype,'save').mockImplementation(function(this:RecordsStore,record,message){if(fail&&message==='Command: sendBossMessage'){fail=false;return Promise.reject(new Error('Injected metadata save failure.'));}return save.call(this,record,message);});
    const command={type:'sendBossMessage' as const,projectId:project.id,message:'Hello',commandId:randomUUID()};await expect(runtime.command(command)).rejects.toThrow(/save failure/);const failed=await view();expect(failed.conversation?.messages??[]).toHaveLength(0);expect(failed.conversation?.turns??[]).toHaveLength(0);expect(adapter.requests).toHaveLength(0);
    await runtime.command(command);await runtime.waitForIdle();expect((await view()).conversation!.turns).toHaveLength(1);expect((await view()).conversation!.turns[0]!.status).toBe('complete');expect((await runtime.snapshot()).scheduling!.queuedJobs).toBe(0);
  },90000);
  it('recognizes a committed reply after acknowledgment loss and never creates the linked task twice',async()=>{
    const save=RecordsStore.prototype.save;let fail=true;vi.spyOn(RecordsStore.prototype,'save').mockImplementation(async function(this:RecordsStore,record,message){const commit=await save.call(this,record,message);if(fail&&message==='Atomically record Boss reply and linked task intents'){fail=false;throw new Error('Lost commit acknowledgment.');}return commit;});
    const command={type:'sendBossMessage' as const,projectId:project.id,message:'Save to backlog: investigate the signup button',commandId:randomUUID()};await runtime.command(command);await runtime.waitForIdle();await runtime.command(command);let state=await view();expect(state.tasks).toHaveLength(1);expect(state.conversation!.messages).toHaveLength(2);expect(state.conversation!.turns[0]!.status).toBe('complete');expect(state.conversation!.messages[1]!.taskIds).toEqual([state.tasks[0]!.id]);
    await runtime.shutdown();runtime=await start();state=await view();expect(state.tasks).toHaveLength(1);expect(state.tasks[0]!.runs).toHaveLength(0);await expect(send({type:'retryBossMessage',projectId:project.id,turnId:state.conversation!.turns[0]!.id})).rejects.toThrow(/latest failed/);
  },120000);
  it('edits, starts, pauses, and archives the same task through chat with retained history', async () => {
    const task = (await send({ type: 'createTask', projectId: project.id, description: 'Draft a report', start: false })).projects[0]!.tasks[0]!;
    let state = await chat('Rename Draft a report to Sample overview');
    expect(state.tasks[0]).toMatchObject({ id: task.id, title: 'Sample overview', description: 'Draft a report', stage: 'backlog' });
    state = await chat('Update the brief for Sample overview to Prepare a nonvisual written report about this sample.');
    const description = 'Prepare a nonvisual written report about this sample.';
    expect(state.tasks[0]).toMatchObject({ id: task.id, description, runs: [] });

    adapter.holdWorker = true;
    await send({ type: 'sendBossMessage', projectId: project.id, message: 'Please start working on Sample overview' });
    await eventually(() => adapter.requests.some(request => request.role === 'worker'));
    state = await view();
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0]).toMatchObject({ id: task.id, title: 'Sample overview', stage: 'execution' });
    expect(state.conversation!.messages.at(-1)!.taskIds).toEqual([task.id]);

    state = await chat('Move it back to backlog');
    expect(state.tasks[0]).toMatchObject({ id: task.id, title: 'Sample overview', stage: 'backlog', execution: 'idle' });
    expect(state.tasks[0]!.runs.at(-1)?.status).toBe('interrupted');
    const archive = RecordsStore.prototype.archive;
    vi.spyOn(RecordsStore.prototype, 'archive').mockImplementationOnce(async function (this: RecordsStore, ...args) {
      await archive.apply(this, args);
      throw new Error('Lost archive acknowledgment.');
    });
    state = await chat('Remove Sample overview from the board');
    expect(state.conversation!.turns.at(-1)!.status).toBe('complete');
    expect(state.conversation!.messages.at(-1)!.taskIds).toEqual([task.id]);
    expect(state.tasks).toEqual([]);
    expect(state.archives).toMatchObject([{ id: task.id, title: 'Sample overview' }]);

    await runtime.shutdown();
    runtime = await start();
    state = (await send({ type: 'restoreTask', projectId: project.id, taskId: task.id })).projects[0]!;
    expect(state.tasks[0]).toMatchObject({ id: task.id, title: 'Sample overview', description, stage: 'backlog' });
    expect(state.tasks[0]!.runs.at(-1)?.status).toBe('interrupted');
    expect(state.conversation!.messages.at(-1)!.taskIds).toEqual([task.id]);
  }, 120000);
  it('rejects a task action batch with an invalid target before dispatching any work', async () => {
    const task = (await send({ type: 'createTask', projectId: project.id, description: 'Draft a report', start: false })).projects[0]!.tasks[0]!;
    adapter.chatResponse = { reply: 'I’ll start both tasks.', actions: [{ type: 'startTask', taskId: task.id }, { type: 'startTask', taskId: 'task-not-in-this-project' }] };
    const state = await chat('Start these two tasks');
    expect(state.conversation!.turns.at(-1)).toMatchObject({ status: 'failed', error: 'Task not found.' });
    expect(state.tasks[0]).toMatchObject({ id: task.id, stage: 'backlog', execution: 'idle', runs: [] });
    expect(adapter.requests.every(request => request.context?.mode === 'project-chat')).toBe(true);
  }, 90000);
  it('recovers an interrupted turn explicitly, preserving its user message, configuration and partial usage',async()=>{
    adapter.holdChat=true;await send({type:'sendBossMessage',projectId:project.id,message:'Save to backlog: investigate the signup button'});await eventually(()=>adapter.requests.some(request=>request.context?.mode==='project-chat'));const saved=(await view()).conversation!.turns[0]!;
    await runtime.shutdown();adapter.release();runtime=await start();let state=await view();expect(state.tasks).toHaveLength(0);expect(state.conversation!.messages).toHaveLength(1);expect(state.conversation!.turns[0]!.status).toBe('interrupted');expect(state.conversation!.runs[0]!.usage).toMatchObject({status:'partial',totalTokens:25});const calls=adapter.requests.length;await runtime.waitForIdle();expect(adapter.requests).toHaveLength(calls);
    await send({type:'retryBossMessage',projectId:project.id,turnId:saved.id});await runtime.waitForIdle();state=await view();expect(state.conversation!.turns[0]!.configuration).toEqual(saved.configuration);expect(state.conversation!.turns[0]!.runIds).toHaveLength(2);expect(state.conversation!.messages).toHaveLength(2);expect(state.tasks).toHaveLength(1);
  },120000);
  it('shares provider capacity with task work and processes queued messages in project order',async()=>{
    await send({type:'updateScheduling',projectId:project.id,projectLimit:2,globalLimit:2,providerLimits:{fake:1}});adapter.holdWorker=true;adapter.holdChat=true;await send({type:'createTask',projectId:project.id,description:'Prepare a nonvisual written report.',start:true});await eventually(()=>adapter.requests.some(request=>request.role==='worker'));
    await send({type:'sendBossMessage',projectId:project.id,message:'Hello'});await send({type:'sendBossMessage',projectId:project.id,message:'What is the project status?'});expect(adapter.requests.filter(request=>request.context?.mode==='project-chat')).toHaveLength(0);
    adapter.release('worker');await eventually(()=>adapter.requests.some(request=>request.context?.mode==='project-chat'));await send({type:'updateScheduling',projectId:project.id,projectLimit:2,globalLimit:4,providerLimits:{fake:4}});await new Promise(resolve=>setTimeout(resolve,30));expect(adapter.requests.filter(request=>request.context?.mode==='project-chat')).toHaveLength(1);expect((await view()).conversation!.turns[1]!.status).toBe('queued');
    adapter.release('chat');await runtime.waitForIdle();const chats=adapter.requests.filter(request=>request.context?.mode==='project-chat');expect(chats.map(request=>request.context!.message)).toEqual(['Hello','What is the project status?']);expect((chats[1]!.context!.conversation as {role:string}[]).map(message=>message.role)).toEqual(['user','assistant','user']);expect((await view()).tasks).toHaveLength(1);
  },180000);
  it('cancels an active turn before actions and frees its reservation only after the provider stops',async()=>{
    adapter.holdChat=true;await send({type:'sendBossMessage',projectId:project.id,message:'Save to backlog: investigate the signup button'});await eventually(()=>adapter.requests.some(request=>request.context?.mode==='project-chat'));const turn=(await view()).conversation!.turns[0]!;await send({type:'cancelBossMessage',projectId:project.id,turnId:turn.id});await runtime.waitForIdle();let state=await view();expect(state.conversation!.turns[0]!.status).toBe('cancelled');expect(state.conversation!.runs[0]!.status).toBe('interrupted');expect(state.conversation!.messages).toHaveLength(1);expect(state.tasks).toHaveLength(0);expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(0);adapter.release();state=await chat('Hello');expect(state.conversation!.turns[1]!.status).toBe('complete');
  },120000);
  it('finishes a persisted cancellation on restart only after previous process ownership is settled',async()=>{
    adapter.holdChat=true;await send({type:'sendBossMessage',projectId:project.id,message:'Save to backlog: investigate the signup button'});await eventually(()=>adapter.requests.some(request=>request.context?.mode==='project-chat'));const turn=(await view()).conversation!.turns[0]!;await send({type:'cancelBossMessage',projectId:project.id,turnId:turn.id});await runtime.waitForIdle();await runtime.shutdown();
    const store=new RecordsStore(project.repositoryPath,join(directory,'cancellation-checkpoint'));const checkpoint=(await store.load())!;const saved=checkpoint.conversation!.turns[0]!;delete saved.finishedAt;saved.error='Cancellation requested; waiting for the Boss process to stop.';checkpoint.conversation!.runs[0]!.status='running';delete checkpoint.conversation!.runs[0]!.finishedAt;checkpoint.revision++;await store.save(checkpoint,'Persist cancellation-before-acknowledgment fixture');
    adapter.release();runtime=await start();const recovered=await view();expect(recovered.conversation!.turns[0]!.status).toBe('cancelled');expect(recovered.conversation!.turns[0]!.finishedAt).toBeTruthy();expect(recovered.conversation!.turns[0]!.error).toBeUndefined();expect(recovered.conversation!.runs[0]!.status).toBe('interrupted');expect(recovered.tasks).toHaveLength(0);expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(0);
    await runtime.shutdown();const uncertain=(await store.load())!;const pending=uncertain.conversation!.turns[0]!;delete pending.finishedAt;pending.error='Cancellation requested; waiting for the Boss process to stop.';uncertain.conversation!.runs[0]!.status='running';uncertain.revision++;await store.save(uncertain,'Persist cancellation with unknown prior ownership');
    await writeFile(join(directory,'processes','manifests','orphan-chat.json'),JSON.stringify({schemaVersion:1,id:'orphan-chat',leaseId:'lease-chat',managerId:'previous-manager',launchToken:'orphan-launch',kind:'provider',projectId:project.id,taskId:pending.id,attemptId:'previous-attempt',cwd:project.repositoryPath,command:'fixture',startedAt:new Date().toISOString(),parentPid:0,pid:process.pid,state:'running'}));
    runtime=await start();const unknown=await view();expect(unknown.conversation!.turns[0]!.status).toBe('interrupted');expect(unknown.conversation!.turns[0]!.error).toMatch(/process.*running/);expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(1);await expect(send({type:'retryBossMessage',projectId:project.id,turnId:pending.id})).rejects.toThrow(/owns this turn/);expect(unknown.tasks).toHaveLength(0);
  },120000);
  it('rejects a chat that writes its snapshot and requires process release before committing any actions',async()=>{
    const initial=await git(project.repositoryPath,['rev-parse','main']);adapter.writeDuringChat=true;let state=await chat('Save to backlog: investigate the signup button');expect(state.conversation!.turns[0]!.status).toBe('failed');expect(state.conversation!.turns[0]!.error).toMatch(/read-only/);expect(state.tasks).toHaveLength(0);expect(await git(project.repositoryPath,['rev-parse','main'])).toBe(initial);
    adapter.writeDuringChat=false;const release=ProcessResources.prototype.release;let fail=true;vi.spyOn(ProcessResources.prototype,'release').mockImplementation(function(this:ProcessResources,leaseId){if(fail){fail=false;return Promise.reject(new Error('Injected unconfirmed shutdown.'));}return release.call(this,leaseId);});await send({type:'retryBossMessage',projectId:project.id,turnId:state.conversation!.turns[0]!.id});await runtime.waitForIdle();state=await view();expect(state.conversation!.turns[0]!.status).toBe('interrupted');expect(state.conversation!.turns[0]!.error).toMatch(/not stopped/);expect(state.tasks).toHaveLength(0);expect(state.conversation!.messages).toHaveLength(1);expect((await runtime.snapshot()).scheduling!.activeJobs).toBe(1);
  },120000);
});
