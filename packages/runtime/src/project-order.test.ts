import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectView, Snapshot } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { BossbenchRuntime } from './index.js';

describe('local sidebar project order', () => {
  let directory: string, runtime: BossbenchRuntime, projects: ProjectView[];
  const ids = (snapshot: Snapshot) => snapshot.projects.map(project => project.id);
  const start = async () => {
    runtime = new BossbenchRuntime({ dataDirectory: directory, adapters: [new FakeAdapter()] });
    await runtime.initialize();
  };
  const restart = async () => { await runtime.shutdown(); await start(); };
  const create = () => runtime.command({ type: 'createSample', commandId: randomUUID(), provider: 'fake' });
  const move = (projectId: string, beforeProjectId: string | null) => runtime.command({ type: 'reorderProject', commandId: randomUUID(), projectId, beforeProjectId });

  beforeEach(async () => {
    directory = await mkdtemp('/private/tmp/bossbench-project-order-');
    await start();
    await create(); await create();
    projects = (await create()).projects;
  });
  afterEach(async () => { await runtime.shutdown(); await rm(directory, { recursive: true, force: true }); });

  it('preserves legacy connection order, saves moves across restarts, and appends new connections', async () => {
    const [a, b, c] = projects.map(project => project.id);
    await restart();
    expect(ids(await runtime.snapshot())).toEqual([a, b, c]);
    const snapshots: Snapshot[] = [];
    const unsubscribe = runtime.subscribe(snapshot => snapshots.push(snapshot));
    expect(ids(await move(c, a))).toEqual([c, a, b]);
    expect(ids(await move(a, null))).toEqual([c, b, a]);
    expect(ids(await move(a, null))).toEqual([c, b, a]);
    await restart(); unsubscribe();
    expect(snapshots.some(snapshot => ids(snapshot).join() === [c, b, a].join())).toBe(true);
    expect(ids(await runtime.snapshot())).toEqual([c, b, a]);
    const added = await create();
    const d = added.projects.at(-1)!.id;
    expect(ids(added)).toEqual([c, b, a, d]);
    const reconnected = await runtime.command({ type: 'connectProject', commandId: randomUUID(), path: projects[0].repositoryPath, provider: 'fake' });
    expect(ids(reconnected)).toEqual([c, b, a, d]);
    await restart();
    const restored = await runtime.snapshot();
    expect(ids(restored)).toEqual([c, b, a, d]);
    for (const original of projects) {
      const current = restored.projects.find(project => project.id === original.id)!;
      expect(current.revision).toBe(original.revision);
      expect(current.commandIds).toEqual(original.commandIds);
      expect(current.tasks).toEqual(original.tasks);
    }
  });

  it('rejects invalid moves without replacing saved order or breaking later moves', async () => {
    const [a, b, c] = projects.map(project => project.id);
    await move(c, a);
    for (const [projectId, beforeProjectId] of [['unknown', a], [a, 'unknown'], [a, a]]) {
      await expect(move(projectId, beforeProjectId)).rejects.toThrow();
      expect(ids(await runtime.snapshot())).toEqual([c, a, b]);
    }
    expect(ids(await move(b, c))).toEqual([b, c, a]);
    await restart();
    expect(ids(await runtime.snapshot())).toEqual([b, c, a]);
  });

  it('serializes moves with a new connection without losing either change', async () => {
    const [a, b, c] = projects.map(project => project.id);
    await Promise.all([create(), move(c, a)]);
    const saved = ids(await runtime.snapshot());
    expect(saved).toHaveLength(4);
    expect(saved.slice(0, 3)).toEqual([c, a, b]);
    await restart();
    expect(ids(await runtime.snapshot())).toEqual(saved);
  });
});
