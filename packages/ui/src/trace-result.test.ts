import { describe, expect, it } from 'vitest';
import { traceResult } from './trace-result';

describe('execution trace results', () => {
  it('presents planning output in prose with recorded scope and decisions', () => {
    const raw = JSON.stringify({
      title: 'Newsletter signup', summary: 'Add an accessible signup form.',
      acceptanceCriteria: ['Validates email', 'Confirms submission'], steps: ['Build the form'],
      question: { prompt: 'Which accent should the form use?', choices: ['Blue', 'Green'] },
    });
    expect(traceResult(raw)).toEqual({ title: 'Newsletter signup', text: 'Add an accessible signup form.',
      facts: ['1 step', '2 criteria'], question: 'Which accent should the form use?' });
  });

  it('handles fenced review responses and partial stored JSON', () => {
    expect(traceResult('```json\n{"summary":"Check the empty state.","passed":false,"findings":[{}]}\n```'))
      .toMatchObject({ text: 'Check the empty state.', facts: ['Review failed', '1 finding'] });
    expect(traceResult('{"summary":"Saved the \\"Draft\\" revision.","writtenResult":"Incomplete')).toEqual({ text: 'Saved the "Draft" revision.' });
    expect(traceResult('{"sessionId":"private-id"}')?.text).toBe('See the recorded response in Activity.');
  });

  it('reads an encoded provider response and skips nested machine output when prose is available', () => {
    const raw = JSON.stringify({ summary: '{"diagnostics":["ok"]}', writtenResult: 'The checks passed.' });
    expect(traceResult(JSON.stringify(raw))?.text).toBe('The checks passed.');
  });

  it('keeps ordinary summaries and extracts prose from structured errors', () => {
    expect(traceResult('Updated the navigation.')).toEqual({ text: 'Updated the navigation.' });
    expect(traceResult('[Review] Verified the task.')).toEqual({ text: '[Review] Verified the task.' });
    expect(traceResult('Error: {"error":{"message":"The worktree is unavailable."}}')?.text).toBe('The worktree is unavailable.');
    expect(traceResult('   ')).toBeUndefined();
  });
});
