import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RunRecord, Task, TaskTiming } from '../../contracts/src/index';
import { summarizeTiming } from './usage';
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
  it('labels missing historical stage and command timing instead of inventing zero durations',()=>{
    const html=renderToStaticMarkup(React.createElement(UsagePanel,{runs:[],task:task()}));
    expect(html).toContain('Time to first result');
    expect(html).toContain('Unavailable');
    expect(html).toContain('timing is partial');
    expect(summarizeTiming(task()).available).toBe(false);
  });
  it('shows measured tokens, individual timing bars, and distinct run usage', () => {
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
    expect(html.match(/width:50%/g)).toHaveLength(2);
    expect(html).toContain('Run usage (1)');
    expect(html).toContain('reported-model');
    expect(html).toContain('high');
    expect(html).toContain('Provider measured');
    expect(html).toContain('No cost reported');
    expect(html).toContain('Command timings (1)');
    expect(html).toContain('npm test');
  });
});
