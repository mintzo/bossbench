import { z } from 'zod';

export const agentConfigurationSchema = z.object({
  provider: z.enum(['fake', 'codex', 'claude']),
  model: z.string().min(1).max(200).optional(),
  effort: z.string().min(1).max(100).optional(),
}).strict();

export const projectAgentOverridesSchema = z.object({
  boss: agentConfigurationSchema.optional(),
  planning: agentConfigurationSchema.optional(),
  coding: agentConfigurationSchema.optional(),
}).strict();
