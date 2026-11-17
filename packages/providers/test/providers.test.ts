import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CodexAdapter, FakeAdapter } from '../src/index.js';
import { command } from '../src/process.js';
import type { AgentEvent, AgentRunRequest, AgentSession } from '../../contracts/src/index.js';
import { ProcessResources } from '../../processes/src/index.js';
import { RepositoryService, git } from '../../git/src/index.js';

const fixture = fileURLToPath(new URL('./fixtures/app-server.mjs', import.meta.url));
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const request = (extra: Partial<AgentRunRequest> = {}): AgentRunRequest => ({ id: 'test', role: 'boss', cwd: tmpdir(), config: { provider: 'codex' }, prompt: 'Return the result.', outputSchema: { type: 'object' }, ...extra });
const mock = (mode = 'success') => new CodexAdapter({ executable: process.execPath, args: [fixture, mode], requestTimeoutMs: 2000, runTimeoutMs: 5000 });

describe('Codex adapter protocol', () => {
  it('resumes a worker across provider processes and counts only the new turn usage', async () => {
    let session: AgentSession | undefined;
    const onSession = async (value: AgentSession) => { session = structuredClone(value); };
    const first = await mock('sessions').run(request({role:'worker',onSession}));
    expect(first.structured).toEqual({resumed:false,sandbox:'workspaceWrite'});
    expect(session).toEqual({id:'thread',tokenUsage:{inputTokens:12,outputTokens:4,totalTokens:16},unfinished:false});
    const second = await mock('sessions').run(request({role:'worker',session,onSession,id:'repair'}));
    expect(second.structured).toEqual({resumed:true,sandbox:'workspaceWrite'});
    expect(second.usage).toMatchObject({totalTokens:16,inputTokens:12,outputTokens:4,source:'codex.thread.tokenUsage.delta'});
    expect(session?.tokenUsage?.totalTokens).toBe(32);
    // Even an accidental worker session argument cannot carry context into review.
    expect((await mock().run(request({role:'reviewer',session}))).usage?.totalTokens).toBe(16);
  });
  it('does not double count unknown usage after an interrupted session receipt',async()=>{
    const result=await mock('sessions').run(request({role:'worker',session:{id:'thread',unfinished:true},onSession:async()=>{}}));
    expect(result.structured).toMatchObject({resumed:true});
    expect(result.usage).toMatchObject({status:'unavailable'});
    expect(result.usage?.totalTokens).toBeUndefined();
  });
  it('starts fresh for a missing session, but does not hide resume permission errors',async()=>{
    const session={id:'missing',tokenUsage:{totalTokens:1000}};
    const onSession=async()=>{};
    const events:AgentEvent[]=[];
    const result=await mock('missing-session').run(request({role:'worker',session,onSession,onEvent:event=>events.push(event)}));
    expect(result.usage?.totalTokens).toBe(16);
    expect(events.some(event=>event.text?.includes('Saved worker session is unavailable'))).toBe(true);
    await expect(mock('resume-denied').run(request({role:'worker',session,onSession}))).rejects.toThrow('permission denied');
  });
  it('observes native command lifecycles without retaining output or changing token usage', async () => {
    const events: AgentEvent[] = [];
    const response = await mock('activity').run(request({ onEvent: event => events.push(event) }));
    expect(events.filter(event => event.activity?.id === 'command').map(event => event.activity)).toEqual([
      { id: 'command', label: 'Running command', detail: 'npm test', kind: 'tool', status: 'running' },
      { id: 'command', label: 'Running command', detail: 'npm test', kind: 'tool', status: 'failed' },
    ]);
    expect(JSON.stringify(events)).not.toContain('Private tool output');
    expect(response.usage?.totalTokens).toBe(16);
  });
  it('freezes provider defaults and preserves a stale account snapshot on refresh failure', async () => {
    const options = { executable: process.execPath, args: [fixture, 'success'], requestTimeoutMs: 2000 };
    const provider = new CodexAdapter(options);
    expect(await provider.resolveConfiguration({provider:'codex'})).toMatchObject({configuration:{provider:'codex',model:'test-model',effort:'low'}});
    const allowance = await provider.accountAllowance();
    expect(allowance).toMatchObject({status:'available',scope:'account',windows:[{id:'codex:primary',usedPercent:25,windowMinutes:300}]});
    expect(allowance.windows).toHaveLength(1); // Multi-bucket and legacy views represent the same meter.
    options.args = [fixture, 'quota-failed'];
    expect(await provider.accountAllowance()).toMatchObject({status:'stale',updatedAt:allowance.updatedAt,windows:allowance.windows});
  });
  it('uses discovered models, keeps Boss read-only, and does not sum repeated usage totals', async () => {
    const result = await mock().run(request());
    expect(result.structured).toEqual({ summary: 'ok', sandbox: 'readOnly' });
    expect(result.usage).toMatchObject({ status: 'measured', inputTokens: 12, outputTokens: 4, totalTokens: 16, model: 'test-model', measurementId: 'test' });
    expect(result.actualConfiguration).toEqual({ provider: 'codex', model: 'test-model', effort: 'low' });
  });
  it('confines a worker to the assigned workspace sandbox', async () => {
    expect((await mock().run(request({ role: 'worker' }))).structured).toMatchObject({ sandbox: 'workspaceWrite' });
  });
  it('runs the independent reviewer with the read-only sandbox', async () => {
    expect((await mock().run(request({ role: 'reviewer' }))).structured).toMatchObject({ sandbox: 'readOnly' });
  });
  it('uses repair reassessment instructions with the read-only Boss sandbox',async()=>{
    expect((await mock('reassessment').run(request({context:{mode:'repair-reassessment'}}))).structured).toEqual({summary:'ok',sandbox:'readOnly'});
  });
  it('injects only registered execution resources and records the owned provider process', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bossbench-provider-resources-')); dirs.push(root);
    const manager = new ProcessResources({ directory: root }); await manager.initialize();
    const lease = await manager.allocate({ projectId: 'project', taskId: 'task', attemptId: 'attempt' });
    try {
      const result = await mock('resources').run(request({ role: 'worker', env: lease.env, writableRoots: lease.writableRoots }));
      expect(result.structured).toEqual({ roots: [tmpdir(), join(tmpdir(), '.git'), lease.root], runId: lease.id, temp: lease.env.TMPDIR });
      const files = await readdir(join(root, 'manifests'));
      const record = JSON.parse(await readFile(join(root, 'manifests', files.find(file => file.endsWith('.json'))!), 'utf8'));
      expect(record).toMatchObject({ kind: 'provider', state: 'exited', projectId: 'project', taskId: 'task', leaseId: lease.id });
      await expect(mock().run(request({ role: 'worker', env: lease.env, writableRoots: ['/'] }))).rejects.toThrow('assigned');
    } finally { await manager.shutdown(); }
  });
  it('denies provider escalation instead of granting broad access', async () => {
    expect((await mock('approval').run(request())).structured).toEqual({ decision: 'decline' });
  });
  it('gives Codex detached-worktree Git roots without allowing shared refs or the main checkout',async()=>{
    const root=await realpath(await mkdtemp(join(tmpdir(),'bossbench-codex-worktree-')));dirs.push(root);
    const source=join(root,'source');await command('git',['init','-b','main',source]);
    await git(source,['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','--allow-empty','-m','Initial']);
    const service=new RepositoryService();const cwd=await service.createWorktree(source,join(root,'task'),await service.head(source));
    const result=await mock('resources').run(request({role:'worker',cwd}));
    const roots=(result.structured as {roots:string[]}).roots;
    expect(roots).toContain(await git(cwd,['rev-parse','--absolute-git-dir']));
    expect(roots).toContain(join(await git(cwd,['rev-parse','--git-common-dir']),'objects'));
    expect(roots).not.toContain(source);expect(roots).not.toContain(join(source,'.git'));
  });
  it('rejects incompatible configuration and malformed structured output', async () => {
    await expect(mock().run(request({ config: { provider: 'codex', model: 'unknown' } }))).rejects.toThrow('not in the installed provider catalog');
    await expect(mock().run(request({ config: { provider: 'codex', effort: 'unsupported' } }))).rejects.toThrow('not supported');
    await expect(mock('invalid').run(request())).rejects.toThrow('invalid structured result');
  });
  it('terminates the owned process before an interrupted run returns', async () => {
    const controller = new AbortController();
    let processId: number | undefined;
    const running = mock('hang').run(request({ signal: controller.signal, onEvent(event) { if (event.text?.startsWith('waiting:')) { processId = Number(event.text.split(':')[1]); controller.abort(); } } }));
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(processId).toBeGreaterThan(0);
    expect(() => process.kill(processId!, 0)).toThrow();
  });
});

