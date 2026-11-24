import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { RecordsStore } from '../../records/src/index.js';
import { BossbenchRuntime } from './index.js';
import { createSampleRepository } from './sample.js';

describe('project metadata', () => {
  let directory: string;
  let runtime: BossbenchRuntime;
  const createRuntime = () => new BossbenchRuntime({ dataDirectory: join(directory, 'runtime'), adapters: [new FakeAdapter()] });

  beforeEach(async () => {
    directory = await mkdtemp('/private/tmp/bossbench-project-metadata-');
    runtime = createRuntime();
    await runtime.initialize();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await runtime.shutdown();
    await rm(directory, { recursive: true, force: true });
  });

  it('saves a display name independently of the folder, tasks, and project settings', async () => {
    const path = join(directory, 'folder-name');
    await createSampleRepository(path);
    const connect = () => runtime.command({ type: 'connectProject', commandId: randomUUID(), path, provider: 'codex' });
    const [connected] = (await connect()).projects;
    expect(connected.name).toBe('folder-name');
    const projectId = connected.id;
    const [original] = (await runtime.command({ type: 'createTask', commandId: randomUUID(), projectId, description: 'Keep this task', start: false })).projects;
    const rename = { type: 'renameProject' as const, commandId: randomUUID(), projectId, name: '  Field Notes 東京  ' };
    await expect(runtime.command({ ...rename, name: ' \t ' })).rejects.toThrow();

    vi.spyOn(RecordsStore.prototype, 'save').mockRejectedValueOnce(new Error('Could not save project records'));
    await expect(runtime.command(rename)).rejects.toThrow('Could not save project records');
    expect((await runtime.snapshot()).projects[0]).toEqual(original);

    const [renamed] = (await runtime.command(rename)).projects;
    expect(renamed).toEqual({ ...original, name: 'Field Notes 東京', revision: original.revision + 1, commandIds: [...original.commandIds, rename.commandId] });
    expect((await runtime.command(rename)).projects[0]).toEqual(renamed);

    await runtime.shutdown();
    runtime = createRuntime();
    await runtime.initialize();
    expect((await connect()).projects[0]).toEqual(renamed);
  });

  it('publishes the complete project list only after startup recovery finishes', async () => {
    const create = () => runtime.command({ type: 'createSample', commandId: randomUUID(), provider: 'fake' });
    await create();
    const { projects } = await create();
    await runtime.shutdown();

    const load = RecordsStore.prototype.load;
    let loadingSecondProject!: () => void;
    let releaseLoad!: () => void;
    const loadReached = new Promise<void>(resolve => { loadingSecondProject = resolve; });
    const canLoad = new Promise<void>(resolve => { releaseLoad = resolve; });
    vi.spyOn(RecordsStore.prototype, 'load').mockImplementationOnce(load).mockImplementationOnce(async function (this: RecordsStore) {
      loadingSecondProject();
      await canLoad;
      return load.call(this);
    });
    runtime = createRuntime();
    const snapshots: Snapshot[] = [];
    runtime.subscribe(snapshot => snapshots.push(snapshot));
    const startup = runtime.initialize();
    try {
      await Promise.race([loadReached, startup]);
      await setImmediate();
      expect(snapshots).toEqual([]);
    } finally {
      releaseLoad();
      await startup;
    }
    await vi.waitFor(() => expect(snapshots.map(snapshot => snapshot.projects)).toEqual([projects]));
  });
});
