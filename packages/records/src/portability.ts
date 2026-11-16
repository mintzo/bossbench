import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, rename, rmdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectRecord, Task } from '../../contracts/src/index.js';
import { git, RepositoryError } from '../../git/src/index.js';
import { readArtifact } from './artifacts.js';
import { oid, resultVersions, STATE_REF } from './schema.js';

async function verifyRetained(repo:string, record:ProjectRecord):Promise<void> {
  const {RecordsStore}=await import('./index.js');
  const store=new RecordsStore(repo,path.join(repo,'.git','bossbench-inspection'));
  const tasks:Task[]=[...record.tasks];
  for(const archived of record.archives??[])tasks.push(await store.readArchived(archived.id));
  for(const task of tasks){
    for(const result of resultVersions(task)){
      for(const revision of [result.baseCommit,result.sourceCommit,result.reviewSourceCommit,result.primaryBaseCommit].filter((item):item is string=>!!item))await git(repo,['cat-file','-e',`${oid(revision)}^{commit}`]);
      if(result.reviewSourceCommit) await git(repo,['merge-base','--is-ancestor',oid(result.sourceCommit),oid(result.reviewSourceCommit)]);
      for(const artifact of result.artifacts)await readArtifact(repo,artifact);
    }
    for(const operation of [...(task.operationHistory??[]),...(task.operation?[task.operation]:[])])for(const revision of [operation.candidateCommit,operation.appliedCommit].filter((item):item is string=>!!item))await git(repo,['cat-file','-e',`${oid(revision)}^{commit}`]);
  }
}
export async function exportBundle(repo:string,record:ProjectRecord,destination:string):Promise<void>{
  const target=path.resolve(destination);await mkdir(path.dirname(target),{recursive:true});
  if(target.startsWith(path.resolve(repo)+path.sep))throw new RepositoryError('EXPORT_LOCATION','Save the bundle outside the project checkout.');
  await verifyRetained(repo,record);
  const primary=`refs/heads/${record.primaryBranch}`;await git(repo,['check-ref-format',primary]);
  const refs=[primary,STATE_REF,...(await git(repo,['for-each-ref','--format=%(refname)','refs/bossbench/'])).split('\n').filter(Boolean)];
  const staging=await mkdtemp(path.join(path.dirname(target),'.bossbench-export-'));const temporary=path.join(staging,'project.bundle');
  try{
    await git(repo,['bundle','create',temporary,...refs]);await git(repo,['bundle','verify',temporary]);
    // Never replace an existing user file, including a symlink, without another explicit destination.
    await copyFile(temporary,target,constants.COPYFILE_EXCL);
  }catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')throw new RepositoryError('EXPORT_EXISTS','The export destination already exists. Choose a new filename.');throw error;}
  finally{await rm(staging,{recursive:true,force:true});}
}
export async function importBundle(bundlePath:string,destination:string):Promise<string>{
  const bundle=path.resolve(bundlePath),target=path.resolve(destination);
  let existing=false;
  try{const stat=await lstat(target);existing=true;if(!stat.isDirectory()||stat.isSymbolicLink()||(await readdir(target)).length)throw new RepositoryError('IMPORT_NOT_EMPTY','Import requires an empty ordinary destination directory. Existing files are never replaced.');}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  await mkdir(path.dirname(target),{recursive:true});const staging=await mkdtemp(path.join(path.dirname(target),'.bossbench-import-'));
  try{
    await git(staging,['init','-b','bossbench-import']);await git(staging,['bundle','verify',bundle]);
    const heads=(await git(staging,['bundle','list-heads',bundle])).split('\n').filter(Boolean).map(line=>line.slice(line.indexOf(' ')+1));
    const allowed=heads.filter(ref=>ref.startsWith('refs/heads/')||ref.startsWith('refs/bossbench/'));
    if(!allowed.includes(STATE_REF))throw new RepositoryError('INVALID_BUNDLE','This bundle has no Bossbench state branch.');
    for(const ref of allowed)await git(staging,['check-ref-format',ref]);
    await git(staging,['fetch','--no-tags','--',bundle,...allowed.map(ref=>`${ref}:${ref}`)]);
    const {RecordsStore}=await import('./index.js');const store=new RecordsStore(staging,path.join(staging,'.git','bossbench-inspection'));const record=await store.load();
    if(!record)throw new RepositoryError('INVALID_BUNDLE','The bundle has no readable project records.');
    await verifyRetained(staging,record);await git(staging,['check-ref-format',`refs/heads/${record.primaryBranch}`]);
    await git(staging,['checkout',record.primaryBranch]);await rm(path.join(staging,'.git','FETCH_HEAD'),{force:true});
    // Recheck at publication time; rmdir refuses any newly added files.
    if(existing)await rmdir(target);else{try{await lstat(target);throw new RepositoryError('IMPORT_NOT_EMPTY','The destination was created during import. Choose a new destination.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
    await rename(staging,target);return target;
  }catch(error){await rm(staging,{recursive:true,force:true});throw error;}
}
