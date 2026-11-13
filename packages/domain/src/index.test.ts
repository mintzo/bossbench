import { describe, expect, it } from 'vitest';
import { parsePlan } from './index.js';
const ticket=(key:string,dependsOn:string[]=[])=>({key,title:key,description:`Prepare ${key}`,acceptanceCriteria:['A concrete result is present.'],steps:['Implement and verify the scoped output.'],dependsOn,resources:[]});
const plan={title:'Feature',summary:'Prepare a verified feature.',acceptanceCriteria:['All parts work together.'],steps:['Delegate and review.'],question:null};
describe('Boss delegated plan validation',()=>{
  it('accepts a concrete dependency DAG and nullable no-split plans',()=>{expect(parsePlan({...plan,tickets:[ticket('alpha'),ticket('combined',['alpha'])]}).tickets).toHaveLength(2);expect(parsePlan({...plan,tickets:null}).tickets).toBeUndefined();});
  it('rejects missing dependencies, duplicate keys and cycles before delegation',()=>{expect(()=>parsePlan({...plan,tickets:[ticket('a',['absent'])]})).toThrow(/missing/);expect(()=>parsePlan({...plan,tickets:[ticket('a'),ticket('a')]})).toThrow(/unique/);expect(()=>parsePlan({...plan,tickets:[ticket('a',['b']),ticket('b',['a'])]})).toThrow(/cycle/);});
});
