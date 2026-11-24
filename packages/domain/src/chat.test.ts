import { describe, expect, it } from 'vitest';
import { parseBossChatResponse } from './chat.js';

const task = { type: 'createTask', title: 'Fix signup', description: 'Fix the signup button and verify its behavior.', start: true };
describe('project Boss response validation', () => {
  it('accepts normal conversation with no actions and preserves explicit backlog intent', () => {
    expect(parseBossChatResponse({ reply: 'Hello! What would you like to discuss?', actions: [] }).actions).toEqual([]);
    expect(parseBossChatResponse({ reply: 'I will save the work for later.', actions: [{ ...task, start: false }] }).actions[0]).toMatchObject({ start: false });
  });
  it('rejects unsupported mutations, extra fields, and non-boolean start values', () => {
    for (const value of [
      { reply: 'Done', actions: [{ ...task, type: 'complete' }] },
      { reply: 'Done', actions: [{ ...task, projectId: 'another-project' }] },
      { reply: 'Done', actions: [{ ...task, start: 'false' }] },
      { reply: 'Done', actions: [], execute: true },
      { reply: 'Done' },
    ]) expect(() => parseBossChatResponse(value)).toThrow();
  });
  it('bounds reply, task fields, action count, and blank content', () => {
    for (const value of [
      { reply: ' ', actions: [] }, { reply: 'x'.repeat(20_001), actions: [] },
      { reply: 'Saved', actions: [{ ...task, title: 'x'.repeat(201) }] },
      { reply: 'Saved', actions: [{ ...task, description: 'x'.repeat(20_001) }] },
      { reply: 'Saved', actions: [{ ...task, description: ' ' }] },
      { reply: 'Saved', actions: Array.from({ length: 6 }, (_, index) => ({ ...task, description: `Task ${index}` })) },
    ]) expect(() => parseBossChatResponse(value)).toThrow();
  });
  it('rejects repeated task descriptions despite whitespace, case, or trailing punctuation', () => {
    expect(() => parseBossChatResponse({ reply: 'Starting work', actions: [task, { ...task, title: 'Another title', description: '  FIX the signup button\n and verify its behavior!  ' }] })).toThrow('duplicate');
    expect(parseBossChatResponse({ reply: 'Two distinct outcomes', actions: [task, { ...task, description: 'Investigate slow page loading.' }] }).actions).toHaveLength(2);
  });
  it('validates existing task actions and rejects conflicting or empty edits', () => {
    const start = { type: 'startTask', taskId: 'task-1' };
    const move = { type: 'moveToBacklog', taskId: 'task-2' };
    const update = { type: 'updateTask', taskId: 'task-3', title: 'Updated title', description: null };
    const archive = { type: 'archiveTask', taskId: 'task-4' };
    const actions = [start, move, update, archive];
    expect(parseBossChatResponse({ reply: 'I’ll make those changes.', actions }).actions).toEqual(actions);
    for (const bad of [
      [start, { ...move, taskId: start.taskId }],
      [{ ...update, title: null }],
      [{ ...update, description: ' ' }],
      [{ ...archive, taskId: '../../elsewhere' }],
      [{ ...archive, projectId: 'another-project' }],
    ]) expect(() => parseBossChatResponse({ reply: 'I’ll make that change.', actions: bad })).toThrow();
  });
});
