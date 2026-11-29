import { readFile, stat, mkdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ProjectRecipe, CommandSpec } from '../../contracts/src/index.js';
import { DEFAULT_COMMAND_TIMEOUT_MS } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { ProcessResources, type ResourceLease } from '../../processes/src/index.js';
import { fingerprint, readJson, writeJson } from './workspaces.js';

interface Installed { fingerprint: string; installation: string }
const optionalFile = async (file: string) => readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
export const npmLockfileMismatch = (message:string):boolean => /npm ci.*can only install packages[\s\S]*in sync/i.test(message);

export class PreparationFailure extends Error {
  constructor(message: string, readonly sourceTree: string | undefined, readonly command: CommandSpec | undefined, readonly refreshNpmLockfile = false) { super(message); }
  get needsAccess(): boolean {
    return /(?:npm (?:error|ERR!)\s+(?:code\s+)?(?:E401|E403|E404|ENEEDAUTH|EACCES|EPERM|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|ETIMEDOUT|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|EBADENGINE)\b)|(?:spawn \S+ (?:ENOENT|EACCES|EPERM))|(?:authentication required|permission denied|operation not permitted|unable to authenticate)/i.test(this.message);
  }
}

/** Setup is owned by the runtime, before implementation and verification. */
export class WorkspacePreparation {
  private customPrepared = new Map<string, string>();
  constructor(private directory: string, private processes: ProcessResources, private observe?: (lease: ResourceLease, command: CommandSpec) => Promise<((status: 'complete' | 'failed' | 'interrupted', output?: string) => Promise<void>) | undefined>) {}

  async refreshNpmLockfile(workspace: string, lease: ResourceLease, signal: AbortSignal, timeoutMs: number): Promise<void> {
    // Resolve within the existing manifest constraints; lifecycle scripts and
    // force/legacy-peer-deps bypasses are deliberately excluded from this step.
    const command = {command:'npm',args:['install','--package-lock-only','--ignore-scripts','--include=dev','--prefer-offline','--no-audit','--no-fund']};
    const finish = await this.observe?.(lease,command);
    const cache=join(this.directory,'cache','npm');await mkdir(cache,{recursive:true});
    try { await this.processes.run({command,cwd:workspace,lease,signal,timeoutMs,env:{npm_config_cache:cache}});await finish?.('complete'); }
    catch(error) {await finish?.(signal.aborted?'interrupted':'failed');throw await this.failure(workspace,error,command);}
  }

  private async failure(workspace:string,error:unknown,command?:CommandSpec,automaticInstall=false):Promise<PreparationFailure> {
    const message=error instanceof Error?error.message:String(error);
    // Include tracked edits left by setup so a changed source counts as progress.
    const sourceTree=await Promise.all([git(workspace,['rev-parse','HEAD^{tree}']),git(workspace,['diff','HEAD','--'])]).then(values=>fingerprint(values)).catch(()=>undefined);
    return new PreparationFailure(`Project preparation failed. ${message}`,sourceTree,command,automaticInstall && npmLockfileMismatch(message));
  }

