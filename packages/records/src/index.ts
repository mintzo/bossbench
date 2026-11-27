import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Artifact, ArchivedTask, ProjectRecord, RunRecord, Task } from '../../contracts/src/index.js';
import { git, RepositoryError } from '../../git/src/index.js';
import { digest, prepareArtifacts, readArtifact } from './artifacts.js';
import { exportBundle, importBundle } from './portability.js';
import { identity, migrateRecord, oid, portableRecord, resultVersions, safeId, STATE_REF, validate } from './schema.js';
import { assertConversationRetained, conversationTranscripts } from './conversation.js';

type StoredProject = Omit<ProjectRecord,'tasks'|'archives'> & {taskIds:string[];archiveIds?:string[];archives?:ArchivedTask[]};
const json = (value:unknown) => JSON.stringify(value,null,2)+'\n';
const stableResult = (value: unknown) => { const copy = JSON.parse(JSON.stringify(value)) as Record<string,unknown>; delete copy.preview; return copy; };
const archiveTaskData = ({ result, resultHistory, ...task }: Task) => ({
  ...task,
  result: result && stableResult(result),
  resultHistory: resultHistory?.map(stableResult),
});

/** One authoritative metadata writer; the user checkout/index never participates. */
export class RecordsStore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly legacyDecisions = new Map<string, Task['answers']>();
  private readonly archivedRuns = new Map<string, { commit: string; runs: Promise<RunRecord[]> }>();
  constructor(private readonly repo:string,private readonly localDirectory:string) {}
  private sequence<T>(operation:()=>Promise<T>):Promise<T> { const next=this.queue.then(operation); this.queue=next.catch(()=>undefined); return next; }
  private async stateHead():Promise<string|null> {
    try { return await git(this.repo,['rev-parse','--verify',STATE_REF]); }
    catch(error) { if([1,128].includes((error as {code?:number}).code??0))return null; throw error; }
  }
  private async readAt(head:string):Promise<ProjectRecord> {
    const stored=JSON.parse(await git(this.repo,['show',`${head}:.boss/project.json`])) as StoredProject;
    if(![1,2].includes(stored.schemaVersion)||!Array.isArray(stored.taskIds))throw new RepositoryError('INVALID_RECORD','Unsupported repository record format.');
    const {taskIds,archiveIds,archives:legacyArchives,...project}=stored;
    const tasks:Task[]=[];
    for(const id of taskIds)tasks.push(JSON.parse(await git(this.repo,['show',`${head}:.boss/tasks/${safeId(id)}/task.json`])) as Task);
    for(const task of tasks)for(const result of [...(task.resultHistory??[]),...(task.result?[task.result]:[])])for(const artifact of result.artifacts)if(!artifact.objectId)artifact.objectId=oid(await git(this.repo,['rev-parse',`${head}:${artifact.path}`]));
    const archives:ArchivedTask[]=[];
    for(const id of archiveIds??[])archives.push(JSON.parse(await git(this.repo,['show',`${head}:.boss/archive/${safeId(id)}.json`])) as ArchivedTask);
    const retained = archives.length ? archives : legacyArchives;
    for (const archive of retained ?? []) {
      if (archive.answers !== undefined) continue;
      const blob = `${oid(archive.restoreCommit)}:.boss/tasks/${safeId(archive.id)}/task.json`;
      let answers = this.legacyDecisions.get(blob);
      if (!answers) {
        // Older archive indexes only saved a restore pointer. Use its immutable task data
        // when available; damaged archives still open with the usual recovery controls.
        const source = await git(this.repo, ['show', blob]).catch(() => undefined);
        if (!source) continue;
        const task = JSON.parse(source) as Task;
        answers = task.answers ?? [];
        this.legacyDecisions.set(blob, answers);
      }
      archive.answers = structuredClone(answers);
    }
    return migrateRecord({...project,tasks,...(retained?{archives:retained}: {})} as ProjectRecord);
  }
  async load():Promise<ProjectRecord|null> { const head=await this.stateHead(); return head?this.readAt(head):null; }
  save(record:ProjectRecord,message:string):Promise<string> {
    const snapshot=structuredClone(record);
    return this.sequence(()=>this.write(portableRecord(snapshot),message));
  }
  private async write(record:ProjectRecord,message:string,allowArchive=false):Promise<string> {
    validate(record);
    const worktrees=await git(this.repo,['worktree','list','--porcelain','-z']);
    if(worktrees.split('\0').includes(`branch ${STATE_REF}`))throw new RepositoryError('RECORD_BRANCH_CHECKED_OUT','Switch away from the Bossbench state branch before saving records.');
    const previousHead=await this.stateHead(); const previous=previousHead?await this.readAt(previousHead):null;
    if(previous){
      if(isDeepStrictEqual(previous,record))return previousHead!;
      if(record.revision<=previous.revision)throw new RepositoryError('RECORD_CONFLICT','A changed project record must have a newer revision.');
      assertConversationRetained(previous,record);
      if(!allowArchive&&previous.tasks.some(task=>!record.tasks.some(current=>current.id===task.id)))throw new RepositoryError('ARCHIVE_REQUIRED','Removing active tasks requires an explicit archive operation.');
      if(!allowArchive&&!isDeepStrictEqual(previous.archives??[],record.archives??[]))throw new RepositoryError('ARCHIVE_REQUIRED','Changing archives requires an explicit archive or restore operation.');
      for(const task of record.tasks){
        const old=previous.tasks.find(item=>item.id===task.id); if(!old)continue;
        const versions=new Map(resultVersions(task).map(result=>[result.id,result]));
        for(const result of resultVersions(old))if(!versions.has(result.id)||!isDeepStrictEqual(stableResult(result),stableResult(versions.get(result.id))))throw new RepositoryError('RESULT_IMMUTABLE','Retain earlier result revisions unchanged when preparing new evidence.');
      }
    }
    await mkdir(this.localDirectory,{recursive:true});
    const index=path.resolve(this.localDirectory,`records-${randomUUID()}.index`);const env={...identity,GIT_INDEX_FILE:index};
    try {
      await git(this.repo,previousHead?['read-tree',previousHead]:['read-tree','--empty'],{env});
      const existingFiles=new Map<string,string>();
      if(previousHead)for(const entry of (await git(this.repo,['ls-tree','-r','-z',previousHead])).split('\0').filter(Boolean)){const tab=entry.indexOf('\t');existingFiles.set(entry.slice(tab+1),entry.slice(0,tab).split(' ')[2]!);}
      const {tasks,archives,...project}=record;
      const files=new Map<string,string>([['.boss/project.json',json({...project,taskIds:tasks.map(task=>task.id),...(archives?.length?{archiveIds:archives.map(item=>item.id)}:{})})]]);
      for (const [path, text] of conversationTranscripts(record, previous)) files.set(path, text);
      for(const task of tasks){
        const directory=`.boss/tasks/${safeId(task.id)}`;
        files.set(`${directory}/task.json`,json(task)); files.set(`${directory}/brief.md`,`# ${task.title}\n\n${task.description}\n`);
        files.set(`${directory}/plan.md`,task.plan?`# ${task.plan.title}\n\n${task.plan.summary}\n\n## Acceptance criteria\n\n${task.plan.acceptanceCriteria.map(item=>`- ${item}`).join('\n')}\n\n## Steps\n\n${task.plan.steps.map((item,i)=>`${i+1}. ${item}`).join('\n')}\n`:'# Plan\n\nPlanning has not completed.\n');
        for(const result of resultVersions(task)){
          const review=`${directory}/reviews/${safeId(result.id)}`;
          files.set(`${review}/manifest.json`,json(result));files.set(`${review}/result.md`,`# ${result.summary}\n\n${result.writtenResult}\n`);
          for(const artifact of result.artifacts){
            if(artifact.objectId){if(existingFiles.get(artifact.path)!==artifact.objectId){await readArtifact(this.repo,artifact);await git(this.repo,['update-index','--add','--cacheinfo',`100644,${oid(artifact.objectId)},${artifact.path}`],{env});}}
            else await readArtifact(this.repo,artifact);
          }
        }
        if(task.result)files.set(`${directory}/result.md`,`# ${task.result.summary}\n\n${task.result.writtenResult}\n`);
      }
      for(const archived of archives??[])files.set(`.boss/archive/${safeId(archived.id)}.json`,json(archived));
      if(allowArchive&&previousHead){
        const removedTasks=new Set(previous?.tasks.filter(task=>!tasks.some(current=>current.id===task.id)).map(task=>task.id));
        const removedArchives=new Set(previous?.archives?.filter(item=>!archives?.some(current=>current.id===item.id)).map(item=>`.boss/archive/${item.id}.json`));
        for(const file of (await git(this.repo,['ls-tree','-r','--name-only','-z',previousHead])).split('\0').filter(Boolean)){
          if(removedArchives.has(file)||[...removedTasks].some(id=>file.startsWith(`.boss/tasks/${id}/`)))await git(this.repo,['update-index','--force-remove','--',file],{env});
        }
      }
      for(const [file,content]of files){
        const oldTask=file.startsWith('.boss/tasks/')?previous?.tasks.find(task=>file.startsWith(`.boss/tasks/${task.id}/`)):undefined;
        const newTask=oldTask?tasks.find(task=>task.id===oldTask.id):undefined;
        if(existingFiles.has(file)&&oldTask&&newTask&&isDeepStrictEqual(oldTask,newTask))continue;
        const object=await git(this.repo,['hash-object','-w','--stdin'],{input:content});
        if(existingFiles.get(file)!==object)await git(this.repo,['update-index','--add','--cacheinfo',`100644,${object},${file}`],{env});
      }
      const tree=await git(this.repo,['write-tree'],{env});
      const next=await git(this.repo,['-c','commit.gpgSign=false','commit-tree',tree,...(previousHead?['-p',previousHead]:[]),'-m',message||'Save Bossbench records'],{env});
      try{await git(this.repo,['update-ref',STATE_REF,next,previousHead??'0'.repeat(next.length)]);}catch{throw new RepositoryError('RECORD_CONFLICT','Repository records changed during save. Reload before retrying.');}
      return next;
    }finally{await rm(index,{force:true});await rm(`${index}.lock`,{force:true});}
  }
  async prepareArtifacts(taskId:string,resultId:string,workspace:string,paths:string[]):Promise<Artifact[]>{
    const record=await this.load();const task=record?.tasks.find(item=>item.id===taskId);if(!task)throw new RepositoryError('TASK_MISSING','The evidence task is not active.');
    return prepareArtifacts(this.repo,task,resultId,workspace,paths);
  }
  async readArtifact(artifact:Artifact):Promise<Buffer>{return readArtifact(this.repo,artifact);}
  async readArchived(taskId:string):Promise<Task>{
    const record=await this.load();const archive=record?.archives?.find(item=>item.id===taskId);
    if(!archive)throw new RepositoryError('ARCHIVE_MISSING','This task is not archived.');
    const restored=await this.readAt(oid(archive.restoreCommit));const task=restored.tasks.find(item=>item.id===taskId);
    if(!task)throw new RepositoryError('ARCHIVE_MISSING','The retained task record is missing.');return task;
  }
  async archivedUsage(archives: ArchivedTask[] = []) {
    const active = new Set(archives.map(archive => archive.id));
    for (const id of this.archivedRuns.keys()) if (!active.has(id)) this.archivedRuns.delete(id);
    let archivedUsageError: string | undefined;
    const groups = await Promise.all(archives.map(async ({ id, restoreCommit }) => {
      let entry = this.archivedRuns.get(id);
      try {
        if (!entry || entry.commit !== restoreCommit) {
          const path = `${oid(restoreCommit)}:.boss/tasks/${safeId(id)}/task.json`;
          const runs = git(this.repo, ['show', path]).then(source => {
            const task: Task = JSON.parse(source);
            if (task.id !== id || !Array.isArray(task.runs)) throw new Error('Invalid retained task history.');
            return task.runs;
          });
          entry = { commit: restoreCommit, runs };
          this.archivedRuns.set(id, entry);
        }
        return await entry.runs;
      } catch (error) {
        if (this.archivedRuns.get(id) === entry) this.archivedRuns.delete(id);
        archivedUsageError = `Archived usage is incomplete because retained records could not be read: ${String(error)}`;
        return [];
      }
    }));
    return { archivedRuns: groups.flat(), ...(archivedUsageError ? { archivedUsageError } : {}) };
  }
  archive(record:ProjectRecord,taskIds:string[],options?:{useSavedRestorePoint:true}):Promise<ProjectRecord>{
    const snapshot=portableRecord(record);
    return this.sequence(async()=>{
      const ids=new Set(taskIds.map(safeId));if(!ids.size)throw new RepositoryError('ARCHIVE_REQUIRED','Choose at least one task to archive.');
      const selected=snapshot.tasks.filter(task=>ids.has(task.id));
      if(selected.length!==ids.size)throw new RepositoryError('TASK_MISSING','An archive task is no longer active.');
      for(const task of selected){
        if(task.execution==='running'||task.runs.some(run=>run.status==='running')||task.stage==='applying')throw new RepositoryError('TASK_BUSY','Stop or settle active work before archival.');
        if((task.childTaskIds??[]).some(id=>!ids.has(id))||(task.parentTaskId&&!ids.has(task.parentTaskId)))throw new RepositoryError('ARCHIVE_FAMILY','Archive a complete outcome and its delegated tickets together.');
        for(const result of resultVersions(task))for(const artifact of result.artifacts)await readArtifact(this.repo,artifact);
        const revisions=new Set(resultVersions(task).flatMap(result=>[result.sourceCommit,result.reviewSourceCommit,result.baseCommit,result.primaryBaseCommit]).concat([task.operation?.candidateCommit,task.operation?.appliedCommit],...(task.operationHistory??[]).map(operation=>[operation.candidateCommit,operation.appliedCommit])).filter((value):value is string=>!!value));
        for(const revision of revisions){oid(revision);await git(this.repo,['cat-file','-e',`${revision}^{commit}`]);await git(this.repo,['update-ref',`refs/bossbench/archives/${task.id}/${revision}`,revision]);}
      }
      let restoreCommit: string;
      if (options?.useSavedRestorePoint) {
        const head = await this.stateHead();
        const saved = head && await this.readAt(head);
        if (!saved || snapshot.revision !== saved.revision + 1 ||
          selected.some(task => {
            const previous = saved.tasks.find(item => item.id === task.id);
            return !previous || !isDeepStrictEqual(archiveTaskData(task), archiveTaskData(previous));
          })) {
          throw new RepositoryError('RECORD_CONFLICT','The tasks to archive must match their saved records. Refresh and retry.');
        }
        restoreCommit = head!;
      } else {
        restoreCommit = await this.write(snapshot,'Secure task records and evidence before archival');
      }
      const next=structuredClone(snapshot);next.revision++;next.tasks=next.tasks.filter(task=>!ids.has(task.id));next.archives??=[];
      for(const task of selected)next.archives.push({id:task.id,title:task.title,archivedAt:new Date().toISOString(),restoreCommit,...(task.parentTaskId?{parentTaskId:task.parentTaskId}:{}),answers:structuredClone(task.answers)});
      await this.write(next,'Archive task records and retain restore references',true);
      for (const task of selected) this.archivedRuns.set(task.id, { commit: restoreCommit, runs: Promise.resolve(task.runs) });
      return next;
    });
  }
  restore(record:ProjectRecord,taskId:string):Promise<ProjectRecord>{
    const snapshot=portableRecord(record);safeId(taskId);
    return this.sequence(async()=>{
      const archives=snapshot.archives??[];let root=archives.find(item=>item.id===taskId);if(!root)throw new RepositoryError('ARCHIVE_MISSING','This task is not archived.');
      const visited=new Set<string>();while(root.parentTaskId){if(visited.has(root.id))throw new RepositoryError('INVALID_RECORD','Archived task family contains a cycle.');visited.add(root.id);const parent=archives.find(item=>item.id===root!.parentTaskId);if(!parent)break;root=parent;}
      const selected=new Set([root.id]);let grew=true;while(grew){grew=false;for(const item of archives)if(item.parentTaskId&&selected.has(item.parentTaskId)&&!selected.has(item.id)){selected.add(item.id);grew=true;}}
      const next=structuredClone(snapshot);next.revision++;
      for(const archived of archives.filter(item=>selected.has(item.id))){
        const old=await this.readAt(oid(archived.restoreCommit));const task=old.tasks.find(item=>item.id===archived.id);if(!task)throw new RepositoryError('ARCHIVE_MISSING','Retained task data is missing.');
        task.archiveState='active';task.revision++;task.updatedAt=new Date().toISOString();
        if(!['complete','cancelled','results'].includes(task.stage) && !(task.stage==='backlog' && task.execution==='idle')){task.execution='interrupted';task.attention='recovery';task.intervention={id:`restore_${randomUUID()}`,kind:'recovery',prompt:'This task was restored from retained history. Retry explicitly to resume from its saved brief.',choices:['Retry'],createdAt:task.updatedAt};}
        next.tasks.push(task);
      }
      next.archives=archives.filter(item=>!selected.has(item.id));if(!next.archives.length)delete next.archives;
      await this.write(next,'Restore archived outcome and evidence',true);return next;
    });
  }
  exportBundle(destination:string):Promise<void>{return this.sequence(async()=>{const record=await this.load();if(!record)throw new RepositoryError('INVALID_RECORD','No Bossbench records to export.');await exportBundle(this.repo,record,destination);});}
  static importBundle(bundlePath:string,destination:string):Promise<string>{return importBundle(bundlePath,destination);}
  async readText(relativePath:string):Promise<string>{if(!relativePath.startsWith('.boss/')||relativePath.includes('\\')||relativePath.split('/').includes('..'))throw new RepositoryError('INVALID_RECORD','Only Bossbench repository records may be read.');return git(this.repo,['show',`${STATE_REF}:${relativePath}`]);}
  static digest(content:string|Buffer):string{return digest(content);}
}
