import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const result = (id, value) => send({ id, result: value });
const mode = process.argv[2] ?? 'success';
let approval;
let resumed = false;
const finish = text => {
  send({ method: 'item/completed', params: { threadId: 'thread', item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text } } });
  send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
};
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method === 'initialize') result(message.id, { userAgent: 'mock' });
  if (message.method === 'account/read') result(message.id, { account: { type: 'apiKey' } });
  if (message.method === 'account/rateLimits/read') {
    if (mode === 'quota-failed') send({id:message.id,error:{code:-1,message:'Account service unavailable'}});
    else result(message.id,{rateLimits:{primary:{usedPercent:25,resetsAt:2000000000,windowDurationMins:300}},rateLimitsByLimitId:{codex:{limitName:'Codex',primary:{usedPercent:25,resetsAt:2000000000,windowDurationMins:300}}}});
  }
  if (message.method === 'model/list') result(message.id, { data: [{ id: 'test-model', model: 'test-model', displayName: 'Test model', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }], nextCursor: null });
  if (message.method === 'thread/resume') {
    if (mode === 'missing-session' || mode === 'resume-denied') {send({id:message.id,error:{code:-1,message:mode==='missing-session'?'thread not found':'permission denied'}});continue;}
    if(message.params.approvalPolicy !== 'on-request' || message.params.approvalsReviewer !== 'user' || message.params.sandbox !== 'workspace-write') throw new Error('Unsafe resume');
    resumed=true; result(message.id,{thread:{id:message.params.threadId},model:'test-model'});
  }
  if (message.method === 'thread/start') {
    if (mode==='sessions' && message.params.ephemeral !== false) throw new Error('Worker session was not retained');
    if (message.params.approvalPolicy !== 'on-request' || message.params.approvalsReviewer !== 'user') throw new Error('Unsafe approval settings');
    if(mode==='reassessment' && (!message.params.developerInstructions.includes('Reassess the existing repair') || message.params.developerInstructions.includes('concise executable plan') || message.params.sandbox!=='read-only'))throw new Error('Incorrect reassessment instructions or permissions');
    result(message.id, { thread: { id: 'thread' }, model: 'test-model' });
  }
  if (message.method === 'turn/start') {
    if (message.params.sandboxPolicy.networkAccess !== false) throw new Error('Unexpected network permission');
    result(message.id, { turn: { id: 'turn', status: 'inProgress' } });
    send({ method: 'turn/started', params: { threadId: 'thread', turn: { id: 'turn' } } });
    if (mode === 'hang') {
      send({ method: 'item/started', params: { threadId: 'thread', item: { id: 'waiting', type: `waiting:${process.pid}` } } });
      continue;
    }
    if (mode === 'approval') {
      approval = 700;
      send({ id: approval, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread', turnId: 'turn', command: 'write outside workspace' } });
      continue;
    }
    for (let n = 0; n < 2; n++) send({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread', tokenUsage: { total: { inputTokens: resumed ? 24 : 12, outputTokens: resumed ? 8 : 4, totalTokens: resumed ? 32 : 16 } } } });
    if (mode === 'activity') {
      const item = { id: 'command', type: 'commandExecution', command: 'npm test', status: 'inProgress' };
      send({ method: 'item/started', params: { threadId: 'thread', item } });
      send({ method: 'item/commandExecution/outputDelta', params: { threadId: 'thread', itemId: 'command', delta: 'Private tool output' } });
      send({ method: 'item/completed', params: { threadId: 'thread', item: { ...item, status: 'completed', exitCode: 1, aggregatedOutput: 'Private tool output' } } });
    }
    finish(mode === 'sessions' ? JSON.stringify({resumed,sandbox:message.params.sandboxPolicy.type}) : mode === 'invalid' ? 'not valid json' : mode === 'resources' ? JSON.stringify({ roots: message.params.sandboxPolicy.writableRoots, runId: process.env.BOSSBENCH_RUN_ID, temp: process.env.TMPDIR }) : JSON.stringify({ summary: 'ok', sandbox: message.params.sandboxPolicy.type }));
  }
  if (message.id === approval && message.result) finish(JSON.stringify({ decision: message.result.decision }));
  if (message.method === 'turn/interrupt') {
    result(message.id, {});
    send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'interrupted' } } });
  }
}
