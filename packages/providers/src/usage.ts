import type { ModelUsage, Usage } from '../../contracts/src/index.js';

const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** Provider totals are cumulative snapshots. Never add repeated notifications/results. */
export function codexUsage(total: Record<string, unknown>, model: string | undefined, measurementId: string, partial = false): Usage {
  const row: ModelUsage = { model: model ?? 'unattributed' };
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens', 'reasoningOutputTokens'] as const) {
    const value = number(total[key]); if (value !== undefined) row[key] = value;
  }
  return { status: partial || row.totalTokens === undefined ? 'partial' : 'measured', source: 'codex.thread.tokenUsage.total', measuredAt: new Date().toISOString(), measurementId, ...(model ? { model } : {}), inputTokens: row.inputTokens, outputTokens: row.outputTokens, totalTokens: row.totalTokens, models: [row] };
}

export function claudeUsage(snapshot: { modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number; thinkingTokens?: number; costUSD?: number }>; total_cost_usd?: number }, measurementId: string, partial = false): Usage {
  const models: ModelUsage[] = Object.entries(snapshot.modelUsage ?? {}).map(([model, value]) => {
    // Anthropic inputTokens excludes the separately counted cache read/write inputs.
    const uncached = number(value.inputTokens); const cachedInputTokens = number(value.cacheReadInputTokens); const cacheWriteInputTokens = number(value.cacheCreationInputTokens);
    const inputTokens = uncached === undefined ? undefined : uncached + (cachedInputTokens ?? 0) + (cacheWriteInputTokens ?? 0);
    const outputTokens = number(value.outputTokens);
    return { model, inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens, reasoningOutputTokens: number(value.thinkingTokens), totalTokens: inputTokens === undefined || outputTokens === undefined ? undefined : inputTokens + outputTokens, cost: number(value.costUSD) };
  });
  const sum = (key: 'inputTokens' | 'outputTokens' | 'totalTokens') => models.length && models.every(model => model[key] !== undefined) ? models.reduce((total, model) => total + model[key]!, 0) : undefined;
  const measured = models.length > 0 && models.every(model => model.totalTokens !== undefined);
  const cost = number(snapshot.total_cost_usd);
  return { status: measured ? (partial ? 'partial' : 'measured') : (models.length || cost ? 'partial' : 'unavailable'), source: 'claude.result.modelUsage', measurementId, measuredAt: new Date().toISOString(), models, ...(models.length === 1 ? { model: models[0]!.model } : {}), inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), totalTokens: sum('totalTokens'), ...(cost !== undefined && (measured || cost > 0) ? { cost, costKind: 'estimated', currency: 'USD' } : {}) };
}

/** Message ids identify replacements, not independent billable events. Only a partial main-loop view. */
export function claudePartialUsage(messages: Iterable<{ model: string; usage: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } }>, measurementId: string): Usage {
  const modelUsage: Record<string, {inputTokens:number;outputTokens:number;cacheReadInputTokens:number;cacheCreationInputTokens:number}> = {};
  for (const message of messages) {
    const row = modelUsage[message.model] ??= { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
    row.inputTokens += number(message.usage.input_tokens) ?? 0; row.outputTokens += number(message.usage.output_tokens) ?? 0;
    row.cacheReadInputTokens += number(message.usage.cache_read_input_tokens) ?? 0; row.cacheCreationInputTokens += number(message.usage.cache_creation_input_tokens) ?? 0;
  }
  return { ...claudeUsage({ modelUsage }, measurementId, true), source: 'claude.assistant.message.usage.partial' };
}
