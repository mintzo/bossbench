import { randomUUID, createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rename, readdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { git, RepositoryService } from '../../git/src/index.js';
import type { ResultOutput } from './presentation.js';
import type { BossPlan, CheckResult, ResultManifest } from '../../contracts/src/index.js';

export interface PreparedResult {
  sourceCommit: string;
  reviewSourceCommit?: string;
  baseCommit: string;
  primaryBaseCommit: string;
  output: ResultOutput;
  included: NonNullable<ResultManifest['includedResults']>;
  kind: NonNullable<ResultManifest['kind']>;
}

export interface WorkspaceRecord {
  version: 1;
  name: string;
  key: string;
  baseCommit: string;
  assembledCommit?: string;
  integration?: { commit: string; output: unknown };
  execution?: { key: string; plan?: BossPlan; repairId?: string };
  setupRepair?: { id: string; refreshed?: boolean; complete?: boolean };
  setupRepairs?: string[];
  integrationRepairId?: string;
  result?: PreparedResult;
  verification?: { key: string; checks: CheckResult[]; reviewKey?: string; review?: CheckResult; acceptance?: ResultManifest['acceptance'] };
}
export interface ManagedWorkspace { path: string; record: WorkspaceRecord; reused: boolean; save(): Promise<void> }
export class WorkerWorkspaceFailure extends Error {}
const unavailable = () => new WorkerWorkspaceFailure('The saved worker checkout is unavailable or has an unfinished Git operation.');
const missingRecord = () => new WorkerWorkspaceFailure('The saved worker workspace record is missing or unreadable.');
export const legacyUnavailable = 'The saved task worktree is unavailable or has an unfinished Git operation. Restore the worktree and resolve its Git state before continuing; no replacement worktree was started.';
export const legacyWorkspaceFailure = (message: string) => [
  legacyUnavailable,
  'The saved task worktree record is missing. Restore it before repairing, or create a new task; no replacement worktree was started.',
  'The saved task scope or prerequisite results changed. Repair cannot reuse that worktree; prepare a new task for the changed inputs. Saved work is preserved.',
].includes(message);

export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export async function readJson<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  await rename(temporary, file);
}

/** Machine-local associations; Git owns the worktrees and all source history. */
export class TaskWorkspaces {
  private readonly retiring = new Map<string, string>();
  constructor(private gitService: RepositoryService) {}

  private async workerRecord(directory: string) {
    try { return await readJson<WorkspaceRecord>(join(directory, 'worker.json')); }
    catch (error) { if (error instanceof SyntaxError) throw missingRecord(); throw error; }
  }

