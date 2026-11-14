import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { ProcessResources, validateProviderResources } from '../src/index.js';

const serverScript = fileURLToPath(new URL('./fixtures/server.mjs', import.meta.url));
const managers: ProcessResources[] = []; const dirs: string[] = [];
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'bossbench-processes-')); dirs.push(root);
  const cwd = join(root, 'source'); await mkdir(cwd);
  const directory = join(root, 'resources');
  const manager = new ProcessResources({ directory, stopGraceMs: 100, killGraceMs: 1000 }); managers.push(manager); await manager.initialize();
  const lease = await manager.allocate({ projectId: 'project', taskId: 'task', attemptId: 'attempt' });
  return { root, directory, cwd, manager, lease };
}
afterEach(async () => { await Promise.all(managers.splice(0).map(manager => manager.shutdown())); await Promise.all(dirs.splice(0).map(path => rm(path, { force: true, recursive: true }))); });

describe('execution resource isolation', () => {
  it('honors complete provider environments and preserves only explicit native cache paths', async () => {
    const { manager, lease, cwd } = await setup(); const previous = process.env.BOSSBENCH_TEST_OMITTED;
    process.env.BOSSBENCH_TEST_OMITTED = 'must-not-be-resurrected';
    try {
      const owned = await manager.providerProcess(lease, {command:process.execPath,args:['-e',"console.log(JSON.stringify({omitted:process.env.BOSSBENCH_TEST_OMITTED,cache:process.env.XDG_CACHE_HOME,data:process.env.BOSSBENCH_RUN_DATA_DIR}))"],cwd,env:{XDG_CACHE_HOME:'/fixture/native-cache'},preserveNativeCache:true});
      let output=''; owned.child.stdout.on('data',chunk=>{output+=String(chunk);});await new Promise<void>(accept=>owned.child.stdout.once('end',accept));await owned.stop();
      expect(JSON.parse(output)).toEqual({cache:'/fixture/native-cache',data:lease.env.BOSSBENCH_RUN_DATA_DIR});
    } finally { if(previous===undefined)delete process.env.BOSSBENCH_TEST_OMITTED;else process.env.BOSSBENCH_TEST_OMITTED=previous; }
  });
  it('gives concurrent runs separate writable data, temp, browser and cache without changing the source', async () => {
    const { manager, lease, cwd } = await setup();
    const second = await manager.allocate({ projectId: 'project', taskId: 'other', attemptId: 'attempt' });
    const script = `const fs=require('node:fs'),p=require('node:path');for(const key of ['BOSSBENCH_RUN_DATA_DIR','BOSSBENCH_RUN_BROWSER_DIR','BOSSBENCH_RUN_CACHE_DIR','TMPDIR'])fs.writeFileSync(p.join(process.env[key],'state'),process.env.BOSSBENCH_RUN_ID);console.log(JSON.stringify({id:process.env.BOSSBENCH_RUN_ID,home:process.env.HOME}));`;
    const outputs = await Promise.all([lease, second].map(assigned => manager.run({ command: { command: 'node', args: ['-e', script] }, cwd, lease: assigned })));
    expect(outputs.map(output => JSON.parse(output).id)).toEqual([lease.id, second.id]);
    expect(outputs.map(output => JSON.parse(output).home)).toEqual([process.env.HOME, process.env.HOME]);
    for (const assigned of [lease, second]) for (const key of ['BOSSBENCH_RUN_DATA_DIR', 'BOSSBENCH_RUN_BROWSER_DIR', 'BOSSBENCH_RUN_CACHE_DIR', 'TMPDIR']) expect(await readFile(join(assigned.env[key]!, 'state'), 'utf8')).toBe(assigned.id);
    expect(await readdir(cwd)).toEqual([]);
    expect(validateProviderResources(lease.env, lease.writableRoots)).toEqual([lease.root]);
    expect(() => validateProviderResources(lease.env, ['/'])).toThrow('assigned');
    expect(() => validateProviderResources({ ...lease.env, HOME: '/' }, lease.writableRoots)).toThrow('Unrecognized');
  });
  it('starts distinct owned preview ports and shuts down both process groups', async () => {
    const { manager, lease, cwd } = await setup();
    const second = await manager.allocate({ projectId: 'project', taskId: 'other', attemptId: 'attempt' });
    const previews = await Promise.all([lease, second].map((assigned, index) => manager.startPreview({ key: `preview-${index}`, command: { command: 'node', args: [serverScript] }, cwd, lease: assigned, timeoutMs: 4000 })));
    expect(previews[0]!.port).not.toBe(previews[1]!.port);
    for (const preview of previews) expect(await (await fetch(preview.url)).json()).toMatchObject({ pid: preview.pid, run: preview.leaseId });
    await manager.shutdown();
    for (const preview of previews) expect(() => process.kill(preview.pid, 0)).toThrow();
  });
  it('deduplicates concurrent preview requests for the same task and lease', async () => {
    const { manager, lease, cwd } = await setup();
    const options = { key: 'same', command: { command: 'node', args: [serverScript] }, cwd, lease, timeoutMs: 4000 };
    const [first, second] = await Promise.all([manager.startPreview(options), manager.startPreview(options)]);
    expect(first.pid).toBe(second.pid); expect(first.port).toBe(second.port);
  });
  it('does not let a stale preview handle stop its replacement', async () => {
    const { manager, lease, cwd } = await setup();
    const options = { key: 'replaced', command: { command: 'node', args: [serverScript] }, cwd, lease, timeoutMs: 4000 };
    const first = await manager.startPreview(options); await first.stop();
    const second = await manager.startPreview(options); await first.stop();
    expect(first.pid).not.toBe(second.pid);
    expect(await (await fetch(second.url)).json()).toMatchObject({ pid: second.pid });
  });
  it('retries an already occupied requested port without disturbing its owner', async () => {
    const { manager, lease, cwd } = await setup();
    const foreign = createServer((_request, response) => response.end('foreign'));
    await new Promise<void>((accept, reject) => { foreign.once('error', reject); foreign.listen(0, '127.0.0.1', accept); });
    const address = foreign.address(); if (!address || typeof address === 'string') throw new Error('No test port');
    try {
      const preview = await manager.startPreview({ key: 'occupied', command: { command: 'node', args: [serverScript] }, cwd, lease, preferredPort: address.port, timeoutMs: 4000 });
      expect(preview.port).not.toBe(address.port);
      expect(await (await fetch(`http://127.0.0.1:${address.port}`)).text()).toBe('foreign');
    } finally { await new Promise<void>((accept, reject) => foreign.close(error => error ? reject(error) : accept())); }
  });
  it('retries a real bind collision during child startup and exposes ordinary startup failure', async () => {
    const { manager, lease, cwd } = await setup();
    const preview = await manager.startPreview({ key: 'contention', command: { command: 'node', args: [serverScript, '--contention'] }, cwd, lease, timeoutMs: 4000 });
    expect(await (await fetch(preview.url)).json()).toMatchObject({ pid: preview.pid });
    await expect(manager.startPreview({ key: 'failure', command: { command: 'node', args: [serverScript, '--fail'] }, cwd, lease, timeoutMs: 1000 })).rejects.toThrow('Intentional startup failure');
  });
  it('escalates shutdown for a child group that ignores SIGTERM', async () => {
    const { manager, lease, cwd } = await setup();
    const preview = await manager.startPreview({ key: 'stubborn', command: { command: 'node', args: [serverScript, '--ignore-term', '--child'] }, cwd, lease, timeoutMs: 4000 });
    const response = await (await fetch(preview.url)).json() as { descendant: number };
    const start = Date.now(); await preview.stop();
    expect(Date.now() - start).toBeLessThan(2000);
    expect(() => process.kill(preview.pid, 0)).toThrow();
    // The parent and inherited-stdio descendant must both close before stop returns.
    expect(() => process.kill(response.descendant, 0)).toThrow();
  });
  it('records unknown prior ownership without killing or duplicating a process', async () => {
    const { manager, lease, cwd, directory } = await setup();
    await writeFile(join(directory, 'manifests', 'unknown.json'), JSON.stringify({ schemaVersion: 1, id: 'unknown', leaseId: 'old', managerId: 'previous', launchToken: 'old-token', kind: 'preview', key: 'old-preview', cwd, command: 'node', startedAt: new Date().toISOString(), parentPid: 1, pid: process.pid, state: 'running' }));
    const issues = await manager.initialize();
    expect(issues).toEqual([expect.objectContaining({ processId: 'unknown', pid: process.pid })]);
    await expect(manager.startPreview({ key: 'old-preview', command: { command: 'node', args: [serverScript] }, cwd, lease })).rejects.toThrow('previous preview may still be alive');
    expect(() => process.kill(process.pid, 0)).not.toThrow();
  });
  it('retains unknown ownership when a dead launcher has surviving process-group children', async () => {
    const { manager, cwd, directory } = await setup();
    // This fixture owns the process group; the restarted manager intentionally does not.
    const launcher = spawn(process.execPath, ['-e', `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',"setInterval(()=>{},1000)"],{stdio:'ignore'});console.log(child.pid);setTimeout(()=>process.exit(0),100);`], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; launcher.stdout.on('data', chunk => { output += chunk; });
    await new Promise<void>((accept, reject) => { launcher.once('error', reject); launcher.once('close', () => accept()); });
    const descendant = Number(output.trim()); const group = launcher.pid!;
    try {
      expect(() => process.kill(group, 0)).toThrow();
      expect(() => process.kill(descendant, 0)).not.toThrow();
      await writeFile(join(directory, 'manifests', 'orphan-group.json'), JSON.stringify({ schemaVersion: 1, id: 'orphan-group', leaseId: 'old', managerId: 'previous', launchToken: 'old-token', kind: 'provider', projectId: 'project', taskId: 'task', attemptId: 'attempt', cwd, command: 'node', startedAt: new Date().toISOString(), parentPid: 1, pid: group, state: 'running' }));
      expect(await manager.initialize()).toEqual([expect.objectContaining({ processId: 'orphan-group', pid: group, projectId: 'project', taskId: 'task' })]);
      expect(await manager.reconcile()).toHaveLength(1);
      await manager.shutdown();
      expect(() => process.kill(descendant, 0)).not.toThrow();
    } finally {
      // Only the fixture that launched this group performs cleanup.
      try { process.kill(-group, 'SIGKILL'); } catch { /* Already gone. */ }
      for (let attempt = 0; attempt < 100; attempt++) {
        try { process.kill(-group, 0); await new Promise(accept => setTimeout(accept, 20)); } catch { break; }
      }
    }
    expect(await manager.reconcile()).toEqual([]);
  });
  it('interrupts a running command and records its final exit', async () => {
    const { manager, lease, cwd, directory } = await setup(); const abort = new AbortController();
    const running = manager.run({ command: { command: 'node', args: ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"] }, cwd, lease, signal: abort.signal });
    setTimeout(() => abort.abort(), 100);
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    const records = await Promise.all((await readdir(join(directory, 'manifests'))).filter(name => name.endsWith('.json')).map(async name => JSON.parse(await readFile(join(directory, 'manifests', name), 'utf8'))));
    expect(records).toHaveLength(1); expect(records[0]).toMatchObject({ state: 'exited', signal: 'SIGKILL' });
  });
  it('reports the full timed-out command and partial output after stopping its process', async () => {
    const { manager, lease, cwd, directory } = await setup();
    const script = join(cwd,'slow check.cjs');
    await writeFile(script,"console.log('last progress before timeout');console.error('diagnostic on stderr');process.on('SIGTERM',()=>{});setInterval(()=>{},1000);");
    const error = await manager.run({command:{command:'node',args:[script,'run','test']},cwd,lease,timeoutMs:1000}).catch(error=>error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('Command timed out after 1s: node');
    expect(error.message).toContain(`${JSON.stringify(script)} run test`);
    expect(error.message).toContain('last progress before timeout');
    expect(error.message).toContain('diagnostic on stderr');
    const records = await Promise.all((await readdir(join(directory,'manifests'))).map(async name=>JSON.parse(await readFile(join(directory,'manifests',name),'utf8'))));
    expect(records).toHaveLength(1);expect(records[0]).toMatchObject({state:'exited',signal:'SIGKILL'});
    expect(()=>process.kill(records[0].pid,0)).toThrow();
  });
  it('reaps background children even after their launch process has exited', async () => {
    const { manager, lease, cwd } = await setup();
    const output = await manager.run({ command: { command: 'node', args: ['-e', `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'});console.log(child.pid);setTimeout(()=>process.exit(0),100);`] }, cwd, lease });
    const descendant = Number(output.trim()); expect(descendant).toBeGreaterThan(0);
    expect(() => process.kill(descendant, 0)).toThrow();
    await manager.release(lease.id);
  });
});
