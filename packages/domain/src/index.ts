import { z } from 'zod';
import type { BossPlan, Task } from '../../contracts/src/index.js';
export { canMoveToBacklog } from './task-state.js';
const ticketSchema = z.object({ key: z.string().min(1).max(100), title: z.string().min(1).max(200), description: z.string().min(1), acceptanceCriteria: z.array(z.string().min(1)).min(1), steps: z.array(z.string().min(1)).min(1), dependsOn: z.array(z.string().min(1)).max(12), resources: z.array(z.string().trim().min(1).max(200)).max(100).optional() });
export const taskQuestionSchema = z.object({
  prompt: z.string().min(1),
  choices: z.array(z.string()),
  choiceDetails: z.array(z.object({ answer: z.string(), description: z.string().trim().min(1), mode: z.enum(['direct', 'details', 'confirm']) })).optional(),
});
const planSchema = z.object({ title: z.string().min(1).max(200), summary: z.string().min(1), acceptanceCriteria: z.array(z.string().min(1)).min(1), steps: z.array(z.string().min(1)).min(1), question: taskQuestionSchema.nullable().optional(), tickets: z.array(ticketSchema).min(1).max(12).nullable().optional(), delegationReason: z.string().trim().nullable().optional() });
export function parsePlan(value: unknown): BossPlan {
  const plan = planSchema.parse(value); const tickets = plan.tickets ?? undefined;
  if (tickets) {
    const byKey = new Map(tickets.map(ticket => [ticket.key, ticket]));
    if (byKey.size !== tickets.length) throw new Error('Delegated ticket keys must be unique.');
    const visiting = new Set<string>(); const visited = new Set<string>();
    const visit = (key: string): void => {
      if (visiting.has(key)) throw new Error('Delegated tickets contain a dependency cycle.');
      if (visited.has(key)) return;
      const ticket = byKey.get(key); if (!ticket) throw new Error('A delegated dependency is missing.');
      visiting.add(key); for (const dependency of ticket.dependsOn) visit(dependency); visiting.delete(key); visited.add(key);
    };
    for (const ticket of tickets) { if (new Set(ticket.dependsOn).size !== ticket.dependsOn.length) throw new Error('Delegated dependencies must be unique.'); visit(ticket.key); }
  }
  return { ...plan, question: plan.question ?? undefined, tickets, delegationReason: plan.delegationReason || undefined };
}
export function structuredOutput(response: { structured?: unknown; text: string }): unknown {
  if (response.structured !== undefined) return response.structured;
  const text = response.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(text); } catch { throw new Error('The agent did not return a usable structured result. Retry the run to prepare a result.'); }
}
export function assertTask(task: Task): void {
  if (task.evidence === 'ready' && (!task.result || !task.result.writtenResult.trim())) throw new Error('Evidence requires a readable immutable result.');
  if (task.stage === 'complete' && (task.integration !== 'applied' || task.operation?.status !== 'applied' || task.acceptedResultId !== task.result?.id || task.operation?.resultId !== task.result?.id)) throw new Error('Complete requires an accepted result and verified integration receipt.');
  if (task.stage === 'complete' && task.operation?.checks.some(check => check.status !== 'passed')) throw new Error('Complete cannot conceal failed or missing checks.');
}
