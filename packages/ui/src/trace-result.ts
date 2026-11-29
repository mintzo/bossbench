import { structuredOutput } from '../../domain/src/index';
import { readableEvent } from './task-timeline';

export interface TraceResult {
  title?: string;
  text?: string;
  facts?: string[];
  question?: string;
  passed?: boolean;
  findings?: unknown[];
  writtenResult?: string;
  details?: Record<string, unknown>;
}

export function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const recordedResponse = 'See the recorded response in Activity.';
const structuredStart = /^\{|^\[\s*(?:["{\[\]]|[-\d]|true\b|false\b|null\b)/;
const unfence = (text: string) => text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');

function prose(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return;
  const text = value.trim();
  return structuredStart.test(unfence(text)) ? readableEvent(unfence(text), '').title || undefined : text;
}

export function traceResult(recordedSummary?: string): TraceResult | undefined {
  const text = recordedSummary?.trim();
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
    return { text: entries.slice(0, 3).join(' · ') || recordedResponse, details: { items: output } };
  }
  const data = fields(output);
  const { title: rawTitle, summary, writtenResult, passed, findings, question: rawQuestion, ...details } = data;
  const title = prose(rawTitle);
  const report = prose(writtenResult);
  const description = prose(summary) ?? report ?? prose(data.reply) ?? prose(data.message) ?? prose(fields(data.error).message) ?? prose(data.error);
  const question = prose(rawQuestion) ?? prose(fields(rawQuestion).prompt);
  if (rawQuestion && typeof rawQuestion === 'object') {
    const { choices, choiceDetails } = fields(rawQuestion);
    details.choices = choices;
    details.choiceDetails = choiceDetails;
  }
  const facts: string[] = [];
  const counts: [unknown, string, string][] = [
    [data.steps, 'step', 'steps'], [data.acceptanceCriteria, 'criterion', 'criteria'],
    [data.tickets, 'ticket', 'tickets'],
    [data.checks, 'check', 'checks'], [data.artifacts ?? fields(data.presentation).artifacts, 'artifact', 'artifacts'],
  ];
  for (const [items, one, many] of counts) {
    if (Array.isArray(items) && items.length) facts.push(`${items.length} ${items.length === 1 ? one : many}`);
  }
  return {
    title: title === description ? undefined : title,
    text: description ?? (!title && !facts.length && !question && typeof passed !== 'boolean' && !Array.isArray(findings) ? recordedResponse : undefined),
    facts, question, passed: typeof passed === 'boolean' ? passed : undefined,
    findings: Array.isArray(findings) ? findings : undefined,
    writtenResult: report !== description ? report : undefined,
    details,
  };
}
