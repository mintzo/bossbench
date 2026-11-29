import { describe, expect, it } from 'vitest';
import { isLoopbackUrl, isSameOriginNavigation, isSafeArtifactPath, validateCommand } from './security';
import type { AppCommand } from '../../../packages/contracts/src/index';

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
  it('validates project moves without accepting missing targets or self-drops', () => {
    const command = { type: 'reorderProject', commandId: 'c', projectId: 'p', beforeProjectId: 'other' };
    expect(() => validateCommand(command)).not.toThrow();
    expect(() => validateCommand({ ...command, beforeProjectId: null })).not.toThrow();
    for (const beforeProjectId of [undefined, '', 1, {}, 'p', 'x'.repeat(201)]) {
      expect(() => validateCommand({ ...command, beforeProjectId })).toThrow();
    }
    expect(() => validateCommand({ ...command, projectId: undefined })).toThrow();
  });
  it('requires a nonblank project name for a rename', () => {
    const command = { type: 'renameProject', commandId: 'c', projectId: 'p', name: '  Field notes  ' };
    expect(() => validateCommand(command)).not.toThrow();
    for (const name of [undefined, '', ' \t ', 3, 'Two\nlines', 'x'.repeat(201)]) {
      expect(() => validateCommand({ ...command, name })).toThrow();
    }
    expect(() => validateCommand({ ...command, projectId: undefined })).toThrow();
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
  it('validates project agent overrides at the command boundary', () => {
    const command = { type: 'updateDefaults', commandId: 'c', projectId: 'p', configuration: { provider: 'codex' } };
    expect(() => validateCommand({ ...command, agentOverrides: { boss: { provider: 'codex' }, planning: { provider: 'claude', model: 'planner', effort: 'high' } } })).not.toThrow();
    expect(() => validateCommand({ ...command, agentOverrides: {} })).not.toThrow();
    for (const agentOverrides of [null, [], { worker: { provider: 'codex' } }, { coding: null }, { planning: { provider: 'unknown' } }, { boss: { provider: 'codex', model: '' } }]) {
      expect(() => validateCommand({ ...command, agentOverrides })).toThrow(/agent overrides/);
    }
  });
  it('accepts each recovery action and rejects malformed or expanded requests', () => {
    const command = { type: 'resolveRecovery', commandId: 'c', projectId: 'p', taskId: 't', interventionId: 'issue', action: 'repair', instructions: 'Investigate the failing test.' };
    for (const action of ['repair', 'extend-timeout', 'resume', 'rebuild-workspace']) {
      expect(() => validateCommand({ ...command, action })).not.toThrow();
      expect(() => validateCommand({ ...command, action, instructions: undefined })).not.toThrow();
    }
    for (const action of [undefined, '', 'shell', 'grant-permissions', {}, 1]) expect(() => validateCommand({ ...command, action })).toThrow();
    for (const interventionId of [undefined, '', ' ', 1, 'x'.repeat(201)]) expect(() => validateCommand({ ...command, interventionId })).toThrow();
    for (const instructions of [null, {}, 1, 'x'.repeat(20001)]) expect(() => validateCommand({ ...command, instructions })).toThrow();
    expect(() => validateCommand({ ...command, instructions: 'x'.repeat(20000) })).not.toThrow();
    expect(() => validateCommand({ ...command, projectId: undefined })).toThrow();
    expect(() => validateCommand({ ...command, taskId: undefined })).toThrow();
    expect(() => validateCommand({ ...command, cwd: '/elsewhere' })).toThrow();
  });
  it('supports every application command at the desktop boundary', () => {
    const common = { commandId: 'c', projectId: 'p', taskId: 't' };
    // A new contract command must add a fixture here and pass desktop validation.
    const commands = {
      connectProject: { type:'connectProject',commandId:'c',path:'/project',provider:'fake' },
      refreshProviders: { type:'refreshProviders',commandId:'c' },
      reorderProject: { type:'reorderProject',commandId:'c',projectId:'p',beforeProjectId:null },
      renameProject: { type:'renameProject',commandId:'c',projectId:'p',name:'Field notes' },
      createSample: { type:'createSample',commandId:'c',provider:'fake' },
      createTask: { type:'createTask',commandId:'c',projectId:'p',description:'Do the work',start:true },
      sendBossMessage: { type:'sendBossMessage',commandId:'c',projectId:'p',message:'Hello' },
      openBossConversation: { type:'openBossConversation',commandId:'c',projectId:'p',conversationId:'thread',kind:'project' },
      reviewBossActions: { type:'reviewBossActions',commandId:'c',projectId:'p',turnId:'turn',approve:true },
      undoBossAction: { type:'undoBossAction',commandId:'c',projectId:'p',eventId:'event' },
      retryBossMessage: { type:'retryBossMessage',commandId:'c',projectId:'p',turnId:'turn' },
      cancelBossMessage: { type:'cancelBossMessage',commandId:'c',projectId:'p',turnId:'turn' },
      startTask: { ...common,type:'startTask' },
      retryTask: { ...common,type:'retryTask' },
      cancelTask: { ...common,type:'cancelTask' },
      moveToBacklog: { ...common,type:'moveToBacklog' },
      resolveRecovery: { ...common,type:'resolveRecovery',interventionId:'issue',action:'repair' },
      answer: { ...common,type:'answer',interventionId:'issue',answer:'Yes' },
      complete: { ...common,type:'complete',resultId:'result' },
      approve: { ...common,type:'approve',resultId:'result' },
      requestChanges: { ...common,type:'requestChanges',feedback:'Adjust the result' },
      updateDefaults: { type:'updateDefaults',commandId:'c',projectId:'p',configuration:{provider:'fake'} },
      updateTaskConfiguration: { ...common,type:'updateTaskConfiguration' },
      updateRecipe: { type:'updateRecipe',commandId:'c',projectId:'p',recipe:{check:[]} },
      prepareCombinedResult: { ...common,type:'prepareCombinedResult' },
      archiveTask: { ...common,type:'archiveTask' },
      restoreTask: { ...common,type:'restoreTask' },
      updateTaskScheduling: { ...common,type:'updateTaskScheduling',dependsOn:[],resources:[] },
      updateScheduling: { type:'updateScheduling',commandId:'c',projectId:'p',projectLimit:2,globalLimit:4,providerLimits:{fake:2} },
    } satisfies { [K in AppCommand['type']]: AppCommand & { type: K } };
    for (const command of Object.values(commands)) expect(() => validateCommand(command),command.type).not.toThrow();
  });
  it('validates project command timeouts for settings and new connections', () => {
    for (const command of [
      {type:'updateRecipe',commandId:'c',projectId:'p'},
      {type:'connectProject',commandId:'c',path:'/project',provider:'fake'},
    ]) {
      for (const commandTimeoutMs of [undefined,60_000,600_000,7_200_000]) expect(()=>validateCommand({...command,recipe:{check:[],commandTimeoutMs}})).not.toThrow();
      for (const commandTimeoutMs of [null,0,-1,59_999,60000.5,7_200_001,'600000',NaN,Infinity]) expect(()=>validateCommand({...command,recipe:{check:[],commandTimeoutMs}})).toThrow();
    }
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
    const browserCheck=[{command:'node',args:['browser-smoke.cjs']}];
    expect(()=>validateCommand({...command,recipe:{...command.recipe,browserCheck}})).toThrow();
    expect(()=>validateCommand({...command,recipe:{...command.recipe,browserCheck,preview:{command:'node',args:['preview.mjs']}}})).not.toThrow();
    expect(()=>validateCommand({...command,recipe:{...command.recipe,browserCheck:[{command:'node',args:'browser-smoke.cjs'}],preview:{command:'node',args:['preview.mjs']}}})).toThrow();
    expect(() => validateCommand({ type: 'updateTaskConfiguration', commandId: 'c', projectId: 'p', taskId: 't' })).not.toThrow();
  });
});
