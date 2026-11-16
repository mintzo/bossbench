import { describe, expect, it } from 'vitest';
import type { BossPlan, PlannedTicket } from '../../contracts/src/index.js';
import { parsePlan } from '../../domain/src/index.js';
import { streamlinePlan, verificationPolicy } from './planning.js';

const ticket = (key:string,dependsOn:string[]=[]):PlannedTicket => ({key,title:key,description:key,steps:[`Implement ${key}`],acceptanceCriteria:[`${key} works`],dependsOn,resources:[]});
const plan = (tickets:PlannedTicket[]):BossPlan => ({title:'Cache account profile',summary:'Keep the loaded name',steps:['Fix the cache'],acceptanceCriteria:['Reopening adds no request'],tickets});
describe('task planning scope',()=>{
  it('keeps a state/menu/tests chain in one worker without losing its requirements or dependency order',()=>{
    const result=streamlinePlan(parsePlan(plan([ticket('tests',['menu']),ticket('state'),ticket('menu',['state'])])));
    expect(result.tickets).toBeUndefined();
    expect(result.acceptanceCriteria).toEqual(['Reopening adds no request','state works','menu works','tests works']);
    expect(result.steps).toEqual(['Fix the cache','state: state','state: Implement state','menu: menu','menu: Implement menu','tests: tests','tests: Implement tests']);
  });
  it('preserves useful independent work and explicitly justified substantial deliverables',()=>{
    expect(streamlinePlan(plan([ticket('a'),ticket('b'),ticket('combined',['a','b'])])).tickets).toHaveLength(3);
    expect(streamlinePlan({...plan([ticket('a'),ticket('b',['a'])]),delegationReason:'Two substantial deliverables with separate ownership.'}).tickets).toHaveLength(2);
    // Keep scheduler-owned locks, even for a serial chain that would otherwise fold.
    expect(streamlinePlan(plan([{...ticket('a'),resources:['shared']},{...ticket('b',['a']),resources:['shared']}])).tickets).toHaveLength(2);
  });
  it('gives planning the actual browser capabilities and retains configured checks',()=>{
    expect(verificationPolicy({check:[{command:'npm',args:['test']}]})).toContain('not configured');
    const policy=verificationPolicy({check:[],preview:{command:'npm',args:['start']},browserCheck:[{command:'node',args:['smoke.cjs']}]});
    expect(policy).toContain('Browser execution through Bossbench is configured');
    expect(policy).toContain('smoke.cjs');
    expect(policy).toContain('Existing configured checks remain required');
  });
});
