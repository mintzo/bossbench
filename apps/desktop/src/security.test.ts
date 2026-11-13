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
});