  private async savedCheckpoint(repo: string, record: WorkspaceRecord): Promise<string | undefined> {
    const result = record.result;
    if (!result) return;
    const head = result.reviewSourceCommit ?? result.sourceCommit;
    const chain = [record.baseCommit, result.baseCommit, result.sourceCommit, head];
    if (!chain.every(value => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))) return;
    try {
      for (let i = 1; i < chain.length; i++) await git(repo, ['merge-base', '--is-ancestor', chain[i-1]!, chain[i]!]);
      return head;
    } catch { return undefined; }
  }

  /** A user has chosen to leave a potentially unfinished checkout in place. */
  async rebuildWorker(repo: string, directory: string, inputs: unknown): Promise<boolean> {
    const file = join(directory, 'worker.json');
    const record = await this.workerRecord(directory).catch(error => {
      if (!(error instanceof WorkerWorkspaceFailure)) throw error;
      return undefined;
    });
    if (record?.version === 1 && record.execution && record.key === fingerprint({baseCommit:record.baseCommit, inputs})) {
      const checkpoint = await this.savedCheckpoint(repo, record);
      if (checkpoint) {
        const name = `worktree-${randomUUID()}`;
        await this.gitService.createWorktree(repo, join(directory, name), checkpoint);
        record.name = name;
        delete record.verification;
        await writeJson(file, record);
        return true;
      }
    }
    // The normal execution path will assemble current prerequisites in a new
    // checkout. Preserve even an unreadable association alongside the old files.
    await rename(file, join(directory, `preserved-worker-${randomUUID()}.json`)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    return false;
  }

  /** Continue saved execution on its original base; integration handles newer primary commits. */
  async resumeWorker(repo: string, directory: string, inputs: unknown, executionKey: string, repair = false): Promise<ManagedWorkspace | undefined> {
    const file = join(directory, 'worker.json');
    const record = await this.workerRecord(directory);
    if (!record) {
      if (repair) throw missingRecord();
      return undefined;
    }
    const sameInputs = record.key === fingerprint({baseCommit:record.baseCommit,inputs});
    if (!sameInputs) {
      if (repair) throw new WorkerWorkspaceFailure('The saved task scope or prerequisite results changed.');
      return undefined;
    }
    if (!repair && record.execution?.key !== executionKey) return undefined;
    if (record.version !== 1 || !record.execution || !/^worktree-[a-f0-9-]+$/.test(record.name)) throw missingRecord();
    const savedHead = record.result?.reviewSourceCommit ?? record.result?.sourceCommit;
    let path = join(directory, record.name);
    let retained = this.retiring.get(path);
    if (!retained && !await this.gitService.reusableWorktree(repo, path, record.baseCommit, true, savedHead)) {
      const exists = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (exists) throw unavailable();
      retained = await git(repo, ['rev-parse', '--verify', `refs/bossbench/worktrees/${record.name}^{commit}`]).catch(() => undefined);
      if (!retained) {
        retained = await this.savedCheckpoint(repo, record);
        if (!retained) throw new WorkerWorkspaceFailure('The saved worker checkout is unavailable and has no recoverable commit.');
        // Build outputs produced by the old checkout's checks may be missing.
        delete record.verification;
      }
    }
    if (retained) {
      // A new path also lets archive cleanup finish independently of resume.
      await git(repo, ['merge-base', '--is-ancestor', '--', record.baseCommit, retained]).catch(() => { throw unavailable(); });
      record.name = `worktree-${randomUUID()}`;
      path = await this.gitService.createWorktree(repo, join(directory, record.name), retained);
      await writeJson(file, record);
    }
    return {path,record,reused:true,save:()=>writeJson(file,record)};
  }

  async acquire(repo: string, directory: string, purpose: string, baseCommit: string, inputs: unknown, startingCommit = baseCommit, forceFresh = false, executionKey?: string): Promise<ManagedWorkspace> {
    const file = join(directory, `${purpose}.json`);
    const key = fingerprint({ baseCommit, inputs });
    let record = await readJson<WorkspaceRecord>(file);
    // A retry may continue the worker's partial edits, but only for the same
    // saved task scope. Other callers still require a clean checkout.
    const resume = !!executionKey && record?.execution?.key === executionKey;
    const reused = !forceFresh && !!record && record.version === 1 && /^worktree-[a-f0-9-]+$/.test(record.name) && record.key === key && !this.retiring.has(join(directory, record.name)) && await this.gitService.reusableWorktree(repo, join(directory, record.name), baseCommit, resume);
    if (!reused) {
      // Changed inputs, an unrecognized dirty checkout, a missing worktree, or
      // a Git operation needs a fresh worktree. Never reset or clean the old one.
      record = { version: 1, name: `worktree-${randomUUID()}`, key, baseCommit };
      await this.gitService.createWorktree(repo, join(directory, record.name), startingCommit);
      await writeJson(file, record);
    }
    const current = record!;
    return { path: join(directory, current.name), record: current, reused, save: () => writeJson(file, current) };
  }

  async snapshotPath(repo: string, directory: string, purpose: string, revision: string): Promise<string> {
    const workspace = await this.acquire(repo, directory, purpose, revision, {});
    if (!workspace.reused || await this.gitService.head(workspace.path) === revision) return workspace.path;
    return (await this.acquire(repo, directory, purpose, revision, {}, revision, true)).path;
  }

  async archive(repo: string, directory: string, stillArchived = () => true): Promise<void> {
    const names = await readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    for (const name of names) {
      if (!stillArchived()) return;
      if (!/^worktree-[a-f0-9-]+$/.test(name)) continue;
      const workspace = join(directory, name);
      try {
        await this.gitService.registerWorktree(repo, workspace);
        if (await this.gitService.changed(workspace)) continue;
        const head = await this.gitService.head(workspace);
        if (!stillArchived()) return;
        // Claim this exact checkout before the first asynchronous retention or
        // removal step. Restore can immediately acquire a different checkout.
        this.retiring.set(workspace, head);
        // Retain even a committed attempt that never produced a result manifest.
        await this.gitService.retainCommit(repo, head, `refs/bossbench/worktrees/${name}`);
        await this.gitService.removeWorktree(repo, workspace);
      } catch { /* Preserve a dirty, busy, or externally changed worktree. */ }
      finally { this.retiring.delete(workspace); }
    }
  }
}
