import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RunRecord, Task, TaskTiming } from '../../contracts/src/index';
import { summarizeTiming, taskWallTime } from './usage';
import { analysisMessage, historicalTokens, parallelMilliseconds } from './task-intelligence';
import { UsagePanel } from './components/UsagePanel';

const date=(seconds:number)=>new Date(Date.UTC(2026,0,1)+seconds*1000).toISOString();
const task=(timing?:TaskTiming)=>({id:'task',createdAt:date(0),updatedAt:date(20),stage:'results',runs:[],timing,resultHistory:[{createdAt:date(20)}]} as unknown as Task);
describe('durable task timing presentation',()=>{
  it('stops time to first result, separates review wait, and merges overlapping child blockers',()=>{
    const parent=task({commands:[{id:'c',command:'npm test',category:'check',status:'complete',startedAt:date(16),finishedAt:date(18)}],transitions:[
      {at:date(0),state:'working',stage:'execution'},{at:date(5),state:'blocked',stage:'validation'},
      {at:date(15),state:'working',stage:'validation'},{at:date(20),state:'review',stage:'results'},
    ]});
    const child=task({commands:[],transitions:[{at:date(4),state:'blocked',stage:'validation'},{at:date(12),state:'finished',stage:'results'}]});
    expect(summarizeTiming(parent,[parent,child],Date.parse(date(40)))).toMatchObject({firstResultMs:20000,blockedMs:11000,reviewMs:20000,checkMs:2000,partial:false});
    expect(summarizeTiming(parent,[parent,child],Date.parse(date(50))).firstResultMs).toBe(20000);
  });
  it('stops the wall clock when a delegated ticket finishes while its parent remains open for review', () => {
    const ready = { ...task(), evidence: 'ready', attention: 'none', execution: 'idle', integration: 'none',
      result: { id: 'ready', createdAt: date(20) } } as Task;
    const ticket = { ...ready, parentTaskId: 'parent', updatedAt: date(40) };
    expect(taskWallTime(ticket, Date.parse(date(60)))).toBe(20_000);
    expect(taskWallTime(ready, Date.parse(date(60)))).toBe(60_000);
    expect(taskWallTime({ ...ticket, timing: { commands: [], transitions: [{ at: date(25), state: 'finished', stage: 'results' }] } },
      Date.parse(date(60)))).toBe(25_000);
  });
  it('labels missing historical stage and command timing instead of inventing zero durations',()=>{
    const html=renderToStaticMarkup(React.createElement(UsagePanel,{runs:[],task:task()}));
    expect(html).toContain('Time to first result');
    expect(html).toContain('Unavailable');
    expect(html).toContain('timing is partial');
    expect(summarizeTiming(task()).available).toBe(false);
  });
  it('preserves exact measurements, configuration and command records in the task dashboard', () => {
    const measuredRun: RunRecord = {
      id: 'worker', role: 'worker', status: 'complete', startedAt: date(0), finishedAt: date(10),
      configuration: { provider: 'codex', model: 'requested-model' },
      actualConfiguration: { provider: 'codex', model: 'reported-model', effort: 'high' },
      usage: { status: 'measured', totalTokens: 9521 },
    };
    const completedTask = {
      ...task({
        commands: [{ id: 'c', command: 'npm test', category: 'check', status: 'complete', startedAt: date(16), finishedAt: date(18) }],
        transitions: [
          { at: date(0), state: 'working', stage: 'execution' },
          { at: date(10), state: 'review', stage: 'results' },
          { at: date(20), state: 'finished', stage: 'complete' },
        ],
      }),
      stage: 'complete' as const,
    };
    const html = renderToStaticMarkup(React.createElement(UsagePanel, { runs: [measuredRun, measuredRun], task: completedTask }));
    expect(html).toContain('9,521 measured tokens');
    expect(html).toContain('1 completed');
    expect(html).toContain('Resource explorer');
    expect(html).toContain('reported-model');
    expect(html).toContain('high');
    expect(html).toContain('No cost reported');
    expect(html).toContain('Runtime diagnostics');
    expect(html).toContain('npm test');
  });
  it('counts concurrent wall time once across roles, including active runs, duplicates and missing finishes', () => {
    const run = (id: string, start: number, end?: number): RunRecord => ({
      id, role: 'worker', status: end === undefined ? 'running' : 'complete', configuration: { provider: 'fake' },
      startedAt: date(start), finishedAt: end === undefined ? undefined : date(end),
    });
    const a = run('a', 1, 10);
    const runs = [a, a, run('b', 4, 8), run('c', 5), run('d', 10, 14), { ...run('old', 1), status: 'interrupted' as const }];
    expect(parallelMilliseconds(runs, Date.parse(date(12)))).toBe(8000);
  });
  it('uses fully measured earlier tasks of the same scope for comparisons and the on-demand analysis', () => {
    const current = { ...task(), createdAt: date(30), id: 'current' };
    const older = (id: string, tokens: number): Task => ({ ...task(), id, stage: 'complete', runs: [{
      id, role: 'worker', status: 'complete', configuration: { provider: 'fake' }, startedAt: date(1), finishedAt: date(3),
      usage: { totalTokens: tokens, status: 'measured' },
    }] });
    const peers = [older('a', 25), older('b', 2), older('c', 12), { ...older('future', 100), updatedAt: date(40) },
      { ...older('feature', 500), childTaskIds: ['a'] }, { ...older('missing', 200), runs: [] }];
    expect(historicalTokens(current, peers)).toEqual({ count: 3, scope: 'task', median: 12 });
    const message = analysisMessage(current, [older('included', 24)], Date.parse(date(40)), peers);
    expect(message).toContain('24 tokens (measured)');
    expect(message).toContain('200%');
    expect(message).toContain('Cost unavailable');
  });
});
