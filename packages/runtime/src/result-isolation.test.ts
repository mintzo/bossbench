import { randomUUID } from 'node:crypto';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentRunRequest, AppCommand, ProjectRecord } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { ProcessResources } from '../../processes/src/index.js';
import { claudeGitOperation } from '../../providers/src/claude-git.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { RecordsStore } from '../../records/src/index.js';
import { BossbenchRuntime } from './index.js';
import { resultCommits } from './result-isolation.js';

type Input<T> = T extends unknown ? Omit<T, 'commandId'> : never;
const commit = async (cwd:string, message:string) => {
  await git(cwd,['add','.']);
  await git(cwd,['-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m',message]);
  return git(cwd,['rev-parse','HEAD']);
};
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ioAAAAASUVORK5CYII=';

it.each(['automatic', 'after manual repair'])('repairs a task preview and capture %s while reusing verified application checks', async mode => {
  const directory = await mkdtemp('/private/tmp/bossbench-evidence-repair-');
  const checkLog = join(directory, 'checks');
  // Exercise real worktrees, previews, and captures without saving every
  // activity event to Git. The retained-record workflow is tested below.
  const records = new WeakMap<RecordsStore, ProjectRecord>();
  const load = vi.spyOn(RecordsStore.prototype, 'load').mockImplementation(async function (this: RecordsStore) {
    return structuredClone(records.get(this) ?? null);
  });
  const save = vi.spyOn(RecordsStore.prototype, 'save').mockImplementation(async function (this: RecordsStore, record) {
    records.set(this, structuredClone(record));
    return '0'.repeat(40);
  });
  const startPreview = mode === 'after manual repair'
    ? vi.spyOn(ProcessResources.prototype, 'startPreview').mockRejectedValueOnce(new Error('Preview listener ownership could not be verified.'))
    : undefined;
  class Presenter extends FakeAdapter {
    public workerRequests: AgentRunRequest[] = [];
    public application = '';
    public preview = '';

    override async run(request: AgentRunRequest) {
      if (request.role !== 'worker') return super.run(request);
      this.workerRequests.push(request);
      const attempt = this.workerRequests.length;
      if (attempt === 1) {
        await super.run(request);
        this.application = await git(request.cwd, ['rev-parse', 'HEAD']);
        await writeFile(join(request.cwd, 'preview.cjs'), "throw Error('Broken fixture startup');");
        await writeFile(join(request.cwd, 'capture.cjs'), "throw Error('Broken fixture capture');");
        await appendFile(join(request.cwd, '.gitignore'), '\nreview.png\n');
      } else if (attempt === 2) {
        expect(request.context?.repair).toMatchObject({ failure: expect.stringMatching(/Preview|preview/) });
        await writeFile(join(request.cwd, 'preview.cjs'), `require('node:http').createServer((req, res) => {
          if (req.url !== '/review?fixture=1') return res.writeHead(404).end();
          res.end('Fixture ready');
        }).listen(Number(process.env.PORT), '127.0.0.1');`);
      } else {
        expect(request.context?.repair).toMatchObject({
          automatic: true,
          failure: expect.stringContaining('Review capture failed'),
          review: { applicationCommit: this.application },
        });
        await writeFile(join(request.cwd, 'capture.cjs'), `fetch(process.env.BOSSBENCH_PREVIEW_URL).then(async response => {
          require('node:assert/strict').equal(await response.text(), 'Fixture ready');
          require('node:fs').writeFileSync('review.png', Buffer.from('${pixel}', 'base64'));
        }).catch(error => { console.error(error); process.exitCode = 1; });`);
      }
      this.preview = await commit(request.cwd, 'Prepare fixture evidence');
      const structured = {
        applicationCommit: this.application,
        summary: 'Review the signup',
        writtenResult: 'Signup with a fixture preview',
        presentation: {
          kind: 'visual',
          instructions: ['Open the fixture.'],
          artifacts: [{ path: 'review.png', label: 'Signup', caption: 'Fixture state' }],
          preview: { command: { command: 'node', args: ['preview.cjs'] }, path: '/review?fixture=1#signup' },
          capture: [{ command: 'node', args: ['capture.cjs'] }],
        },
      };
      return { text: JSON.stringify(structured), structured };
    }
  }
  const adapter = new Presenter();
  const runtime = new BossbenchRuntime({ dataDirectory: directory, adapters: [adapter] });
  const send = (command: Input<AppCommand>) => runtime.command({ ...command, commandId: randomUUID() } as AppCommand);
  try {
    await runtime.initialize();
    const project = (await send({ type: 'createSample', provider: 'fake' })).projects[0]!;
    await send({ type: 'updateRecipe', projectId: project.id, recipe: {
      check: [{ command: 'node', args: ['-e', `require('node:fs').appendFileSync(${JSON.stringify(checkLog)}, 'check\\n')`] }],
    } });
    const created = (await send({ type: 'createTask', projectId: project.id, description: 'Add a newsletter signup', start: true })).projects[0]!.tasks[0]!;
    const current = async () => (await runtime.snapshot()).projects[0]!.tasks[0]!;
    await runtime.waitForIdle();
    if (mode === 'after manual repair') {
      const blocked = await current();
      expect(blocked.execution).toBe('blocked');
      expect(adapter.workerRequests).toHaveLength(1);
      await send({ type: 'resolveRecovery', projectId: project.id, taskId: created.id, interventionId: blocked.intervention!.id, action: 'repair' });
      await runtime.waitForIdle();
    } else {
      expect(adapter.workerRequests[1]?.context?.repair).toMatchObject({
        automatic: true,
        review: { applicationCommit: adapter.application },
      });
    }
    const ready = await current();
    expect(ready.stage, ready.intervention?.prompt).toBe('results');
    expect(adapter.workerRequests).toHaveLength(3);
    expect(ready.result).toMatchObject({ sourceCommit: adapter.application, reviewSourceCommit: adapter.preview });
    expect(await readFile(checkLog, 'utf8')).toBe('check\n'.repeat(mode === 'automatic' ? 1 : 2));
    expect((await runtime.readArtifact(project.id, created.id, ready.result!.id, ready.result!.artifacts[0]!.path)).base64).toBe(pixel);
    const url = await runtime.getPreviewUrl(project.id, created.id, ready.result!.id);
    expect(url).toMatch(/\/review\?fixture=1#signup$/);
    expect(await (await fetch(url)).text()).toBe('Fixture ready');
  } finally {
    await runtime.shutdown();
    startPreview?.mockRestore();
    load.mockRestore();
    save.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
}, 180_000);

it('keeps review-only additions and edits out of completion, retains previews through retry, archive and import, and rejects results without a verified application boundary', async () => {
  const directory=await mkdtemp('/private/tmp/bossbench-review-isolation-');
  class Presenter extends FakeAdapter {
    workers=0; failReview=true; application=''; review=''; reviewerPaths:string[]=[];
    override async run(request:AgentRunRequest) {
      if(request.role==='reviewer') {
        this.reviewerPaths.push(request.cwd);
        await expect(readFile(join(request.cwd,'review.html'))).rejects.toMatchObject({code:'ENOENT'});
        expect(await readFile(join(request.cwd,'.gitignore'),'utf8')).not.toContain('review.png');
        if(this.failReview) {this.failReview=false;throw Error('Transient review connection lost');}
      }
      const response=await super.run(request);
      if(request.role==='worker') {
        this.workers++;
        this.application=await git(request.cwd,['rev-parse','HEAD']);
        await writeFile(join(request.cwd,'review.html'),'<p>Review-only fixture</p>');
        await writeFile(join(request.cwd,'review.cjs'),"const fs=require('node:fs');require('node:http').createServer((req,res)=>res.end(fs.readFileSync('index.html','utf8')+fs.readFileSync('review.html','utf8'))).listen(Number(process.env.PORT),'127.0.0.1');");
        await writeFile(join(request.cwd,'capture.cjs'),`require('node:fs').writeFileSync('review.png',Buffer.from('${pixel}','base64'));`);
        await appendFile(join(request.cwd,'.gitignore'),'\nreview.png\n');
        this.review=await commit(request.cwd,'Retain review scaffolding separately');
        response.structured={...response.structured as object,applicationCommit:this.application,presentation:{kind:'visual',instructions:['Try the signup in the labeled fixture.'],artifacts:[{path:'review.png',label:'Signup',caption:'Fixture state'}],preview:{command:{command:'node',args:['review.cjs']},path:'/review.html'},capture:[{command:'node',args:['capture.cjs']}],unavailableReason:null}};
      }
      return response;
    }
  }
  const adapter=new Presenter();
  let runtime=new BossbenchRuntime({dataDirectory:join(directory,'local'),adapters:[adapter]});
  const send=(command:Input<AppCommand>)=>runtime.command({...command,commandId:randomUUID()} as AppCommand);
  try {
    await runtime.initialize();const project=(await send({type:'createSample',provider:'fake'})).projects[0]!;
    await writeFile(join(project.repositoryPath,'.gitignore'),'node_modules/\n');await commit(project.repositoryPath,'Existing ignore rules');
    const originalIgnore=await readFile(join(project.repositoryPath,'.gitignore'),'utf8');
    await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['-e',"const fs=require('node:fs');if(fs.existsSync('review.html')||fs.readFileSync('.gitignore','utf8').includes('review.png'))process.exit(1)"]}]}});
    const created=(await send({type:'createTask',projectId:project.id,description:'Add a newsletter signup',start:true})).projects[0]!.tasks[0]!;
    await runtime.waitForIdle();
    expect((await runtime.snapshot()).projects[0]!.tasks[0]!.intervention?.prompt).toContain('Transient review connection lost');
    const firstReviewer = adapter.reviewerPaths[0]!;
    await writeFile(join(firstReviewer,'local.txt'),'Retain the changed checkout');
    const localCommit = await commit(firstReviewer,'Local work in the old verification checkout');
    await runtime.shutdown();runtime=new BossbenchRuntime({dataDirectory:join(directory,'local'),adapters:[adapter]});await runtime.initialize();
    await send({type:'retryTask',projectId:project.id,taskId:created.id});await runtime.waitForIdle();
    const ready=(await runtime.snapshot()).projects[0]!.tasks[0]!;
    expect(ready.stage,ready.intervention?.prompt).toBe('results');expect(adapter.workers).toBe(1);
    expect(adapter.reviewerPaths).toHaveLength(2);
    expect(adapter.reviewerPaths[1]).not.toBe(firstReviewer);
    expect(await git(firstReviewer,['rev-parse','HEAD'])).toBe(localCommit);
    const result=ready.result!;
    expect(result.sourceCommit).toBe(adapter.application);expect(result.reviewSourceCommit).toBe(adapter.review);expect(result.sourceCommit).not.toBe(result.reviewSourceCommit);
    expect((await runtime.resultFiles(project.id,created.id,result.id)).paths).toEqual(['index.html']);
    const diff = await runtime.resultDiff(project.id,created.id,result.id,'index.html');
    expect(diff.patch).toContain('diff --git a/index.html b/index.html');
    expect(diff.patch).not.toContain('diff --git a/preview');
    expect((await runtime.resultDiff(project.id,created.id,result.id,'*.html')).patch).toBe('');
    expect(await (await fetch(await runtime.getPreviewUrl(project.id,created.id,result.id))).text()).toContain('Review-only fixture');
    await send({type:'complete',projectId:project.id,taskId:created.id,resultId:result.id});await runtime.waitForIdle();
    const done=(await runtime.snapshot()).projects[0]!.tasks[0]!;expect(done.stage,done.intervention?.prompt).toBe('complete');
    expect(await readFile(join(project.repositoryPath,'index.html'),'utf8')).toContain('data-bossbench-result');
    expect(await readFile(join(project.repositoryPath,'.gitignore'),'utf8')).toBe(originalIgnore);
    for(const file of ['review.html','review.cjs','capture.cjs','review.png']) await expect(readFile(join(project.repositoryPath,file))).rejects.toMatchObject({code:'ENOENT'});
    await expect(git(project.repositoryPath,['merge-base','--is-ancestor',adapter.review,project.primaryBranch])).rejects.toThrow();
    await send({type:'archiveTask',projectId:project.id,taskId:created.id});
    const bundle=join(directory,'isolated.bundle');await runtime.exportProject(project.id,bundle);await runtime.shutdown();
    runtime=new BossbenchRuntime({dataDirectory:join(directory,'import-local'),adapters:[adapter]});await runtime.initialize();
    const imported=(await runtime.importProject(bundle,join(directory,'imported'))).projects[0]!;
    await send({type:'restoreTask',projectId:project.id,taskId:created.id});
    expect(await (await fetch(await runtime.getPreviewUrl(project.id,created.id,result.id))).text()).toContain('Review-only fixture');
    expect((await runtime.readArtifact(project.id,created.id,result.id,result.artifacts[0]!.path)).base64).toBe(pixel);
    await expect(readFile(join(imported.repositoryPath,'review.html'))).rejects.toMatchObject({code:'ENOENT'});
    await runtime.shutdown();
    // Missing boundary metadata must fail at the publication API, independently of UI controls.
    const store=new RecordsStore(imported.repositoryPath,join(directory,'record-fixture'));const record=(await store.load())!;const invalid=record.tasks[0]!;
    const mixed={...invalid.result!,id:'result-without-boundary',sourceCommit:adapter.review};delete mixed.reviewSourceCommit;
    invalid.result=mixed;invalid.resultHistory!.push(mixed);invalid.stage='results';invalid.integration='none';invalid.decision='approved';invalid.acceptedResultId=mixed.id;delete invalid.operation;
    record.revision++;await store.save(record,'Fixture: accepted result without a verified application boundary');
    runtime=new BossbenchRuntime({dataDirectory:join(directory,'import-local'),adapters:[adapter]});await runtime.initialize();
    const before=await git(imported.repositoryPath,['rev-parse','HEAD']);
    await expect(send({type:'complete',projectId:project.id,taskId:created.id,resultId:mixed.id})).rejects.toThrow('Review-only files must be separated');
    expect(await git(imported.repositoryPath,['rev-parse','HEAD'])).toBe(before);
    expect((await runtime.snapshot()).projects[0]!.tasks[0]!.operation).toBeUndefined();
    expect(await (await fetch(await runtime.getPreviewUrl(project.id,created.id,mixed.id))).text()).toContain('Review-only fixture');
  } finally {await runtime.shutdown();await rm(directory,{recursive:true,force:true});}
},180_000);