describe('deterministic sample provider', () => {
  it('stops honestly when no revised repair approach is available',async()=>{
    const result=await new FakeAdapter().run(request({context:{mode:'repair-reassessment'},config:{provider:'fake'}}));
    expect(result.structured).toMatchObject({status:'stop',instructions:null,question:null});
  });
  it('asks a real planning question then produces a plan from the durable answer', async () => {
    const provider = new FakeAdapter();
    const first = await provider.run(request({ config: { provider: 'fake' }, context: { description: 'Choose an accent color for signup.' } }));
    expect(first.structured).toMatchObject({ question: { choices: ['Blue', 'Green', 'Purple'] } });
    const answered = await provider.run(request({ config: { provider: 'fake' }, context: { description: 'Choose an accent color for signup.', answers: [{ question: 'Color?', answer: 'Green' }] } }));
    expect(answered.structured).toMatchObject({ question: null });
  });
  it('creates an actual source commit and integrates the accepted delta into a separate candidate', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bossbench-provider-')); dirs.push(root);
    const source = join(root, 'source'); const candidate = join(root, 'candidate');
    await command('git', ['init', '-b', 'main', source]);
    await writeFile(join(source, 'index.html'), '<!doctype html><html><head><title>Sample</title></head><body><h1>Sample</h1></body></html>');
    const git = (args: string[]) => command('git', args, { cwd: source });
    await git(['add', 'index.html']);
    await git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Initial']);
    const base = (await git(['rev-parse', 'HEAD'])).trim();
    const provider = new FakeAdapter();
    const result = await provider.run(request({ role: 'worker', cwd: source, config: { provider: 'fake' }, context: { sampleProject: true, description: 'Add newsletter signup.', answers: [{ answer: 'Green' }] } }));
    const revision = (result.structured as { commit: string }).commit;
    expect(revision).not.toBe(base);
    expect(await readFile(join(source, 'index.html'), 'utf8')).toContain('aria-live="polite"');
    await new RepositoryService().createWorktree(source,candidate,base);
    const applied = await provider.run(request({ role: 'integrator', cwd: candidate, config: { provider: 'fake' }, context: { sampleProject: true, sourceCommit: revision, baseCommit: base, operationId: 'op-1' } }));
    expect((applied.structured as { commit: string }).commit).not.toBe(base);
    expect(await command('git', ['log', '-1', '--format=%B'], { cwd: candidate })).toContain('Bossbench-Operation: op-1');
    expect(await command('git', ['diff', revision, 'HEAD', '--exit-code'], { cwd: candidate })).toBe('');
  });
  it('refuses writes outside explicit sample projects', async () => {
    await expect(new FakeAdapter().run(request({ role: 'worker' }))).rejects.toThrow('explicit Bossbench sample project');
  });
});
