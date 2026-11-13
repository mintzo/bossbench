import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { Artifact, Task } from '../../contracts/src/index.js';
import { git, RepositoryError } from '../../git/src/index.js';
import { oid, resultVersions, safeId, STATE_REF } from './schema.js';

export const ARTIFACT_FILE_LIMIT = 10 * 1024 * 1024;
export const ARTIFACT_TASK_LIMIT = 50 * 1024 * 1024;
const types: Record<string,string> = { '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.svg':'image/svg+xml','.pdf':'application/pdf','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav','.json':'application/json','.txt':'text/plain','.md':'text/markdown','.csv':'text/csv','.html':'text/html' };
export function digest(content: string | Buffer): string { return createHash('sha256').update(content).digest('hex'); }
export function gitBytes(repo: string, revision: string): Promise<Buffer> {
  return new Promise((resolve,reject) => execFile('git', ['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','cat-file','blob',revision], {cwd:repo,encoding:'buffer',maxBuffer:ARTIFACT_FILE_LIMIT + 1024}, (error,stdout) => error ? reject(error) : resolve(stdout)));
}
export async function readArtifact(repo: string, artifact: Artifact, ref = STATE_REF): Promise<Buffer> {
  if (artifact.size > ARTIFACT_FILE_LIMIT || artifact.size < 0) throw new RepositoryError('ARTIFACT_LIMIT','Retained artifact exceeds the supported size.');
  if (!artifact.path.startsWith('.boss/tasks/') || artifact.path.includes('\\') || artifact.path.split('/').includes('..')) throw new RepositoryError('INVALID_RECORD','Invalid retained artifact path.');
  let bytes: Buffer;
  try { bytes = await gitBytes(repo, artifact.objectId ? oid(artifact.objectId) : `${ref}:${artifact.path}`); }
  catch { throw new RepositoryError('ARTIFACT_MISSING','Retained artifact bytes are missing. Restore the project bundle before claiming this evidence is available.'); }
  if (bytes.length !== artifact.size || digest(bytes) !== artifact.sha256) throw new RepositoryError('ARTIFACT_CORRUPT','Retained artifact bytes do not match their manifest.');
  return bytes;
}
export async function prepareArtifacts(repo: string, task: Task, resultId: string, workspace: string, paths: string[]): Promise<Artifact[]> {
  safeId(task.id); safeId(resultId);
  if (paths.length > 100 || new Set(paths).size !== paths.length) throw new RepositoryError('ARTIFACT_LIMIT','Choose at most 100 unique evidence files.');
  const root = await realpath(workspace); const results: Artifact[] = [];
  const sizes = new Map(resultVersions(task).flatMap(result => result.artifacts).map(artifact => [artifact.sha256, artifact.size]));
  for (const name of paths) {
    if (!name || path.isAbsolute(name) || name.includes('\\') || name.split('/').some(part => part === '..' || part === '.' || part === '.git')) throw new RepositoryError('INVALID_ARTIFACT','Evidence files must be relative project paths outside Git metadata.');
    const file = path.resolve(root,name); const actual = await realpath(file);
    if (!actual.startsWith(root + path.sep) || (await lstat(file)).isSymbolicLink()) throw new RepositoryError('INVALID_ARTIFACT','Evidence must be an ordinary file inside the assigned workspace.');
    const handle = await open(file,constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes: Buffer;
    try { const stat = await handle.stat(); if (!stat.isFile() || stat.size > ARTIFACT_FILE_LIMIT) throw new RepositoryError('ARTIFACT_LIMIT','Evidence files must be ordinary files of at most 10 MiB. Capture a smaller artifact before retrying.'); bytes = await handle.readFile(); }
    finally { await handle.close(); }
    if (bytes.length > ARTIFACT_FILE_LIMIT) throw new RepositoryError('ARTIFACT_LIMIT','Evidence grew beyond 10 MiB while reading.');
    const sha256 = digest(bytes); sizes.set(sha256,bytes.length);
    if ([...sizes.values()].reduce((sum,size) => sum+size,0) > ARTIFACT_TASK_LIMIT) throw new RepositoryError('ARTIFACT_LIMIT','Retained evidence would exceed 50 MiB for this task. Capture smaller evidence; existing revisions remain intact.');
    const objectId = await git(repo,['hash-object','-w','--stdin'],{input:bytes});
    const basename = path.basename(name).replace(/[^A-Za-z0-9._-]/g,'_').slice(-120) || 'evidence';
    results.push({path:`.boss/tasks/${task.id}/artifacts/${resultId}/${sha256}-${basename}`,sha256,size:bytes.length,mediaType:types[path.extname(name).toLowerCase()] ?? 'application/octet-stream',objectId});
  }
  return results;
}
