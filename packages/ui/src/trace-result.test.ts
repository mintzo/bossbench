import { describe, expect, it } from 'vitest';
import { traceResult } from './trace-result';

describe('execution trace results', () => {
  it('presents planning output in prose with recorded scope and decisions', () => {
    const raw = JSON.stringify({
      title: 'Newsletter signup', summary: 'Add an accessible signup form.',
      acceptanceCriteria: ['Validates email', 'Confirms submission'], steps: ['Build the form'],
      question: { prompt: 'Which accent should the form use?', choices: ['Blue', 'Green'] },
    });
    expect(traceResult(raw)).toMatchObject({ title: 'Newsletter signup', text: 'Add an accessible signup form.',
      facts: ['1 step', '2 criteria'], question: 'Which accent should the form use?', details: { choices: ['Blue', 'Green'] } });
  });

  it('handles fenced review responses and partial stored JSON', () => {
    const finding = { id: 'empty-state', issue: 'No empty state.', criterion: 2, status: 'new', example: 'Deleting the last item leaves a blank view.' };
    const encoded = JSON.stringify({ passed: false, summary: 'Check the empty state.', findings: [finding, 'Also check search.'] });
    expect(traceResult('```json\n' + encoded + '\n```'))
      .toMatchObject({ text: 'Check the empty state.', passed: false, findings: [finding, 'Also check search.'] });
    expect(traceResult('{"summary":"Saved the \\"Draft\\" revision.","writtenResult":"Incomplete')).toEqual({ text: 'Saved the "Draft" revision.' });
    expect(traceResult('{"sessionId":"private-id"}')?.text).toBe('See the recorded response in Activity.');
  });

  it('keeps the worker report and handoff alongside its short timeline summary', () => {
    const writtenResult = 'The input { "filter": [] } now shows all saved drafts.\n\nVerified with two drafts.';
    const presentation = { kind: 'behavior', instructions: ['Clear the filter.'], artifacts: [] };
    const raw = JSON.stringify({ summary: 'Fixed the filter.', writtenResult, presentation });
    expect(traceResult(JSON.stringify(raw))).toMatchObject({ text: 'Fixed the filter.', writtenResult, details: { presentation } });
    expect(traceResult('{"passed":true,"findings":[]}')).toMatchObject({ passed: true, findings: [] });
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
