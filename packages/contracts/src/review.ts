import { z } from 'zod';
import type { Task } from './index.js';

export const reviewItemSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  criterion: z.number().int().nonnegative(),
  status: z.enum(['new', 'partial', 'stalled', 'resolved']),
  issue: z.string().trim().min(1),
  example: z.string().trim().min(1),
}).strict();

export type ReviewItem = z.infer<typeof reviewItemSchema>;

export function activeReassessment(task: Task) {
  const state = task.automaticRepair;
  return state?.kind === 'review' ? state.review?.findings.at(-1)?.reassessment : state?.reassessment;
}
