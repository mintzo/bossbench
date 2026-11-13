import { z } from 'zod';
import type { BossPlan, Task } from '../../contracts/src/index.js';
const planSchema = z.object({ title: z.string().min(1).max(200), summary: z.string().min(1), acceptanceCriteria: z.array(z.string().min(1)).min(1), steps: z.array(z.string().min(1)).min(1), question: z.object({ prompt: z.string().min(1), choices: z.array(z.string()) }).nullable().optional() });
export function parsePlan(value: unknown): BossPlan { const plan = planSchema.parse(value); return { ...plan, question: plan.question ?? undefined }; }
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
