import type { BossChatMessage, BossChatResponse } from '../../contracts/src/index.js';

const clarification = 'Which specific change or investigation should I turn into a task?';
const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim().toLowerCase();
const clean = (value: string) => value.trim().replace(/^(?:hi|hello|hey|thanks|thank you|great)[,!]\s*(?:now\s+)?/i, '').replace(/^(?:please\s+|(?:can|could|would) you\s+(?:please\s+)?|let['’]s\s+)/i, '');
const trimTiming = (value: string) => value.replace(/\s*(?:[,;]\s*|\s+(?:but|and)\s+)?(?:do not|don't|don’t)\s+start(?:\s+(?:it|this|work))?(?:\s+yet)?[.!]?$/i, '').trim();
type Intent = { description: string; start: boolean; verb?: string };

/** Deliberately limited sample behavior. Production intent is interpreted by the selected model. */
function sampleIntent(message: string): Intent | undefined {
  const text = clean(message);
  if (/^(?:do not|don't|don’t|never|stop)\b/i.test(text)) return undefined;
  const later = /\bbacklog\b|\b(?:for later|do (?:it|this) later|not now)\b|(?:do not|don't|don’t) start/i.test(text);
  const prefix = /^(?:backlog\s*:\s*|(?:add|save|put|record)\s+(?:(?:this|that|it|a task|a ticket|an item)\s+)?(?:to|in|on)\s+(?:the\s+)?backlog\s*:?\s*|(?:create|add|save)\s+(?:a\s+)?backlog\s+(?:task|ticket|item)(?:\s+(?:to|for))?\s*:?\s*)(.*)$/i.exec(text);
  if (prefix) return { description: trimTiming(prefix[1]!), start: false };
  const suffix = /^(?:save|record|put|add)\s+(.+?)\s+(?:to (?:the )?backlog|in (?:the )?backlog|for later)[.!]?$/i.exec(text);
  if (suffix) return { description: trimTiming(suffix[1]!), start: false };
  const create = /^(?:create(?: and start)?|start|add|make)\s+(?:a\s+)?(?:task|ticket|backlog item)(?:\s+(?:to|for))?\s*:?\s*(.*)$/i.exec(text);
  if (create) return { description: trimTiming(create[1]!), start: !later };
  const work = /^(fix|investigate|add|implement|build|update|change|remove|repair|debug|write|create|look into)\b\s*(.*)$/i.exec(text);
  if (!work) return undefined;
  const object = trimTiming(work[2]!).replace(/[.!?]+$/, '').trim();
  return { description: /^(?:it|this|that|something|the issue)?$/i.test(object) ? '' : trimTiming(text), start: !later, verb: work[1] };
}

export function fakeProjectChat(context: Record<string, unknown>): BossChatResponse {
  if (typeof context.message !== 'string' || !context.message.trim()) throw new Error('Project chat requires the current user message.');
  const message = context.message.trim();
  const conversation = Array.isArray(context.conversation) ? context.conversation.filter((item): item is BossChatMessage => Boolean(item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string')) : [];
  const prior = [...conversation]; if (prior.at(-1)?.role === 'user' && prior.at(-1)?.content === message) prior.pop();
  const tasks = Array.isArray(context.tasks) ? context.tasks.filter(item => item && typeof item === 'object') as { title?: string; description?: string; stage?: string; execution?: string }[] : [];
  const reply = (text: string): BossChatResponse => ({ reply: text, actions: [] });

  if (/^(?:hi|hello|hey|good (?:morning|afternoon|evening))[!.\s]*$/i.test(message)) return reply('Hello! We can discuss the project, review its progress, or work through an idea together.');
  if (/^(?:thanks|thank you|thankyou|great|sounds good|okay|ok|got it|that helps)(?:,?\s+(?:that helps|this helps|for your help|a lot))?[!.\s]*$/i.test(message)) return reply('You’re welcome.');
  if (/^(?:what|how|show|give|tell|is|are)\b.*\b(?:status|progress|running|working on|tasks)\b|^(?:project\s+)?(?:status|progress)\b/i.test(message)) {
    if (!tasks.length) return reply('There are no tasks in the supplied project summary yet. We can discuss an idea before deciding to turn it into work.');
    return reply(`${tasks.length} task${tasks.length === 1 ? '' : 's'} in the project: ${tasks.slice(0, 5).map(task => `${task.title ?? 'Untitled task'} — ${task.stage ?? 'status unavailable'}${task.execution ? ` (${task.execution})` : ''}`).join('; ')}${tasks.length > 5 ? '; additional tasks are on the board.' : '.'}`);
  }
  if (/what.*(?:mention|say|prefer|discuss)|remember|tell me more about that/i.test(message)) {
    const users = prior.filter(item => item.role === 'user');
    const previous = /colou?r|accent/i.test(message) ? users.findLast(item => /blue|green|purple|orange|red|teal|colou?r|accent/i.test(item.content)) : users.at(-1);
    return reply(previous ? `You mentioned: “${previous.content.slice(0, 1000)}” We can keep discussing that before deciding on work.` : 'I do not have an earlier preference in this conversation yet.');
  }
  // Questions about work do not authorize it. Requests such as "can you fix" are handled below.
  if (/^(?:how|why|what|when|where|who|should|is|are|does|do we|can we discuss|could we discuss)\b|^(?:can|could|would) you (?:explain|describe|discuss|tell|help me understand)\b/i.test(message)) return reply('We can work through the approach first. For this sample, I would inspect the current behavior, agree on the expected result, and choose a focused check before making a change.');

  if (/^(?:(?:start|complete|approve)\s+(?:this|that|the|existing)\b|publish\b|deploy\b|(?:change|update|modify)\s+(?:(?:the|project|provider)\s+)*settings\b)/i.test(clean(message))) return reply('Use the existing task or project controls for that change. I can discuss it here without creating a replacement task.');

  let intent = sampleIntent(message);
  if (!intent && prior.at(-1)?.role === 'assistant' && prior.at(-1)?.content === clarification) {
    const original = prior.slice(0, -1).findLast(item => item.role === 'user');
    const pending = original ? sampleIntent(original.content) : undefined;
    if (pending && !/^(?:no|cancel|never mind|nevermind|do not|don't|don’t)\b/i.test(message)) intent = { description: pending.verb ? `${pending.verb[0]!.toUpperCase()}${pending.verb.slice(1)} the reported issue: ${message}` : message, start: pending.start };
  }
  if (intent) {
    if (!intent.description.trim()) return reply(clarification);
    const description = intent.description.trim();
    const title = description.replace(/[.!?]+$/, '').slice(0, 200);
    const duplicate = tasks.find(task => normalize(task.description ?? task.title ?? '') === normalize(description));
    if (duplicate) return reply(`“${duplicate.title ?? title}” is already on the board${duplicate.stage ? ` in ${duplicate.stage}` : ''}. I have not proposed a duplicate.`);
    return { reply: intent.start ? `I’ll start a task for: ${title}.` : `I’ll save this to the backlog for later: ${title}.`, actions: [{ type: 'createTask', title, description, start: intent.start }] };
  }
  if (/^(?:start|complete|approve|publish|deploy|change (?:the )?settings)\b/i.test(clean(message))) return reply('Use the existing task or project controls for that change. I can discuss it here without creating a replacement task.');
  return reply('We can explore that idea together. For this sample project, we can discuss the page, signup behavior, or how to verify a change before deciding to start work.');
}
