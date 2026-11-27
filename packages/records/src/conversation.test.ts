import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BossConversation, ProjectRecord, Task } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { RecordsStore } from './index.js';
import { identity, STATE_REF } from './schema.js';
import { bossTaskThreadId, openBossThread } from '../../domain/src/boss-context.js';

const at='2026-11-14T10:00:00.000Z';
const conversation=():BossConversation=>({messages:[{id:'message_1',role:'user',content:'What is this project for?',createdAt:at},{id:'reply_1',role:'assistant',content:'We can discuss the project here without creating work.',inReplyTo:'message_1',createdAt:at}],turns:[{id:'turn_1',userMessageId:'message_1',status:'complete',configuration:{provider:'fake'},runIds:['run_1'],createdAt:at,finishedAt:at}],runs:[{id:'run_1',role:'boss',status:'complete',configuration:{provider:'fake'},startedAt:at,finishedAt:at,usage:{status:'measured',totalTokens:12}}]});
describe('portable project conversation',()=>{
  let root:string, repo:string,store:RecordsStore,record:ProjectRecord;
  beforeEach(async()=>{
    root=await mkdtemp('/private/tmp/bossbench-chat-records-');repo=join(root,'source');await mkdir(repo);
    await git(repo,['init','-b','main']);await writeFile(join(repo,'app.txt'),'Original\n');await git(repo,['add','app.txt']);await git(repo,['-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Initial']);
    store=new RecordsStore(repo,join(root,'local'));record={schemaVersion:2,id:'project_1',name:'Sample',primaryBranch:'main',defaults:{provider:'fake'},recipe:{check:[]},tasks:[],revision:1,commandIds:[],createdAt:at,conversation:conversation()};
  });
  afterEach(async()=>{await rm(root,{recursive:true,force:true});});
  it('retains general conversation and usage with zero tasks after deleting the original repository and importing a bundle',async()=>{
    const original=await git(repo,['rev-parse','main']);await store.save(record,'Record project discussion');expect((await store.load())!.tasks).toHaveLength(0);
    const transcript=await store.readText('.boss/conversations/boss.md');expect(transcript).toContain('What is this project for?');expect(transcript).toContain('without creating work');
    const bundle=join(root,'project.bundle');await store.exportBundle(bundle);await rm(repo,{recursive:true,force:true});await rm(join(root,'local'),{recursive:true,force:true});
    const imported=await RecordsStore.importBundle(bundle,join(root,'imported'));const recovered=await new RecordsStore(imported,join(root,'new-local')).load();
    expect(recovered).toEqual(record);expect(recovered!.conversation!.runs[0]!.usage!.totalTokens).toBe(12);expect(await git(imported,['rev-parse','main'])).toBe(original);
  },60000);
  it('saves a reply and its backlog task together, with the chat link surviving task archival',async()=>{
    await store.save(record,'Discuss first');
    const task:Task={id:'task_1',ticketId:'ticket_1',title:'Investigate slow startup',description:'Investigate startup later.',revision:1,createdAt:at,updatedAt:at,configuration:{provider:'fake'},stage:'backlog',execution:'idle',evidence:'pending',decision:'none',attention:'none',integration:'none',answers:[],runs:[],history:[]};
    record.tasks.push(task);record.revision++;
    record.conversation!.messages.push({id:'message_2',role:'user',content:'Put a startup investigation in the backlog.',createdAt:at},{id:'reply_2',role:'assistant',content:'Saved for later.',inReplyTo:'message_2',taskIds:['task_1'],createdAt:at});
    record.conversation!.turns.push({id:'turn_2',userMessageId:'message_2',configuration:{provider:'fake'},status:'complete',runIds:[],createdAt:at,finishedAt:at});
    await store.save(record,'Save linked backlog request');const loaded=(await store.load())!;expect(loaded.tasks[0]!.runs).toEqual([]);expect(loaded.conversation!.messages.at(-1)!.taskIds).toEqual(['task_1']);
    record.revision++;const archived=await store.archive(record,['task_1']);expect(archived.tasks).toEqual([]);expect(archived.conversation).toEqual(record.conversation);expect((await store.restore(archived,'task_1')).conversation).toEqual(record.conversation);
  },60000);
  it('rejects missing task links and edits or removal of saved messages and run attempts',async()=>{
    await store.save(record,'Save conversation');
    const edited=structuredClone(record);edited.revision++;edited.conversation!.messages[0]!.content='Silently changed intent';await expect(store.save(edited,'Rewrite')).rejects.toMatchObject({code:'CONVERSATION_IMMUTABLE'});
    const deleted={...record,revision:2,conversation:undefined};await expect(store.save(deleted,'Delete')).rejects.toMatchObject({code:'CONVERSATION_IMMUTABLE'});
    const invalid=structuredClone(record);invalid.revision++;invalid.conversation!.messages[1]!.taskIds=['missing_task'];await expect(store.save(invalid,'Bad link')).rejects.toMatchObject({code:'INVALID_RECORD'});
    const lostRun=structuredClone(record);lostRun.revision++;lostRun.conversation!.runs=[];lostRun.conversation!.turns[0]!.runIds=[];await expect(store.save(lostRun,'Lose usage')).rejects.toMatchObject({code:'CONVERSATION_IMMUTABLE'});
    expect(await store.load()).toEqual(record);
  });
  it('isolates portable transcripts, retains decisions on archive, and protects the action audit trail', async () => {
    const task: Task = { id:'item', ticketId:'ticket', title:'Local search', description:'Index project notes.', revision:1, createdAt:at, updatedAt:at,
      configuration:{provider:'fake'},stage:'backlog',execution:'idle',evidence:'pending',decision:'none',attention:'none',integration:'none',
      answers:[{question:'Which engine?',answer:'SQLite',interventionId:'engine'}],runs:[],history:[] };
    record.tasks.push(task);
    const thread = openBossThread(record, {type:'openBossConversation',commandId:'open',projectId:record.id,conversationId:bossTaskThreadId(task.id),kind:'task',taskId:task.id});
    const chat = record.conversation!;
    chat.turns.push({ id:'turn_2', conversationId:thread.id, userMessageId:'message_2', status:'complete', configuration:{provider:'fake'},runIds:[],createdAt:at,finishedAt:at });
    chat.messages.push({id:'message_2', role:'user', content:'Review the search index.',createdAt:at}, {id:'reply_2', role:'assistant', content:'The task specifies SQLite.',inReplyTo:'message_2',taskIds:['item'],createdAt:at});
    chat.activity = [{id:'event',turnId:'turn_2',kind:'inspectContext',label:'Read task',status:'succeeded',startedAt:at,finishedAt:at,taskIds:['item']}];
    await store.save(record, 'Save task discussion');
    expect((await store.readText('.boss/conversations/boss.md'))).not.toContain('search index');
    const transcript = await store.readText(`.boss/conversations/thread-${thread.id}.md`);
    expect(transcript).toContain('Review the search index.');
    expect(transcript).not.toContain('What is this project for?');
    const tamper = structuredClone(record);
    tamper.revision++;
    tamper.conversation!.activity![0].label = 'Changed claim';
    await expect(store.save(tamper, 'Change activity')).rejects.toMatchObject({ code:'CONVERSATION_IMMUTABLE' });
    const orphan = structuredClone(record);
    orphan.revision++;
    orphan.conversation!.turns[1].conversationId = 'absent';
    await expect(store.save(orphan,'Move turn to missing chat')).rejects.toMatchObject({code:'INVALID_RECORD'});
    record.revision++;
    const archived = await store.archive(record, ['item']);
    expect(archived.archives![0].answers).toEqual(task.answers);
    expect(archived.conversation).toEqual(chat);
    expect(await store.readText(`.boss/conversations/thread-${thread.id}.md`)).toContain('../archive/item.json');
    expect((await store.load())?.conversation).toEqual(chat);

    // Reopen an archive index written before project memory retained the decision list.
    const { answers: _, ...legacy } = archived.archives![0];
    const head = await git(repo, ['rev-parse', STATE_REF]);
    const env = {...identity, GIT_INDEX_FILE:join(root,'legacy-archive.index')};
    await git(repo, ['read-tree', head], {env});
    const blob = await git(repo, ['hash-object','-w','--stdin'], {input:JSON.stringify(legacy)});
    await git(repo, ['update-index','--cacheinfo',`100644,${blob},.boss/archive/item.json`], {env});
    const tree = await git(repo, ['write-tree'], {env});
    const commit = await git(repo, ['-c','commit.gpgSign=false','commit-tree',tree,'-p',head,'-m','Legacy archive index'], {env});
    await git(repo, ['update-ref',STATE_REF,commit,head]);
    const migrated = (await store.load())!;
    expect(migrated.archives![0].answers).toEqual(task.answers);
    await store.save({...migrated, revision:migrated.revision+1}, 'Retain old decisions in the current archive index');
    expect(JSON.parse(await store.readText('.boss/archive/item.json')).answers).toEqual(task.answers);
  },60000);
});