it('rejects missing, invalid, and unrelated application boundaries',async()=>{
  const directory=await mkdtemp('/private/tmp/bossbench-review-boundary-');
  try {
    await git(directory,['init','-b','main']);await writeFile(join(directory,'app.txt'),'base');const base=await commit(directory,'Base');
    await writeFile(join(directory,'app.txt'),'application');const source=await commit(directory,'Application');
    await writeFile(join(directory,'review.html'),'review');const reviewSource=await commit(directory,'Review');
    expect(await resultCommits(directory,base,source,true)).toEqual({source,reviewSource});
    await expect(resultCommits(directory,base,undefined,true)).rejects.toThrow('applicationCommit');
    await expect(resultCommits(directory,base,'HEAD',true)).rejects.toThrow('exact Git commit ID');
    await git(directory,['checkout','--detach',base]);await writeFile(join(directory,'other.txt'),'other');const unrelated=await commit(directory,'Other');
    await git(directory,['checkout','--detach',reviewSource]);
    await expect(resultCommits(directory,base,unrelated,true)).rejects.toThrow('must descend');
    await expect(resultCommits(directory,source,base,true)).rejects.toThrow('must descend');
    await git(directory,['checkout','--detach',source]);
    const request:AgentRunRequest={id:'review',role:'reviewer',cwd:directory,prompt:'Review',config:{provider:'claude'},context:{baseCommit:base,sourceCommit:source,reviewSourceCommit:reviewSource}};
    expect((await claudeGitOperation(request,{action:'source-diff'})).content[0]!.text).toContain('+application');
    expect((await claudeGitOperation(request,{action:'review-diff'})).content[0]!.text).toContain('review.html');
    expect((await claudeGitOperation(request,{action:'review-file',path:'review.html'})).content[0]!.text).toBe('review');
    expect((await claudeGitOperation(request,{action:'commit'})).isError).toBe(true);
    expect((await claudeGitOperation(request,{action:'review-file',path:'../private'})).isError).toBe(true);
    expect(await git(directory,['rev-parse','HEAD'])).toBe(source);

  } finally {await rm(directory,{recursive:true,force:true});}
});
