import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk/core';
import { z } from 'zod';
import type { AgentRunRequest } from '../../contracts/src/index.js';
import { command } from './process.js';

const hash = (value: unknown): string => { if (typeof value !== 'string' || !/^[a-f0-9]{40,64}$/i.test(value)) throw new Error('The runtime did not provide a valid accepted Git revision.'); return value; };
/** Fixed Git operations, never a shell. Context supplies accepted sources; the model cannot choose other repositories. */
export function claudeGitServer(request: AgentRunRequest) {
  const git = (args: string[], input?: string) => command('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', ...args], { cwd: request.cwd, signal: request.signal, input, env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '0', GIT_CONFIG_PARAMETERS: undefined, GIT_CONFIG: undefined, GIT_TERMINAL_PROMPT: '0', GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined, GIT_INDEX_FILE: undefined, GIT_OBJECT_DIRECTORY: undefined, GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined, GIT_EXTERNAL_DIFF: undefined } });
  return createSdkMcpServer({ name: 'bossbench_git', version: '1.0.0', tools: [tool('workspace', 'Inspect, commit, or integrate only this assigned private workspace. No shell commands. Use commit after editing requested files; use integrate only for runtime-supplied accepted source revisions.', { action: z.enum(['status', 'diff', 'commit', 'integrate']), message: z.string().max(500).optional() }, async input => {
    try {
      if (request.role !== 'worker' && request.role !== 'integrator') throw new Error('This role is read-only.');
      let output: string;
      switch (input.action) {
        case 'status': output = await git(['status', '--short']); break;
        case 'diff': output = await git(['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--']); break;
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
      return { content: [{ type: 'text' as const, text: output.slice(0, 32_000) }] };
    } catch (error) { return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] }; }
  })] });
}
