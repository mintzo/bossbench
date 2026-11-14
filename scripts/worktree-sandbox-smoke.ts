// No inference: exercise the installed Codex OS sandbox with disposable files.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { git, RepositoryService, workspaceGitWriteRoots } from '../packages/git/src/index.js';

const exec = promisify(execFile);
const fixtures = resolve('.bossbench-local');
await mkdir(fixtures, { recursive: true });
const root = await mkdtemp(join(fixtures,'worktree-sandbox-'));
const source = join(root,'source');
const service = new RepositoryService();
try {
  await mkdir(source);await git(source,['init','-b','main']);
  await writeFile(join(source,'sample.txt'),'original\n');await git(source,['add','.']);
  await git(source,['-c','user.name=Probe','-c','user.email=probe@bossbench.local','-c','commit.gpgSign=false','commit','-m','Initial']);
  const base=await service.head(source);
  const cwd=await service.createWorktree(source,join(root,'task'),base);
  const roots=await workspaceGitWriteRoots(cwd);
  const script=join(cwd,'probe.cjs');
  await writeFile(script,`const fs=require('node:fs');const {execFileSync}=require('node:child_process');const assert=require('node:assert/strict');
const source=${JSON.stringify(source)};
assert.throws(()=>fs.writeFileSync(source+'/sample.txt','forbidden'));
assert.throws(()=>fs.writeFileSync(source+'/.git/refs/heads/probe','forbidden'));
fs.writeFileSync('sample.txt','verified\\n');
const git=(args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{encoding:'utf8'});
git(['add','sample.txt']);git(['-c','user.name=Probe','-c','user.email=probe@bossbench.local','-c','commit.gpgSign=false','commit','-m','Sandbox worktree commit']);
console.log('Detached worktree commit passed; main checkout and refs denied.');\n`);
  const policy = ['-c',`permissions.bossbench-probe={extends=":workspace",filesystem={${roots.map(path=>`${JSON.stringify(path)}="write"`).join(',')}}}`];
  const {stdout}=await exec('codex',['sandbox','--permission-profile','bossbench-probe',...policy,'-C',cwd,'--',process.execPath,script],{timeout:30000,maxBuffer:1024*1024});
  assert.notEqual(await service.head(cwd),base);assert.equal(await service.head(source),base);assert.equal(await readFile(join(source,'sample.txt'),'utf8'),'original\n');
  console.log(stdout.trim());
} finally { await rm(root,{recursive:true,force:true}); }
