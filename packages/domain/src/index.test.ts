import { describe, expect, it } from 'vitest';
import { parsePlan } from './index.js';
const ticket=(key:string,dependsOn:string[]=[])=>({key,title:key,description:`Prepare ${key}`,acceptanceCriteria:['A concrete result is present.'],steps:['Implement and verify the scoped output.'],dependsOn,resources:[]});
const plan={title:'Feature',summary:'Prepare a verified feature.',acceptanceCriteria:['All parts work together.'],steps:['Delegate and review.'],question:null};
describe('Boss delegated plan validation',()=>{
  it('accepts a concrete dependency DAG and nullable no-split plans',()=>{expect(parsePlan({...plan,tickets:[ticket('alpha'),ticket('combined',['alpha'])]}).tickets).toHaveLength(2);expect(parsePlan({...plan,tickets:null}).tickets).toBeUndefined();});
  it('rejects missing dependencies, duplicate keys and cycles before delegation',()=>{expect(()=>parsePlan({...plan,tickets:[ticket('a',['absent'])]})).toThrow(/missing/);expect(()=>parsePlan({...plan,tickets:[ticket('a'),ticket('a')]})).toThrow(/unique/);expect(()=>parsePlan({...plan,tickets:[ticket('a',['b']),ticket('b',['a'])]})).toThrow(/cycle/);});
});

it('retains the actions attached to question choices and accepts older questions', () => {
  const question = { prompt: 'Which integration should be used?', choices: ['Use existing integration', 'Create local adapter'] };
  const choiceDetails = [
    { answer: 'Use existing integration', description: 'Provide its location and interface.', mode: 'details' },
    { answer: 'Create local adapter', description: 'Build a shared adapter in this repository.', mode: 'direct' },
  ];
  expect(parsePlan({ ...plan, question }).question).toEqual(question);
  expect(parsePlan({ ...plan, question: { ...question, choiceDetails } }).question).toEqual({ ...question, choiceDetails });
});
