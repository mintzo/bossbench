import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '../../git/src/index.js';
import { readBossFiles } from './boss-files.js';

describe('Boss file references', () => {
  it('reads literal tracked text at the requested revision and reports unavailable paths and binary files', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'boss-files-'));
    try {
      await git(repo, ['init', '-b', 'main']);
      await mkdir(join(repo, 'docs'));
      await writeFile(join(repo, 'docs', 'Architecture 1.md'), 'Version at the saved commit');
      await writeFile(join(repo, 'README.md'), 'Project-wide guidance');
      await writeFile(join(repo, 'image.bin'), Buffer.from([1,0,3]));
      await symlink('README.md', join(repo, 'link'));
      await git(repo, ['add', '.']);
      await git(repo, ['-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Initial']);
      const head = await git(repo, ['rev-parse', 'HEAD']);
      await writeFile(join(repo, 'docs', 'Architecture 1.md'), 'Uncommitted edit');
      const paths = ['docs/Architecture 1.md', 'docs/*', '../outside', 'link', 'image.bin'];
      const files = await readBossFiles(repo, head, paths.map(value => ({kind:'file',value})));
      expect(files[0]).toMatchObject({content:'Version at the saved commit', source:'mention'});
      expect(files.slice(1,5).every(item => item.unavailable && !item.content)).toBe(true);
      expect(files.at(-1)).toMatchObject({path:'README.md', content:'Project-wide guidance', source:'project'});
    } finally { await rm(repo, {recursive:true,force:true}); }
  });
});
