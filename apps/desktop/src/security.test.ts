import { describe, expect, it } from 'vitest';
import { isLoopbackUrl, isSameOriginNavigation, isSafeArtifactPath, validateCommand } from './security';

describe('desktop security boundaries', () => {
  it('restricts preview addresses to local HTTP origins without credentials', () => {
    expect(isLoopbackUrl('http://127.0.0.1:4310')).toBe(true);
    expect(isLoopbackUrl('http://localhost:4310/result')).toBe(true);
    expect(isLoopbackUrl('https://localhost.evil.example')).toBe(false);
    expect(isLoopbackUrl('file:///etc/passwd')).toBe(false);
    expect(isLoopbackUrl('http://user:password@localhost')).toBe(false);
    expect(isSameOriginNavigation('http://127.0.0.1:4311', 'http://127.0.0.1:4310')).toBe(false);
  });
  it('requires a selected result to accept or complete', () => {
    expect(() => validateCommand({ type: 'complete', commandId: 'c', projectId: 'p', taskId: 't' })).toThrow();
    expect(() => validateCommand({ type: 'complete', commandId: 'c', projectId: 'p', taskId: 't', resultId: 'r' })).not.toThrow();
  });
  it('accepts project conversation commands without a task and rejects malformed messages or reply IDs', () => {
    const send = { type: 'sendBossMessage', commandId: 'c', projectId: 'p', message: 'What should we focus on?' };
    expect(() => validateCommand(send)).not.toThrow();
    for (const message of ['', ' \n\t ', null, {}, 'x'.repeat(20_001)]) expect(() => validateCommand({ ...send, message })).toThrow();
    expect(() => validateCommand({ ...send, message: 'x'.repeat(20_000) })).not.toThrow();
    expect(() => validateCommand({ ...send, projectId: undefined })).toThrow();
    for (const type of ['retryBossMessage', 'cancelBossMessage']) {
      const command = { type, commandId: 'c', projectId: 'p', turnId: 'turn' };
      expect(() => validateCommand(command)).not.toThrow();
      for (const turnId of ['', ' ', undefined, 1, 'x'.repeat(201)]) expect(() => validateCommand({ ...command, turnId })).toThrow();
    }
  });
  it('rejects unknown privileged commands and malformed configuration', () => {
    expect(() => validateCommand({ type: 'shell', commandId: 'c', projectId: 'p', taskId: 't' })).toThrow();
    expect(() => validateCommand({ type: 'updateDefaults', commandId: 'c', projectId: 'p', configuration: { provider: 'unknown' } })).toThrow();
  });
  it('validates scheduling limits at the privileged boundary', () => {
    const command = { type: 'updateScheduling', commandId: 'c', projectId: 'p', projectLimit: 2, globalLimit: 4, providerLimits: { codex: 2 } };
    expect(() => validateCommand(command)).not.toThrow();
    for (const limit of [0, -1, 1.5, 33, NaN, '2']) expect(() => validateCommand({ ...command, globalLimit: limit })).toThrow();
    expect(() => validateCommand({ ...command, providerLimits: { unknown: 1 } })).toThrow();
    expect(() => validateCommand({ ...command, providerLimits: { codex: 0 } })).toThrow();
  });
  it('rejects malformed dependency/resource lists and self-dependencies', () => {
    const command = { type: 'updateTaskScheduling', commandId: 'c', projectId: 'p', taskId: 't', dependsOn: ['other'], resources: ['database'] };
    expect(() => validateCommand(command)).not.toThrow();
    for (const dependsOn of [['t'], ['same', 'same'], [''], [' whitespace '], Array.from({ length: 101 }, (_, i) => String(i)), 'other']) expect(() => validateCommand({ ...command, dependsOn })).toThrow();
    expect(() => validateCommand({ ...command, resources: ['x'.repeat(201)] })).toThrow();
    expect(() => validateCommand({ type: 'createTask', commandId: 'c', projectId: 'p', description: 'A task', start: true, dependsOn: [''], resources: [] })).toThrow();
  });
});

 describe('portable evidence boundaries', () => {
  it('rejects artifact paths outside a retained result', () => {
    expect(isSafeArtifactPath('reports/result.md')).toBe(true);
    for (const path of ['../secret', '/etc/passwd', 'reports/../secret', 'C:/secret', 'reports\\secret', 'reports//file', 'reports/./file', '']) expect(isSafeArtifactPath(path)).toBe(false);
  });
  it('validates recipe capture and artifact additions before privileged execution', () => {
    const command = { type: 'updateRecipe', commandId: 'c', projectId: 'p', recipe: { check: [], capture: [{ command: 'node', args: ['capture.mjs'] }], artifacts: ['evidence.json'], inspection: 'Open the report.' } };
    expect(() => validateCommand(command)).not.toThrow();
    expect(() => validateCommand({ ...command, recipe: { ...command.recipe, artifacts: ['../private'] } })).toThrow();
    expect(() => validateCommand({ ...command, recipe: { ...command.recipe, capture: [{ command: 'node', args: 'capture.mjs' }] } })).toThrow();
    expect(() => validateCommand({ type: 'updateTaskConfiguration', commandId: 'c', projectId: 'p', taskId: 't' })).not.toThrow();
  });
});
