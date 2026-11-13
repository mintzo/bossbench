import type { AgentAdapter, AgentRunRequest, AgentRunResponse, ProviderStatus } from '../../contracts/src/index.js';
import { CodexAdapter, type CodexOptions } from './codex.js';
import { FakeAdapter } from './fake.js';
import { command, findExecutable } from './process.js';

export { CodexAdapter, FakeAdapter };
export type { CodexOptions };

export class ClaudeAdapter implements AgentAdapter {
  readonly id = 'claude' as const;
  async detect(): Promise<ProviderStatus> {
    const executable = await findExecutable('claude');
    let version: string | undefined;
    if (executable) { try { version = (await command(executable, ['--version'])).trim(); } catch { /* Detection remains nonfatal. */ } }
    return { id: this.id, installed: Boolean(executable), ready: false, version, message: 'Claude Code support is planned for the provider-portability milestone. This build runs Codex and the explicit sample provider.' };
  }
  async run(_request: AgentRunRequest): Promise<AgentRunResponse> { throw new Error('Claude Code is not implemented in this milestone. Select Codex or the sample provider.'); }
}

export function createAdapters(options: { codex?: CodexOptions } = {}): AgentAdapter[] { return [new CodexAdapter(options.codex), new ClaudeAdapter(), new FakeAdapter()]; }
