import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProviderStatus, RunRecord, Task } from '../../contracts/src/index';
import { summarizeRuns } from './usage';
import { agentConfigurationIssue } from './components/AgentFields';
import { resultRevisions } from './components/ResultPanel';
import { AccountAllowancePanel, UsagePanel } from './components/UsagePanel';

const run = (id: string, usage?: RunRecord['usage']): RunRecord => ({ id, role: 'worker', configuration: { provider: 'fake' }, status: 'complete', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:10Z', usage } as RunRecord);
describe('honest usage and configuration presentation', () => {
  it('deduplicates a run across feature and archived collections without treating missing usage as zero', () => {
    const measured = run('a', { status: 'measured', totalTokens: 50, cost: 0.1, costKind: 'reported', currency: 'USD' });
    const result = summarizeRuns([measured, measured, run('b')]);
    expect(result).toMatchObject({ runCount: 2, totalTokens: 50, tokenStatus: 'partial', agentMilliseconds: 20_000 });
    expect(result.costs).toEqual([{ currency: 'USD', value: 0.1, estimated: false, partial: true }]);
    expect(summarizeRuns([run('unknown')]).totalTokens).toBeUndefined();
  });
  it('keeps currencies separate and marks estimates and missing archived records', () => {
    const runs = [run('a', { status: 'partial', cost: 0.1, costKind: 'estimated', currency: 'USD' }), run('b', { status: 'measured', cost: 0.2, costKind: 'reported', currency: 'EUR' })];
    expect(summarizeRuns(runs).costs).toHaveLength(2);
    const html = renderToStaticMarkup(React.createElement(UsagePanel, {runs, incompleteReason: 'Archived usage is unavailable'}));
    expect(html).toContain('Archived usage is unavailable'); expect(html).toContain('partial subtotal');
  });
  it('uses verified model defaults and rejects unsupported effort instead of substituting a model', () => {
    const providers: ProviderStatus[] = [{ id: 'codex', installed: true, ready: true, defaultModel: 'b', models: [{ id: 'a', name: 'A', efforts: ['high'] }, { id: 'b', name: 'B', efforts: ['low'] }] }];
    expect(agentConfigurationIssue(providers, { provider: 'codex', effort: 'low' })).toBeUndefined();
    expect(agentConfigurationIssue(providers, { provider: 'codex', effort: 'high' })).toContain('not supported');
    expect(agentConfigurationIssue(providers, { provider: 'codex', model: 'missing' })).toContain('supported catalog');
    expect(agentConfigurationIssue([{ ...providers[0], defaultModel: undefined }], { provider: 'codex', effort: 'low' })).toBeUndefined();
  });
  it('reports account limit freshness separately from project usage without inventing percentages', () => {
    const html = renderToStaticMarkup(React.createElement(AccountAllowancePanel, {providers: [{ id: 'claude', ready: true, installed: true }], allowances: [{ provider: 'claude', status: 'unavailable', scope: 'account', windows: [], refreshedAt: '2026-01-01T00:00:00Z', message: 'Not provided for this account mode.' }]}));
    expect(html).toContain('Unavailable from provider'); expect(html).toContain('Last refresh attempt'); expect(html).not.toContain('%');
  });
  it('retains prior revisions while the current revision replaces its own stale copy', () => {
    const old = { id: 'old', createdAt: '2026-01-01', summary: 'Earlier' };
    const current = { id: 'current', createdAt: '2026-01-02', summary: 'Latest' };
    expect(resultRevisions({ resultHistory: [old, { ...current, summary: 'Stale' }], result: current } as Task)).toEqual([old, current]);
  });
});
