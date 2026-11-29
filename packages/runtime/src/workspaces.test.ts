import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RepositoryService, git } from '../../git/src/index.js';
import { ProcessResources } from '../../processes/src/index.js';
import { TaskWorkspaces } from './workspaces.js';
import { WorkspacePreparation } from './preparation.js';

import { npmFixture } from '../test/npm-fixture.js';

describe('managed worktree environments',()=>{
  let root:string,repo:string,base:string,processes:ProcessResources;
  const service=new RepositoryService();
  beforeEach(async()=>{
    root=await mkdtemp('/private/tmp/bossbench-worktree-');repo=join(root,'source');await mkdir(repo);
    await git(repo,['init','-b','main']);await npmFixture(repo);base=await service.head(repo);
    processes=new ProcessResources({directory:join(root,'processes')});await processes.initialize();
  });
  afterEach(async()=>{await processes.shutdown();await rm(root,{recursive:true,force:true});});
  const recipe={check:[]};
  async function lease(){return processes.allocate({projectId:'project',taskId:'task',attemptId:'attempt'});}
  async function count(workspace:string){return (await readFile(join(workspace,'.setup-count'),'utf8')).trim().split('\n').length;}

  it('installs dependencies before use, reuses them across attempts, and repairs an incomplete install',async()=>{
    const workspace=await service.createWorktree(repo,join(root,'task'),base);
    const setup=new WorkspacePreparation(join(root,'environments'),processes);
    const first=await lease();await setup.prepare(workspace,recipe,first);
    expect(await count(workspace)).toBe(1);
    expect(await processes.run({command:{command:'node',args:['--input-type=module','-e',"import tool from 'fixture-tool'; if(tool!=='installed')process.exit(1)"]},cwd:workspace,lease:first})).toBe('');
    await expect(readFile(join(repo,'node_modules','.package-lock.json'))).rejects.toThrow();
    await setup.prepare(workspace,recipe,first);expect(await count(workspace)).toBe(1);
    const second=await lease();
    // A restarted runtime uses the receipt and installation, not an in-memory flag.
    await new WorkspacePreparation(join(root,'environments'),processes).prepare(workspace,recipe,second);
    expect(await count(workspace)).toBe(1);
    await rm(join(workspace,'node_modules','fixture-tool'));
    await setup.prepare(workspace,recipe,second);expect(await count(workspace)).toBe(2);
    const secondWorkspace=await service.createWorktree(repo,join(root,'second-task'),base);
    await setup.prepare(secondWorkspace,recipe,second);
    expect(await readFile(join(workspace,'.setup-cache'),'utf8')).toBe(await readFile(join(secondWorkspace,'.setup-cache'),'utf8'));
    expect(await count(secondWorkspace)).toBe(1);
  },60000);

  it('refreshes dependencies when the lockfile changes and retries failed setup',async()=>{
    const workspace=await service.createWorktree(repo,join(root,'task'),base);
    const setup=new WorkspacePreparation(join(root,'environments'),processes);const resource=await lease();
    await writeFile(join(workspace,'.fail-setup'),'fail');
    await expect(setup.prepare(workspace,recipe,resource)).rejects.toThrow(/Project preparation failed.*npm/s);
    await rm(join(workspace,'.fail-setup'));await setup.prepare(workspace,recipe,resource);expect(await count(workspace)).toBe(2);
    const lock=JSON.parse(await readFile(join(workspace,'package-lock.json'),'utf8'));lock.packages['vendor/tool'].version='1.0.1';
    await writeFile(join(workspace,'package-lock.json'),JSON.stringify(lock));
    await setup.prepare(workspace,recipe,resource);expect(await count(workspace)).toBe(3);
    await setup.prepare(workspace,{...recipe,dependencySetup:'manual'},resource);expect(await count(workspace)).toBe(3);
  },60000);

  it('prepares npm projects without a lockfile and projects with no dependencies',async()=>{
    const workspace=await service.createWorktree(repo,join(root,'task'),base);
    const setup=new WorkspacePreparation(join(root,'environments'),processes);const resource=await lease();
    await rm(join(workspace,'package-lock.json'));
    await setup.prepare(workspace,recipe,resource);await setup.prepare(workspace,recipe,resource);
    expect(await count(workspace)).toBe(1);await expect(readFile(join(workspace,'package-lock.json'))).rejects.toThrow();
    await writeFile(join(workspace,'package.json'),JSON.stringify({name:'empty',version:'1.0.0',type:'module'}));
    await rm(join(workspace,'node_modules'),{recursive:true,force:true});
    await setup.prepare(workspace,recipe,resource);await setup.prepare(workspace,recipe,resource);
  },60000);

  it('reuses a clean task worktree across restart and preserves dirty or outdated worktrees',async()=>{
    const directory=join(root,'task');let manager=new TaskWorkspaces(service);
    const first=await manager.acquire(repo,directory,'worker',base,{});
    await writeFile(join(first.path,'result.txt'),'saved work');await git(first.path,['add','result.txt']);await git(first.path,['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Result']);
    manager=new TaskWorkspaces(new RepositoryService());
    const next=await manager.acquire(repo,directory,'worker',base,{});expect(next.path).toBe(first.path);expect(next.reused).toBe(true);
    await writeFile(join(first.path,'draft.txt'),'unfinished');
    const fresh=await manager.acquire(repo,directory,'worker',base,{});expect(fresh.path).not.toBe(first.path);expect(await readFile(join(first.path,'draft.txt'),'utf8')).toBe('unfinished');
    await writeFile(join(repo,'external.txt'),'new base');await git(repo,['add','.']);await git(repo,['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Advance primary']);
    const advanced=await manager.acquire(repo,directory,'worker',await service.head(repo),{});expect(advanced.path).not.toBe(fresh.path);
    await manager.archive(repo,directory);
    expect(await readFile(join(first.path,'draft.txt'),'utf8')).toBe('unfinished');
    expect(await git(repo,['worktree','list','--porcelain'])).not.toContain(advanced.path);
  });

  it('resumes an archived clean worker from its exact commit after cleanup and restart', async () => {
    const directory = join(root, 'restored-task');
    const manager = new TaskWorkspaces(service);
    const worker = await manager.acquire(repo, directory, 'worker', base, {});
    await writeFile(join(worker.path, 'saved.txt'), 'Worker checkpoint');
    await git(worker.path, ['add', 'saved.txt']);
    await git(worker.path, ['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Checkpoint']);
    const head = await service.head(worker.path);
    worker.record.execution = { key: 'worker-attempt' };
    await worker.save();
    await manager.archive(repo, directory);
    const restarted = new TaskWorkspaces(new RepositoryService());
    const resumed = await restarted.resumeWorker(repo, directory, {}, 'worker-attempt', true);
    expect(resumed!.path).not.toBe(worker.path);
    expect(await service.head(resumed!.path)).toBe(head);
    expect(await readFile(join(resumed!.path, 'saved.txt'), 'utf8')).toBe('Worker checkpoint');
    expect((await restarted.resumeWorker(repo, directory, {}, 'worker-attempt'))!.path).toBe(resumed!.path);
  });

  it('resumes a saved review snapshot after an already-applied single cherry-pick',async()=>{
    const directory=join(root,'review-task'),manager=new TaskWorkspaces(service);
    const worker=await manager.acquire(repo,directory,'worker',base,{},base,false,'execution');
    const commitFile=async(cwd:string,name:string)=>{
      await writeFile(join(cwd,name),name);
      await git(cwd,['add',name]);
      await git(cwd,['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m',name]);
      return service.head(cwd);
    };
    const original=await commitFile(repo,'preview.txt');
    const application=await commitFile(worker.path,'app.txt');
    const review=await commitFile(worker.path,'preview.txt');
    await expect(git(worker.path,['cherry-pick',original])).rejects.toThrow();
    const resume=()=>manager.resumeWorker(repo,directory,{},'execution',true);
    worker.record.execution={key:'execution'};
    await worker.save();
    await expect(resume()).rejects.toThrow(/unfinished Git operation/);
    worker.record.result={sourceCommit:application,baseCommit:base,primaryBaseCommit:base,kind:'ticket',included:[],output:{summary:'Preview',writtenResult:'Saved review snapshot'}};
    await worker.save();
    await expect(resume()).rejects.toThrow(/unfinished Git operation/);
    worker.record.result.reviewSourceCommit=review;
    await worker.save();
    await writeFile(join(worker.path,'draft.txt'),'in progress');
    await expect(resume()).rejects.toThrow(/unfinished Git operation/);
    await rm(join(worker.path,'draft.txt'));
    const gitDir=await git(worker.path,['rev-parse','--absolute-git-dir']);
    await mkdir(join(gitDir,'sequencer'));
    await expect(resume()).rejects.toThrow(/unfinished Git operation/);
    await rm(join(gitDir,'sequencer'),{recursive:true});
    expect(await git(worker.path,['rev-parse','CHERRY_PICK_HEAD'])).toBe(original);
    expect((await resume())?.path).toBe(worker.path);
    expect(await service.head(worker.path)).toBe(review);
    expect(await service.changed(worker.path)).toBe(false);
    await expect(git(worker.path,['rev-parse','--verify','CHERRY_PICK_HEAD'])).rejects.toThrow();
    await expect(git(worker.path,['cherry-pick',application])).rejects.toThrow();
    await expect(resume()).rejects.toThrow(/unfinished Git operation/);
    expect(await git(worker.path,['rev-parse','CHERRY_PICK_HEAD'])).toBe(application);
  });

  it('keeps repair work intact and refuses missing, changed-scope, or busy worktrees',async()=>{
    const directory=join(root,'repair-task'),manager=new TaskWorkspaces(service),inputs={description:'Repair the existing task',included:[]};
    const first=await manager.acquire(repo,directory,'worker',base,inputs,base,false,'original');
    first.record.execution={key:'original',plan:{title:'Saved plan',summary:'Keep this plan',acceptanceCriteria:['Fix the issue'],steps:['Repair']}};await first.save();
    await writeFile(join(first.path,'draft.txt'),'Preserved draft');
    const resumed=await manager.resumeWorker(repo,directory,inputs,'reply-added',true);
    expect(resumed!.path).toBe(first.path);expect(resumed!.record.execution!.plan!.title).toBe('Saved plan');
    const record=await readFile(join(directory,'worker.json'),'utf8');
    await expect(manager.resumeWorker(repo,directory,{...inputs,included:['different-result']},'reply-added',true)).rejects.toThrow(/prerequisite results changed/);
    const gitDirectory=await git(first.path,['rev-parse','--absolute-git-dir']);
    await writeFile(join(gitDirectory,'MERGE_HEAD'),base+'\n');
    await expect(manager.resumeWorker(repo,directory,inputs,'reply-added',true)).rejects.toThrow(/unfinished Git operation/);
    await rm(join(gitDirectory,'MERGE_HEAD'));
    expect(await readFile(join(first.path,'draft.txt'),'utf8')).toBe('Preserved draft');
    await rm(first.path,{recursive:true});
    await expect(manager.resumeWorker(repo,directory,inputs,'reply-added',true)).rejects.toThrow(/unavailable/);
    expect(await readFile(join(directory,'worker.json'),'utf8')).toBe(record);
    await expect(manager.resumeWorker(repo,join(root,'missing'),inputs,'reply-added',true)).rejects.toThrow(/record is missing/);
  });

  it('recognizes a replayed review edit on changed file contents and restores its missing checkout', async () => {
    const commitText = async (cwd: string, contents: string) => {
      await writeFile(join(cwd, 'state.txt'), contents);
      await git(cwd, ['add', 'state.txt']);
      await git(cwd, ['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Update state']);
      return service.head(cwd);
    };
    const state = 'application\nline 2\nline 3\nline 4\nstorage=production\n';
    const start = await commitText(repo, state);
    const directory = join(root, 'replayed-review');
    const manager = new TaskWorkspaces(service);
    const worker = await manager.acquire(repo, directory, 'worker', start, {});
    const picked = await commitText(repo, state.replace('production','preview'));
    const updated = state.replace('application','repaired application');
    const app = await commitText(worker.path, updated);
    const review = await commitText(worker.path, updated.replace('production','preview'));
    worker.record.execution = {key:'attempt'};
    worker.record.result = {sourceCommit:app,reviewSourceCommit:review,baseCommit:start,primaryBaseCommit:start,kind:'ticket',included:[],output:{summary:'Preview',writtenResult:'Review the preview'}};
    await worker.save();
    await expect(git(worker.path, ['cherry-pick', picked])).rejects.toThrow();
    expect(await git(worker.path,['rev-parse','CHERRY_PICK_HEAD'])).toBe(picked);
    expect((await manager.resumeWorker(repo,directory,{},'attempt',true))?.path).toBe(worker.path);
    await expect(git(worker.path,['rev-parse','--verify','CHERRY_PICK_HEAD'])).rejects.toThrow();
    await service.removeWorktree(repo,worker.path);
    const restored = await manager.resumeWorker(repo,directory,{},'attempt',true);
    expect(restored?.path).not.toBe(worker.path);
    expect(await service.head(restored!.path)).toBe(review);
    expect(await service.head(repo)).toBe(picked);
  });
});
