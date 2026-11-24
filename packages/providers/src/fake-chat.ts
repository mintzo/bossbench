import type { BossChatAction, BossChatMessage, BossChatResponse } from '../../contracts/src/index.js';

const clarification = 'Which specific change or investigation should I turn into a task?';
const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim().toLowerCase();
const unquote = (value: string) => value.trim().replace(/^["“']|["”']$/g, '');
const clean = (value: string) => value.trim().replace(/^(?:hi|hello|hey|thanks|thank you|great)[,!]\s*(?:now\s+)?/i, '').replace(/^(?:please\s+|(?:can|could|would) you\s+(?:please\s+)?|let['’]s\s+)/i, '');
const trimTiming = (value: string) => value.replace(/\s*(?:[,;]\s*|\s+(?:but|and)\s+)?(?:do not|don't|don’t)\s+start(?:\s+(?:it|this|work))?(?:\s+yet)?[.!]?$/i, '').trim();
type Intent = { description: string; start: boolean; verb?: string };
type ChatTask = {
  id?: string; title?: string; description?: string; stage?: string; execution?: string;
  availableActions?: string[]; canEditDescription?: boolean;
};
type ExistingIntent =
  | { type: 'startTask' | 'moveToBacklog' | 'archiveTask'; target: string }
  | { type: 'updateTask'; target: string; title: string | null; description: string | null };

function existingIntent(message: string): ExistingIntent | undefined {
  const text = message.replace(/[.!?]+$/, '');
  const start = /^(?:(?:start|begin|resume)(?: working on)?|work on)\s+(.+)$/i.exec(text) ??
    /^move\s+(.+?)\s+(?:to|into)\s+(?:the\s+)?in[- ]progress$/i.exec(text);
  if (start && !/^(?:a (?:new )?(?:task|ticket)|new (?:task|ticket)|(?:task|ticket) (?:to|for)\b|(?:task|ticket):)/i.test(start[1]!)) {
    return { type: 'startTask', target: start[1]! };
  }
  const move = /^(?:move|return|put|send)\s+(.+?)\s+(?:back\s+)?(?:to|into)\s+(?:the\s+)?backlog$/i.exec(text) ??
    /^pause\s+(.+)$/i.exec(text);
  if (move) return { type: 'moveToBacklog', target: move[1]! };
  const rename = /^rename\s+(.+?)\s+to\s+(.+)$/is.exec(message);
  if (rename) return { type: 'updateTask', target: rename[1]!, title: unquote(rename[2]!), description: null };
  const update = /^(?:update|change|set|edit)\s+(?:the\s+)?(title|description|brief)\s+(?:of|for)\s+(.+?)\s+to\s+(.+)$/is.exec(message);
  if (update) {
    const title = update[1]!.toLowerCase() === 'title';
    return { type: 'updateTask', target: update[2]!, title: title ? unquote(update[3]!) : null, description: title ? null : unquote(update[3]!) };
  }
  const archive = /^(?:archive|remove|delete)\s+(.+?)(?:\s+from\s+(?:the\s+)?board)?$/i.exec(text);
  if (archive) return { type: 'archiveTask', target: archive[1]! };
}

const clarificationFor = {
  startTask: 'Which task should I start?',
  moveToBacklog: 'Which task should I move to backlog?',
  updateTask: 'Which task should I update?',
  archiveTask: 'Which task should I archive?',
};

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
  const tasks = Array.isArray(context.tasks) ? context.tasks.filter(item => item && typeof item === 'object') as ChatTask[] : [];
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

  const request = clean(message);
  let existing = existingIntent(request);
  if (!existing && prior.at(-1)?.role === 'assistant' && Object.values(clarificationFor).includes(prior.at(-1)!.content)) {
    const previous = prior.slice(0, -1).findLast(item => item.role === 'user');
    const pending = previous && existingIntent(clean(previous.content));
    if (pending && !/^(?:no|cancel|never mind|nevermind|do not|don't|don’t)\b/i.test(request)) existing = { ...pending, target: request };
  }
  if (existing) {
    const target = existing.target;
    const normalized = normalize(unquote(target.replace(/[.!?]+$/, '')));
    const title = normalized.replace(/^(?:the |task )/, '').replace(/ (?:task|ticket)$/, '');
    const linked = prior.findLast(item => item.role === 'assistant' && item.taskIds?.length)?.taskIds ?? [];
    const matches = /^(?:it|this task|that task|the existing task|the task)$/.test(normalized)
      ? tasks.filter(task => task.id && linked.includes(task.id))
      : tasks.filter(task => task.id && [task.id, normalize(task.title ?? '')].some(value => value === normalized || value === title));
    const task = matches.length === 1 ? matches[0] : undefined;
    if (task?.id) {
      if (!task.availableActions?.includes(existing.type)) return reply(`“${task.title}” is currently in ${task.stage}. I can’t make that change right now.`);
      if (existing.type === 'updateTask') {
        if (existing.description && !task.canEditDescription) return reply('I can update a task brief before work starts. Use the task controls to revise work already underway.');
        const action: BossChatAction = { type: 'updateTask', taskId: task.id, title: existing.title, description: existing.description };
        return { reply: `I’ll update “${task.title}”.`, actions: [action] };
      }
      const action: BossChatAction = { type: existing.type, taskId: task.id };
      const text = existing.type === 'startTask' ? `I’ll queue “${task.title}” to start.` :
        existing.type === 'moveToBacklog' ? `I’ll move “${task.title}” back to backlog.` : `I’ll move “${task.title}” to Archived, where it can be restored.`;
      return { reply: text, actions: [action] };
    }
    // In the demo, “put [new work] in the backlog” and “remove [a feature]” can also describe new work.
    if (matches.length > 1 || !/^(?:put|remove)\b/i.test(request) || /\b(?:task|ticket|board)\b/i.test(request)) {
      return reply(clarificationFor[existing.type]);
    }
  }

  if (/^(?:(?:complete|approve)\s+(?:this|that|the|existing)\b|publish\b|deploy\b|(?:change|update|modify)\s+(?:(?:the|project|provider)\s+)*settings\b)/i.test(request)) return reply('Use the existing task or project controls for that change.');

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
    if (duplicate) {
      if (intent.start && duplicate.id && duplicate.availableActions?.includes('startTask')) {
        return { reply: `I’ll queue “${duplicate.title ?? title}” to start.`, actions: [{ type: 'startTask', taskId: duplicate.id }] };
      }
      return reply(`“${duplicate.title ?? title}” is already on the board${duplicate.stage ? ` in ${duplicate.stage}` : ''}.`);
    }
    return { reply: intent.start ? `I’ll start a task for: ${title}.` : `I’ll save this to the backlog for later: ${title}.`, actions: [{ type: 'createTask', title, description, start: intent.start }] };
  }
  if (/^(?:start|complete|approve|publish|deploy|change (?:the )?settings)\b/i.test(clean(message))) return reply('Use the existing task or project controls for that change. I can discuss it here without creating a replacement task.');
  return reply('We can explore that idea together. For this sample project, we can discuss the page, signup behavior, or how to verify a change before deciding to start work.');
}
