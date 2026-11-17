import type { AgentEvent } from '../../contracts/src/index.js';

type Activity = NonNullable<AgentEvent['activity']>;
const text = (value: unknown): string | undefined => typeof value === 'string' ? value.slice(0, 300) : undefined;

/** Only action metadata: never copy reasoning, file contents, arguments, or output wholesale. */
export function codexActivity(item: Record<string, unknown>, completed: boolean): Activity | undefined {
  if (typeof item.id !== 'string') return;
  const labels: Record<string, string> = {
    commandExecution: 'Running command', fileChange: 'Editing files', mcpToolCall: 'Using tool',
    dynamicToolCall: 'Using tool', webSearch: 'Searching the web', contextCompaction: 'Compacting context',
    reasoning: 'Processing task', agentMessage: 'Preparing response', plan: 'Updating plan',
  };
  const label = labels[String(item.type)];
  if (!label) return;
  const failed = item.status === 'failed' || item.status === 'declined' || item.success === false || (typeof item.exitCode === 'number' && item.exitCode !== 0);
  const detail = item.type === 'commandExecution' ? text(item.command)
    : item.type === 'fileChange' && Array.isArray(item.changes) ? item.changes.slice(0, 4).map(change => text(change?.path)).filter(Boolean).join(', ')
    : item.type === 'mcpToolCall' || item.type === 'dynamicToolCall' ? text(item.tool) : undefined;
  const tool = ['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch'].includes(String(item.type));
  return { id: item.id, label, detail, ...(tool ? { kind: 'tool' } : {}), status: completed ? failed ? 'failed' : 'complete' : 'running' };
}

export function claudeToolActivity(id: string, name: string, input: unknown): Activity {
  const labels: Record<string, string> = { Read: 'Reading file', Glob: 'Finding files', Grep: 'Searching files', Edit: 'Editing file', Write: 'Writing file', Bash: 'Running command', 'mcp__bossbench_git__workspace': 'Running Git operation' };
  const data = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const detail = ['Read', 'Edit', 'Write'].includes(name) ? text(data.file_path)
    : name === 'Glob' || name === 'Grep' ? text(data.pattern)
    : name === 'Bash' ? text(data.command) : name;
  return { id, label: labels[name] ?? 'Using tool', detail, kind: 'tool', status: 'running' };
}
