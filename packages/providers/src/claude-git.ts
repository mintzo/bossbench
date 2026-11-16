import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk/core';
import { z } from 'zod';
import type { AgentRunRequest } from '../../contracts/src/index.js';
import { command } from './process.js';

const hash = (value: unknown): string => { if (typeof value !== 'string' || !/^[a-f0-9]{40,64}$/i.test(value)) throw new Error('The runtime did not provide a valid accepted Git revision.'); return value; };
export const reviewGitActions = ['status', 'source-diff', 'review-diff', 'review-file'];
const inputSchema = { action: z.enum(['status', 'diff', 'commit', 'integrate', 'source-diff', 'review-diff', 'review-file']), message: z.string().max(500).optional(), path: z.string().max(1000).optional() };
/** Fixed Git operations, never a shell. Context supplies accepted sources; the model cannot choose other repositories. */
export function claudeGitServer(request: AgentRunRequest) {
  return createSdkMcpServer({ name: 'bossbench_git', version: '1.0.0', tools: [tool('workspace', 'Inspect, commit, or integrate only this assigned workspace. No shell commands. Reviewers can use source-diff for the application changes, review-diff for the separate preview changes (optionally filtered by path), and review-file with path to read a preview file from the runtime-supplied review revision. Workers commit application changes first and remember that SHA before committing review scaffolding.', inputSchema, input => claudeGitOperation(request,input))] });
}
export async function claudeGitOperation(request: AgentRunRequest, input: z.infer<z.ZodObject<typeof inputSchema>>) {
  const git = (args: string[], input?: string) => command('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', ...args], { cwd: request.cwd, signal: request.signal, input, env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '0', GIT_CONFIG_PARAMETERS: undefined, GIT_CONFIG: undefined, GIT_TERMINAL_PROMPT: '0', GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined, GIT_INDEX_FILE: undefined, GIT_OBJECT_DIRECTORY: undefined, GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined, GIT_EXTERNAL_DIFF: undefined } });
    try {
      if (request.role !== 'worker' && request.role !== 'integrator' && !(request.role === 'reviewer' && reviewGitActions.includes(input.action))) throw new Error('This role is read-only.');
      if(input.path && (input.path.startsWith('/') || input.path.includes('\\') || input.path.split('/').some(part=>['..','.','.git','.claude','.codex','.aws','.ssh','.agents'].includes(part.toLowerCase())))) throw new Error('Choose an ordinary project-relative review file.');
      let output: string;
      switch (input.action) {
        case 'status': output = `HEAD ${await git(['rev-parse','HEAD'])}\n${await git(['status', '--short'])}`; break;
        case 'diff': output = await git(['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--']); break;
        case 'source-diff':
        case 'review-diff': {
          const source=hash(request.context?.sourceCommit);
          const base=input.action==='source-diff' ? hash(request.context?.baseCommit) : source;
          const target=input.action==='source-diff' ? source : hash(request.context?.reviewSourceCommit);
          output=await git(['--literal-pathspecs','diff','--no-ext-diff','--no-textconv',base,target,'--',...(input.path?[input.path]:[])]);break;
        }
        case 'review-file': {
          if(!input.path) throw new Error('Supply the project-relative review file path.');
          output=await git(['show',`${hash(request.context?.reviewSourceCommit)}:${input.path}`]);break;
        }
        case 'integrate': {
          if (request.role !== 'integrator') throw new Error('Only the integrator may apply accepted source deltas.');
          const context = request.context ?? {};
          const sources = Array.isArray(context.sources) && context.sources.length ? context.sources as {sourceCommit:unknown;baseCommit:unknown}[] : [{sourceCommit:context.sourceCommit,baseCommit:context.baseCommit}];
          if ((await git(['status', '--porcelain'])).trim()) throw new Error('Integration needs a clean candidate; resolve existing changes before applying sources.');
          for (const source of sources) { const patch = await git(['diff', '--no-ext-diff', '--no-textconv', '--binary', hash(source.baseCommit), hash(source.sourceCommit), '--']); if (patch) await git(['apply', '--3way', '--index', '--binary', '-'], patch); }
          output = 'Accepted source deltas applied. Inspect the result, resolve any conflicts, and call commit.'; break;
        }
        case 'commit': {
          await git(['add', '--all', '--', '.']);
          if (!(await git(['diff', '--cached', '--name-only'])).trim()) { output = `No changes to commit. HEAD ${(await git(['rev-parse', 'HEAD'])).trim()}`; break; }
          const operation = request.context?.operationId;
          if (operation !== undefined && (typeof operation !== 'string' || !/^[A-Za-z0-9_-]+$/.test(operation))) throw new Error('Invalid runtime operation identifier.');
          const message = `${input.message?.trim() || `Prepare ${request.role} result`}${operation ? `\n\nBossbench-Operation: ${operation}` : ''}`;
          await git(['-c', 'user.name=Bossbench Worker', '-c', 'user.email=worker@bossbench.local', 'commit', '-m', message]);
          output = `Committed ${(await git(['rev-parse', 'HEAD'])).trim()}.\n${await git(['status', '--short'])}`; break;
        }
      }
      return { content: [{ type: 'text' as const, text: output.slice(0, 32_000) + (output.length>32_000?'\n[Truncated. Inspect individual paths before deciding.]':'') }] };
    } catch (error) { return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] }; }
}