  private async installation(workspace: string): Promise<string | undefined> {
    const lock = await optionalFile(join(workspace, 'node_modules', '.package-lock.json'));
    if (!lock) {
      const pkg = JSON.parse(await optionalFile(join(workspace,'package.json')) ?? '{}');
      return !pkg.workspaces && !Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies }).length ? fingerprint('no dependencies') : undefined;
    }
    try {
      const entries = Object.keys(JSON.parse(lock).packages ?? {}).filter(name => name.startsWith('node_modules/') && !name.split('/').includes('..'));
      // Detect interrupted installs and removed/empty package directories, not
      // merely the existence of node_modules (the original Vitest failure).
      for (const entry of entries) if (!(await stat(join(workspace, entry, 'package.json')).catch(() => undefined))?.isFile()) return undefined;
      return fingerprint(lock);
    } catch { return undefined; }
  }

  async prepare(workspace: string, recipe: ProjectRecipe, lease: ResourceLease, signal?: AbortSignal, timeoutMs = recipe.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS): Promise<void> {
    let failedCommand:CommandSpec|undefined;let automaticInstall=false;
    const run = async (command: CommandSpec, env?: NodeJS.ProcessEnv, configured = false) => {
      failedCommand=command;
      const finish = await this.observe?.(lease, command);
      try {
        const output = await this.processes.run({ command, cwd: workspace, lease, signal, env, timeoutMs });
        await finish?.('complete', configured ? output : undefined);
        return output;
      } catch (error) {
        await finish?.(signal?.aborted ? 'interrupted' : 'failed', configured ? String(error) : undefined);
        throw error;
      }
    };
    try {
      const packageText = await optionalFile(join(workspace, 'package.json'));
      const pkg = packageText ? JSON.parse(packageText) : undefined;
      const explicitInstall = recipe.prepare?.some(item => /^(npm|pnpm|yarn)(\.cmd)?$/.test(basename(item.command)) && (!item.args.length || item.args.some(arg => ['ci', 'install', 'i'].includes(arg))));
      const otherLockfile = (await Promise.all(['pnpm-lock.yaml','yarn.lock','bun.lock','bun.lockb'].map(file=>stat(join(workspace,file)).catch(()=>undefined)))).some(Boolean);
      const npmProject = pkg && (typeof pkg.packageManager === 'string' ? pkg.packageManager.startsWith('npm@') : !otherLockfile);
      if (recipe.dependencySetup !== 'manual' && npmProject && !explicitInstall) {
        const files = (await git(workspace, ['ls-files', '-z', '--', 'package.json', '**/package.json', '.npmrc', '**/.npmrc'])).split('\0').filter(Boolean);
        const inputs = await Promise.all([...new Set([...files, 'package.json', 'package-lock.json', 'npm-shrinkwrap.json', '.npmrc'])].sort().map(async file => [file, await optionalFile(join(workspace, file))]));
        // npm can print configuration warnings alongside its JSON. Only errors should interrupt this version probe.
        const versions = JSON.parse(await run({ command: 'npm', args: ['--versions', '--json', '--loglevel=error'] }));
        const toolchain = { node: versions.node, npm: versions.npm, platform: process.platform, arch: process.arch };
        const key = fingerprint({ inputs, toolchain, include: 'dev' });
        const receiptPath = join(this.directory, 'prepared', `${fingerprint(workspace)}.json`);
        const previous = await readJson<Installed>(receiptPath);
        const installation = await this.installation(workspace);
        if (previous?.fingerprint !== key || !installation || installation !== previous.installation) {
          await rm(receiptPath, { force: true });
          const cache = join(this.directory, 'cache', 'npm');
          await mkdir(cache, { recursive: true });
          const locked = inputs.some(([file, contents]) => ['package-lock.json', 'npm-shrinkwrap.json'].includes(file!) && contents !== null);
          automaticInstall=locked;
          await run({ command: 'npm', args: [locked ? 'ci' : 'install', '--include=dev', '--prefer-offline', '--no-audit', '--no-fund', ...(locked ? [] : ['--package-lock=false'])] }, { npm_config_cache: cache });
          automaticInstall=false;
          const installed = await this.installation(workspace);
          if (!installed) throw new Error('npm did not produce a complete dependency installation.');
          await writeJson(receiptPath, { fingerprint: key, installation: installed });
        }
      }
      if (recipe.prepare?.length) {
        // Custom setup may use per-attempt resources and may depend on any
        // tracked source. Run again for new leases or changed source/recipes.
        const key = fingerprint({ tree: await git(workspace, ['rev-parse', 'HEAD^{tree}']), commands: recipe.prepare });
        const location = `${lease.id}:${workspace}`;
        if (this.customPrepared.get(location) !== key) {
          this.customPrepared.delete(location);
          for (const command of recipe.prepare) await run(command, undefined, true);
          this.customPrepared.set(location, key);
        }
      }
    } catch (error) {
      throw await this.failure(workspace,error,failedCommand,automaticInstall);
    }
  }
}
