import type { AgentAdapter } from '../../contracts/src/index.js';
import { CodexAdapter, type CodexOptions } from './codex.js';
import { FakeAdapter } from './fake.js';
import { ClaudeAdapter, type ClaudeOptions } from './claude.js';

export { CodexAdapter, ClaudeAdapter, FakeAdapter };
export type { CodexOptions, ClaudeOptions };
export { codexUsage, claudeUsage } from './usage.js';
export function createAdapters(options: { codex?: CodexOptions; claude?: ClaudeOptions } = {}): AgentAdapter[] { return [new CodexAdapter(options.codex), new ClaudeAdapter(options.claude), new FakeAdapter()]; }
