import { structuredOutput } from '../../domain/src/index';
import { readableEvent } from './task-timeline';

interface TraceResult {
  title?: string;
  text?: string;
  facts?: string[];
  question?: string;
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const recordedResponse = 'See the recorded response in Activity.';
const structuredStart = /^\{|^\[\s*(?:["{\[\]]|[-\d]|true\b|false\b|null\b)/;
const unfence = (text: string) => text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');

function prose(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return;
  return readableEvent(unfence(value.trim()), '').title || undefined;
}

export function traceResult(summary?: string): TraceResult | undefined {
  const text = summary?.trim();
  if (!text) return;
  const quotedPayload = /^"\s*[\[{]/.test(text);
  if (!quotedPayload && !structuredStart.test(unfence(text))) {
    return { text: readableEvent(text, recordedResponse).title };
  }

  let output: unknown;
  try {
    output = structuredOutput({ text });
    if (quotedPayload && typeof output === 'string') output = structuredOutput({ text: output });
  } catch {
    // Runtime records keep the first 12,000 characters. A complete leading summary survives a cut-off payload.
    const quoted = text.match(/"(?:summary|writtenResult|reply)"\s*:\s*("(?:[^"\\]|\\.)*")/);
    if (quoted) {
      try { return { text: prose(JSON.parse(quoted[1]!)) || recordedResponse }; } catch { /* Incomplete escape. */ }
    }
    return { text: recordedResponse };
  }

  if (Array.isArray(output)) {
    const entries = output.map(item => prose(item) ?? prose(fields(item).summary) ?? prose(fields(item).title)).filter(Boolean);
    return { text: entries.slice(0, 3).join(' · ') || recordedResponse };
  }
  const data = fields(output);
  const title = prose(data.title);
  const description = prose(data.summary) ?? prose(data.writtenResult) ?? prose(data.reply) ?? prose(data.message) ?? prose(fields(data.error).message) ?? prose(data.error);
  const question = prose(data.question) ?? prose(fields(data.question).prompt);
  const facts: string[] = [];
  if (typeof data.passed === 'boolean') facts.push(data.passed ? 'Review passed' : 'Review failed');
  const counts: [unknown, string, string][] = [
    [data.steps, 'step', 'steps'], [data.acceptanceCriteria, 'criterion', 'criteria'],
    [data.tickets, 'ticket', 'tickets'], [data.findings, 'finding', 'findings'],
    [data.checks, 'check', 'checks'], [data.artifacts ?? fields(data.presentation).artifacts, 'artifact', 'artifacts'],
  ];
  for (const [items, one, many] of counts) {
    if (Array.isArray(items) && items.length) facts.push(`${items.length} ${items.length === 1 ? one : many}`);
  }
  return {
    title: title === description ? undefined : title,
    text: description ?? (!title && !facts.length && !question ? recordedResponse : undefined),
    facts, question,
  };
}
