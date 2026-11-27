import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRecord, ResultManifest, Task } from '../../contracts/src/index.js';
import { git, RepositoryService } from '../../git/src/index.js';
import * as gitModule from '../../git/src/index.js';
import { RecordsStore } from './index.js';
import { ARTIFACT_FILE_LIMIT } from './artifacts.js';

describe('portable evidence and archival',()=>{
  let directory:string,repo:string,workspace:string,store:RecordsStore,record:ProjectRecord,task:Task;
  const bytes=Buffer.from([0,255,13,10,1,128,0,42]);
  const commit=async(cwd:string,message:string)=>git(cwd,['-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m',message]);
  beforeEach(async()=>{
    directory=await mkdtemp('/private/tmp/bossbench-portable-');repo=path.join(directory,'source');workspace=path.join(directory,'worker');await mkdir(repo);
    await git(repo,['init','-b','main']);await writeFile(path.join(repo,'app.txt'),'Original\n');await git(repo,['add','app.txt']);await commit(repo,'Initial');
    const base=await git(repo,['rev-parse','HEAD']);const service=new RepositoryService();await service.createWorktree(repo,workspace,base);
    await writeFile(path.join(workspace,'unmerged.txt'),'Retain this worker result\n');await git(workspace,['add','unmerged.txt']);await commit(workspace,'Worker result');const source=await git(workspace,['rev-parse','HEAD']);await service.retainCommit(repo, source,'refs/bossbench/results/task_1/result_1');
    const at=new Date().toISOString();const result:ResultManifest={id:'result_1',taskId:'task_1',ticketId:'ticket_1',runId:'run_1',baseCommit:base,sourceCommit:source,summary:'Retained result',writtenResult:'Usable written evidence',checks:[],artifacts:[],createdAt:at};
    task={id:'task_1',ticketId:'ticket_1',title:'Retained outcome',description:'Keep history and evidence',revision:1,createdAt:at,updatedAt:at,configuration:{provider:'fake'},stage:'cancelled',execution:'idle',evidence:'ready',decision:'none',attention:'none',integration:'none',answers:[],history:[],runs:[{id:'run_1',role:'worker',status:'complete',configuration:{provider:'fake'},startedAt:at,finishedAt:at,usage:{status:'measured',totalTokens:123}}],result};
    record={schemaVersion:2,id:'project_1',name:'Portable sample',primaryBranch:'main',defaults:{provider:'fake'},recipe:{check:[]},tasks:[task],revision:1,commandIds:[],createdAt:at};store=new RecordsStore(repo,path.join(directory,'local'));await store.save(record,'Initial records');
    await writeFile(path.join(workspace,'proof.png'),bytes);task.result!.artifacts=await store.prepareArtifacts(task.id,result.id,workspace,['proof.png']);
    // Evidence preparation happens before first result publication in the runtime.
    const revised={...task.result!,id:'result_with_artifact',supersedesResultId:result.id};task.resultHistory=[{...result,artifacts:[]}];task.result=revised;record.revision++;await store.save(record,'Retain binary evidence');
  });
  afterEach(async()=>{vi.restoreAllMocks();await rm(directory,{recursive:true,force:true});});
  it('commits archive deletion and restores exact binary evidence, usage and unmerged code without local state',async()=>{
    await writeFile(path.join(repo,'app.txt'),'User draft\n');await git(repo,['add','app.txt']);const staged=await git(repo,['diff','--cached']);
    const source=task.result!.sourceCommit,artifact=task.result!.artifacts[0]!;
    record=await store.archive(record,[task.id]);expect(record.tasks).toHaveLength(0);expect(record.archives).toHaveLength(1);
    await expect(git(repo,['show',`bossbench/state:.boss/tasks/${task.id}/task.json`])).rejects.toThrow();
    expect(await store.readArchived(task.id)).toMatchObject({runs:[{usage:{totalTokens:123}}],result:{sourceCommit:source}});
    await rm(workspace,{recursive:true,force:true});await rm(path.join(directory,'local'),{recursive:true,force:true});store=new RecordsStore(repo,path.join(directory,'new-installation'));
    record=await store.restore((await store.load())!,task.id);
    expect(record.archives??[]).toEqual([]);expect(await store.readArtifact(artifact)).toEqual(bytes);
    expect(await git(repo,['show',`${source}:unmerged.txt`])).toBe('Retain this worker result');
    expect(await git(repo,['diff','--cached'])).toBe(staged);expect(await readFile(path.join(repo,'app.txt'),'utf8')).toBe('User draft\n');
    expect((await store.load())!.tasks[0]!.result!.id).toBe('result_with_artifact');
  },60000);
  it('shares cold usage reads and performs no Git I/O for unchanged archives', async () => {
    record = await store.archive(record, [task.id]);
    const reader = new RecordsStore(repo, path.join(directory, 'cold'));
    const reads = vi.spyOn(gitModule, 'git');
    const [first, concurrent] = await Promise.all([reader.archivedUsage(record.archives), reader.archivedUsage(record.archives)]);
    expect(first.archivedRuns).toEqual(task.runs);
    expect(concurrent).toEqual(first);
    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockClear();
    expect(await reader.archivedUsage(record.archives)).toEqual(first);
    expect(await store.archivedUsage(record.archives)).toEqual(first);
    expect(reads).not.toHaveBeenCalled();
    const restored = await store.restore(record, task.id);
    expect((await reader.archivedUsage(restored.archives)).archivedRuns).toEqual([]);
    restored.tasks[0]!.runs[0]!.usage!.totalTokens = 456;
    restored.revision++;
    const again = await store.archive(restored, [task.id]);
    expect((await reader.archivedUsage(again.archives)).archivedRuns[0]!.usage!.totalTokens).toBe(456);
  });
  it('restores an archived project and artifacts from a self-contained bundle after the original repository is gone',async()=>{
    record=await store.archive(record,[task.id]);const bundle=path.join(directory,'transfer.bossbench.bundle');await store.exportBundle(bundle);
    await expect(store.exportBundle(bundle)).rejects.toMatchObject({code:'EXPORT_EXISTS'});
    await rm(repo,{recursive:true,force:true});await rm(workspace,{recursive:true,force:true});const imported=await RecordsStore.importBundle(bundle,path.join(directory,'fresh'));
    const fresh=new RecordsStore(imported,path.join(directory,'fresh-local'));const restored=await fresh.restore((await fresh.load())!,task.id);
    expect(restored.tasks[0]!.runs[0]!.usage?.totalTokens).toBe(123);expect(await fresh.readArtifact(restored.tasks[0]!.result!.artifacts[0]!)).toEqual(bytes);
    expect(await git(imported,['rev-list','--count','main'])).toBe('1');expect(await git(imported,['remote'])).toBe('');
    expect(await git(imported,['show',`${restored.tasks[0]!.result!.sourceCommit}:unmerged.txt`])).toContain('Retain this worker result');
  },60000);
  it('leaves retained records active if the deletion transaction fails and permits safe retry',async()=>{
    const internal=store as unknown as {write(...args:unknown[]):Promise<string>};const write=internal.write.bind(store);
    vi.spyOn(internal,'write').mockImplementation((...args)=>args[1]==='Archive task records and retain restore references'?Promise.reject(new Error('Injected crash before deletion')):write(...args));
    await expect(store.archive(record,[task.id])).rejects.toThrow(/Injected/);expect((await store.load())!.tasks).toHaveLength(1);expect(await store.readArtifact(task.result!.artifacts[0]!)).toEqual(bytes);
    vi.restoreAllMocks();record=await store.archive((await store.load())!,[task.id]);expect(record.archives).toHaveLength(1);
    const stale={...record,revision:record.revision+1,tasks:[task]};await expect(store.save(stale,'Late worker callback')).rejects.toMatchObject({code:'INVALID_RECORD'});
  },60000);
  it('rejects active archival, incomplete task families and destination overwrites',async()=>{
    const running=structuredClone(record);running.tasks[0]!.execution='running';await expect(store.archive(running,[task.id])).rejects.toMatchObject({code:'TASK_BUSY'});
    const family=structuredClone(record);family.tasks[0]!.childTaskIds=['child_1'];await expect(store.archive(family,[task.id])).rejects.toMatchObject({code:'ARCHIVE_FAMILY'});
    const target=path.join(directory,'occupied');await mkdir(target);await writeFile(path.join(target,'keep.txt'),'Keep');
    await expect(RecordsStore.importBundle(path.join(directory,'missing.bundle'),target)).rejects.toMatchObject({code:'IMPORT_NOT_EMPTY'});expect(await readFile(path.join(target,'keep.txt'),'utf8')).toBe('Keep');
  },60000);
  it('rejects outside, symlinked, oversized and corrupt evidence without losing retained artifacts',async()=>{
    await writeFile(path.join(directory,'private.txt'),'Outside');await symlink(path.join(directory,'private.txt'),path.join(workspace,'link.txt'));
    await expect(store.prepareArtifacts(task.id,'bad',workspace,['../private.txt'])).rejects.toMatchObject({code:'INVALID_ARTIFACT'});
    await expect(store.prepareArtifacts(task.id,'bad',workspace,['link.txt'])).rejects.toMatchObject({code:'INVALID_ARTIFACT'});
    await writeFile(path.join(workspace,'large.bin'),Buffer.alloc(ARTIFACT_FILE_LIMIT+1));await expect(store.prepareArtifacts(task.id,'bad',workspace,['large.bin'])).rejects.toMatchObject({code:'ARTIFACT_LIMIT'});
    await expect(store.readArtifact({...task.result!.artifacts[0]!,sha256:'0'.repeat(64)})).rejects.toMatchObject({code:'ARTIFACT_CORRUPT'});expect(await store.readArtifact(task.result!.artifacts[0]!)).toEqual(bytes);
  },60000);
  it('retains immutable revision history and migrates v1 settings without silently inheriting new defaults',async()=>{
    const changed=structuredClone(record);changed.revision++;changed.tasks[0]!.result!.writtenResult='Altered';await expect(store.save(changed,'Rewrite accepted evidence')).rejects.toMatchObject({code:'RESULT_IMMUTABLE'});
    const missing=structuredClone(record);missing.revision++;missing.tasks[0]!.resultHistory=[];await expect(store.save(missing,'Drop history')).rejects.toMatchObject({code:'RESULT_IMMUTABLE'});
    await git(repo,['checkout','bossbench/state']);const projectFile=path.join(repo,'.boss/project.json');const old=JSON.parse(await readFile(projectFile,'utf8'));old.schemaVersion=1;await writeFile(projectFile,JSON.stringify(old));await git(repo,['add','.boss/project.json']);await commit(repo,'Legacy version 1 fixture');await git(repo,['checkout','main']);
    const migrated=(await store.load())!;expect(migrated.schemaVersion).toBe(2);expect(migrated.tasks[0]!.configurationMode).toBe('override');expect(migrated.tasks[0]!.configuration).toEqual({provider:'fake'});
    migrated.revision++;await store.save(migrated,'Upgrade schema');expect(JSON.parse(await store.readText('.boss/project.json')).schemaVersion).toBe(2);
  },60000);
});
