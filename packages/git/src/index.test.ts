import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git, RepositoryService } from './index.js';

describe('RepositoryService real Git workflows', () => {
  let directory: string; let repo: string; let base: string;
  const service = new RepositoryService();
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'bossbench-git-'));
    repo = path.join(directory, 'source'); await mkdir(repo);
    await git(repo, ['init', '-b', 'main']);
    await git(repo, ['config', 'user.name', 'Test']); await git(repo, ['config', 'user.email', 'test@example.invalid']);
    await writeFile(path.join(repo, 'README.md'), 'Original\n');
    await git(repo, ['add', 'README.md']); await git(repo, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'Initial']);
    base = await service.head(repo);
  });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
  async function candidate(file = 'result.txt', contents = 'Accepted result\n'): Promise<{ workspace: string; head: string }> {
    const workspace = await service.createWorkspace(repo, path.join(directory, 'worker'), base);
    await writeFile(path.join(workspace, file), contents);
    await git(workspace, ['add', '-f', file]); await git(workspace, ['commit', '-m', 'Worker result']);
    const head = await service.head(workspace);
    await service.importCandidate(repo, workspace, head, 'refs/bossbench/candidates/first');
    return { workspace, head };
  }
  it('publishes the worker commit while keeping checkout, index and primary consistent; retry is idempotent', async () => {
    const { workspace, head } = await candidate();
    expect(await git(workspace, ['remote'])).toBe('');
    await expect(readFile(path.join(workspace, '.git/objects/info/alternates'))).rejects.toThrow();
    expect(await service.head(repo)).toBe(base);
    expect(await service.publish(repo, 'main', base, head)).toEqual({ commit: head, alreadyApplied: false });
    expect(await readFile(path.join(repo, 'result.txt'), 'utf8')).toBe('Accepted result\n');
    expect(await service.changed(repo)).toBe(false);
    expect(await service.publish(repo, 'main', base, head)).toEqual({ commit: head, alreadyApplied: true });
    expect(await git(repo, ['rev-list', '--count', 'main'])).toBe('2');
  });
  it('preserves dirty tracked files and the index when completion is blocked', async () => {
    const { head } = await candidate();
    await writeFile(path.join(repo, 'README.md'), 'User draft\n');
    await git(repo, ['add', 'README.md']);
    const staged = await git(repo, ['diff', '--cached']);
    await expect(service.publish(repo, 'main', base, head)).rejects.toMatchObject({ code: 'DIRTY_CHECKOUT' });
    expect(await readFile(path.join(repo, 'README.md'), 'utf8')).toBe('User draft\n');
    expect(await git(repo, ['diff', '--cached'])).toBe(staged);
    expect(await service.head(repo)).toBe(base);
  });
  it('does not overwrite ignored files obstructing an accepted change', async () => {
    await writeFile(path.join(repo, '.gitignore'), 'result.txt\n');
    await git(repo, ['add', '.gitignore']); await git(repo, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'Ignore local output']);
    base = await service.head(repo);
    const { head } = await candidate();
    await writeFile(path.join(repo, 'result.txt'), 'Private local data\n');
    expect(await service.changed(repo)).toBe(false);
    await expect(service.publish(repo, 'main', base, head)).rejects.toMatchObject({ code: 'PUBLICATION_FAILED' });
    expect(await readFile(path.join(repo, 'result.txt'), 'utf8')).toBe('Private local data\n');
    expect(await service.head(repo)).toBe(base);
  });
  it('rejects advancing primary without losing either branch', async () => {
    const { head } = await candidate();
    await writeFile(path.join(repo, 'external.txt'), 'External work\n');
    await git(repo, ['add', 'external.txt']); await git(repo, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'External']);
    const external = await service.head(repo);
    await expect(service.publish(repo, 'main', base, head)).rejects.toMatchObject({ code: 'BASE_CHANGED' });
    expect(await service.head(repo)).toBe(external);
    expect(await git(repo, ['rev-parse', 'refs/bossbench/candidates/first'])).toBe(head);
  });
  it('rebuilds a workspace from a commit retained only by a custom source ref', async () => {
    const { head } = await candidate();
    const recreated = await service.createWorkspace(repo, path.join(directory, 'recovered'), head);
    expect(await service.head(recreated)).toBe(head);
    expect(await git(recreated, ['remote'])).toBe('');
    expect(await readFile(path.join(recreated, 'result.txt'), 'utf8')).toBe('Accepted result\n');
  });
  it('updates unchecked-out primary while preserving another dirty branch checkout', async () => {
    const { head } = await candidate();
    await git(repo, ['checkout', '-b', 'personal']);
    await writeFile(path.join(repo, 'README.md'), 'Personal draft\n');
    await service.publish(repo, 'main', base, head);
    expect(await service.head(repo)).toBe(base);
    expect(await git(repo, ['rev-parse', 'main'])).toBe(head);
    expect(await readFile(path.join(repo, 'README.md'), 'utf8')).toBe('Personal draft\n');
  });
  it('blocks an active Git operation and keeps retained pins immutable', async () => {
    const { workspace, head } = await candidate();
    await writeFile(path.join(repo, '.git', 'CHERRY_PICK_HEAD'), base + '\n');
    await expect(service.publish(repo, 'main', base, head)).rejects.toMatchObject({ code: 'REPOSITORY_BUSY' });
    await expect(service.importCandidate(repo, workspace, base, 'refs/bossbench/candidates/first')).rejects.toMatchObject({ code: 'REFERENCE_CONFLICT' });
    await expect(service.importCandidate(repo, workspace, head, 'refs/heads/main')).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
  });
});
