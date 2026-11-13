import { describe, expect, it } from 'vitest';
import { isLoopbackUrl, isSameOriginNavigation, validateCommand } from './security';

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
