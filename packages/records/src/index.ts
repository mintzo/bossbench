import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ProjectRecord, Task } from '../../contracts/src/index.js';
import { git, RepositoryError } from '../../git/src/index.js';

const STATE_REF = 'refs/heads/bossbench/state';
type StoredProject = Omit<ProjectRecord, 'tasks'> & { taskIds: string[] };
const identity = {
  GIT_AUTHOR_NAME: 'Bossbench', GIT_AUTHOR_EMAIL: 'records@bossbench.local',
  GIT_COMMITTER_NAME: 'Bossbench', GIT_COMMITTER_EMAIL: 'records@bossbench.local',
};
function safeId(id: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new RepositoryError('INVALID_RECORD', 'Record IDs must be portable path segments.');
  return id;
}
function validate(record: ProjectRecord): void {
  if (record.schemaVersion !== 1 || !Number.isSafeInteger(record.revision) || record.revision < 0 || !Array.isArray(record.tasks)) throw new RepositoryError('INVALID_RECORD', 'Unsupported or invalid project record.');
  safeId(record.id);
  if (new Set(record.tasks.map(task => task.id)).size !== record.tasks.length) throw new RepositoryError('INVALID_RECORD', 'Task IDs must be unique.');
  for (const task of record.tasks) {
    safeId(task.id); safeId(task.ticketId);
    for (const artifact of task.result?.artifacts ?? []) {
      if (path.posix.isAbsolute(artifact.path) || artifact.path.includes('\\') || artifact.path.split('/').includes('..')) throw new RepositoryError('INVALID_RECORD', 'Artifact references must be portable repository paths.');
    }
  }
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (/^(?:apiKey|accessToken|refreshToken|password|credentials|authorization)$/i.test(key)) throw new RepositoryError('PRIVATE_RECORD', 'Credentials must remain outside repository records.');
      visit(child);
    }
  };
  visit(record);
}
function json(value: unknown): string { return JSON.stringify(value, null, 2) + '\n'; }

/** Portable Git milestones; localDirectory contains only disposable staging indexes. */
export class RecordsStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly repo: string, private readonly localDirectory: string) {}

  private async stateHead(): Promise<string | null> {
    try { return await git(this.repo, ['rev-parse', '--verify', STATE_REF]); }
    catch (error) {
      if ([1, 128].includes((error as { code?: number }).code ?? 0)) return null;
      throw error;
    }
  }
  private async readAt(head: string): Promise<ProjectRecord> {
    const stored = JSON.parse(await git(this.repo, ['show', `${head}:.boss/project.json`])) as StoredProject;
    if (stored.schemaVersion !== 1 || !Array.isArray(stored.taskIds)) throw new RepositoryError('INVALID_RECORD', 'Unsupported repository record format.');
    const { taskIds, ...project } = stored;
    const tasks: Task[] = [];
    for (const id of taskIds) tasks.push(JSON.parse(await git(this.repo, ['show', `${head}:.boss/tasks/${safeId(id)}/task.json`])) as Task);
    const record = { ...project, tasks } as ProjectRecord;
    validate(record);
    return record;
  }
  async load(): Promise<ProjectRecord | null> {
    const head = await this.stateHead();
    return head ? this.readAt(head) : null;
  }
  save(record: ProjectRecord, message: string): Promise<string> {
    // Snapshot immediately so asynchronous persistence cannot observe caller mutations.
    const snapshot = JSON.parse(JSON.stringify(record)) as ProjectRecord;
    const operation = this.queue.then(() => this.write(snapshot, message));
    this.queue = operation.catch(() => undefined);
    return operation;
  }
  private async write(record: ProjectRecord, message: string): Promise<string> {
    validate(record);
    const worktrees = await git(this.repo, ['worktree', 'list', '--porcelain', '-z']);
    if (worktrees.split('\0').includes(`branch ${STATE_REF}`)) throw new RepositoryError('RECORD_BRANCH_CHECKED_OUT', 'Switch away from the Bossbench state branch before saving records.');
    const previousHead = await this.stateHead();
    const previous = previousHead ? await this.readAt(previousHead) : null;
    if (previous) {
      if (isDeepStrictEqual(previous, record)) return previousHead!;
      if (record.revision <= previous.revision) throw new RepositoryError('RECORD_CONFLICT', 'A changed project record must have a newer revision.');
    }
    await mkdir(this.localDirectory, { recursive: true });
    const index = path.resolve(this.localDirectory, `records-${randomUUID()}.index`);
    const env = { ...identity, GIT_INDEX_FILE: index };
    try {
      await git(this.repo, previousHead ? ['read-tree', previousHead] : ['read-tree', '--empty'], { env });
      const { tasks, ...project } = record;
      const files = new Map<string, string>([['.boss/project.json', json({ ...project, taskIds: tasks.map(task => task.id) })]]);
      for (const task of tasks) {
        const directory = `.boss/tasks/${safeId(task.id)}`;
        files.set(`${directory}/task.json`, json(task));
        files.set(`${directory}/brief.md`, `# ${task.title}\n\n${task.description}\n`);
        files.set(`${directory}/plan.md`, task.plan ? `# ${task.plan.title}\n\n${task.plan.summary}\n\n## Acceptance criteria\n\n${task.plan.acceptanceCriteria.map(item => `- ${item}`).join('\n')}\n\n## Steps\n\n${task.plan.steps.map((item, i) => `${i + 1}. ${item}`).join('\n')}\n` : '# Plan\n\nPlanning has not completed.\n');
        if (task.result) files.set(`${directory}/result.md`, `# ${task.result.summary}\n\n${task.result.writtenResult}\n`);
      }
      // Future archival uses an explicit operation; generic save cannot erase task history.
      if (previous?.tasks.some(task => !tasks.some(current => current.id === task.id))) throw new RepositoryError('ARCHIVE_REQUIRED', 'Removing active tasks requires an explicit archive operation.');
      for (const [file, content] of files) {
        const object = await git(this.repo, ['hash-object', '-w', '--stdin'], { input: content });
        await git(this.repo, ['update-index', '--add', '--cacheinfo', `100644,${object},${file}`], { env });
      }
      const tree = await git(this.repo, ['write-tree'], { env });
      const args = ['-c', 'commit.gpgSign=false', 'commit-tree', tree, ...(previousHead ? ['-p', previousHead] : []), '-m', message || 'Save Bossbench records'];
      const next = await git(this.repo, args, { env });
      try { await git(this.repo, ['update-ref', STATE_REF, next, previousHead ?? '0'.repeat(next.length)]); }
      catch { throw new RepositoryError('RECORD_CONFLICT', 'Repository records changed during save. Reload before retrying.'); }
      return next;
    } finally { await rm(index, { force: true }); await rm(`${index}.lock`, { force: true }); }
  }

  async readText(relativePath: string): Promise<string> {
    if (!relativePath.startsWith('.boss/') || relativePath.includes('\\') || relativePath.split('/').includes('..')) throw new RepositoryError('INVALID_RECORD', 'Only Bossbench repository records may be read.');
    return git(this.repo, ['show', `${STATE_REF}:${relativePath}`]);
  }
  static digest(content: string | Buffer): string { return createHash('sha256').update(content).digest('hex'); }
}
