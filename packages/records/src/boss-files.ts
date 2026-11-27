import type { BossReference } from '../../domain/src/boss-context.js';
import type { ProjectRecord } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { readArtifact } from './artifacts.js';
import { oid, resultVersions } from './schema.js';

interface BossFileContext { path: string; source: 'mention' | 'project' | 'result'; content?: string; truncated?: boolean; unavailable?: string; mediaType?: string }

function attachText(file: BossFileContext, content: string, limit: number): BossFileContext {
  if (content.includes('\0') || content.includes('\uFFFD')) return { ...file, unavailable: 'This attachment is not a UTF-8 text file.' };
  return { ...file, content: content.slice(0, limit), truncated: content.length > limit };
}

/** Resolve literal, repository-relative filenames at the same committed revision as the Boss worktree. */
export async function readBossFiles(repo: string, commit: string, references: BossReference[], record?: ProjectRecord): Promise<BossFileContext[]> {
  oid(commit);
  const requested = new Set(references.filter(ref => ref.kind === 'file').map(ref => ref.value).slice(0, 8));
  const paths = new Set([...requested, 'AGENTS.md', 'README.md']);
  const files: BossFileContext[] = [];
  for (const path of paths) {
    const source = requested.has(path) ? 'mention' : 'project';
    const file: BossFileContext = { path, source };
    if (path.length > 1024 || /[\\\x00-\x1f]/u.test(path) || path.split('/').some(part => ['', '.', '..', '.git'].includes(part.toLowerCase()))) {
      files.push({ ...file, unavailable: 'Use a tracked file path relative to this project.' });
      continue;
    }
    if (record && path.startsWith('.boss/tasks/')) {
      const task = record.tasks.find(task => task.id === path.split('/')[2]);
      const artifact = task && resultVersions(task).flatMap(result => result.artifacts).find(item => item.path === path);
      if (artifact) {
        const info = { ...file, source: 'result' as const, mediaType: artifact.mediaType };
        if (artifact.size > 512 * 1024 || !/^(text\/|application\/(json|xml)|image\/svg\+xml)/.test(artifact.mediaType)) {
          files.push({ ...info, unavailable: 'Open this result artifact in the task to inspect its full contents.' });
        } else {
          const bytes = await readArtifact(repo, artifact).catch(() => undefined);
          files.push(bytes ? attachText(info, bytes.toString('utf8'), 4000) : { ...info, unavailable: 'The retained artifact is missing or failed its integrity check.' });
        }
        continue;
      }
    }
    const entry = await git(repo, ['--literal-pathspecs', 'ls-tree', '-z', '-l', commit, '--', path]);
    const header = /^(100644|100755) blob ([a-f\d]{40,64})\s+(\d+)\t/u.exec(entry);
    if (!header || entry.slice(header[0].length) !== path + '\0') {
      if (source === 'mention') files.push({ ...file, unavailable: 'No regular tracked file at this path in the committed snapshot.' });
      continue;
    }
    if (Number(header[3]) > 512 * 1024) {
      files.push({ ...file, unavailable: 'The file exceeds the attachment size limit.' });
      continue;
    }
    const content = await git(repo, ['cat-file', 'blob', header[2]], { maxBuffer: 512 * 1024 + 1024 });
    files.push(attachText(file, content, source === 'mention' ? 4000 : 2400));
  }
  return files;
}
