import { z } from 'zod';

// Preview targets stay on the managed server, including after URL normalization.
export const previewPath = z.string().max(4096).refine(value => {
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\s\u0000-\u001f]/.test(value)) return false;
  try { return new URL(value, 'http://127.0.0.1').origin === 'http://127.0.0.1'; } catch { return false; }
}, 'Preview paths must stay on the local preview server.');
export const artifactPath = z.string().min(1).max(4096).refine(value => !value.startsWith('/') && !/^[a-z]:/i.test(value) && !/[\\\u0000]/.test(value) && !value.split('/').some(part => ['', '.', '..', '.git'].includes(part)), 'Use a relative workspace artifact path.');
export const presentationCommand = z.object({ command: z.string().min(1).max(4096), args: z.array(z.string().max(8192)).max(200) }).strict();
export const reviewReferenceSchema = z.object({
  resultId: z.string().min(1).max(200),
  evidencePath: artifactPath.optional(),
  file: z.string().min(1).max(4096).optional(),
}).strict();
export type ReviewReference = z.infer<typeof reviewReferenceSchema>;

// Coordinates are percentages of the captured image, independent of its display size.
const coordinate = z.number().min(0).max(100);
export const captureDetails = z.object({
  view: z.string().trim().min(1).max(160),
  device: z.enum(['desktop', 'tablet', 'mobile']),
  width: z.number().int().positive().max(32768),
  version: z.enum(['before', 'after']),
  annotations: z.array(z.object({ x: coordinate, y: coordinate, note: z.string().trim().min(1).max(500) }).strict()).max(12),
}).strict();
export type CaptureDetails = z.infer<typeof captureDetails>;
export const presentationSchema = z.object({
  kind: z.enum(['visual', 'behavior', 'written']),
  instructions: z.array(z.string().trim().min(1).max(4000)).max(12),
  artifacts: z.array(z.object({ path: artifactPath, label: z.string().trim().min(1).max(200), caption: z.string().max(4000), capture: captureDetails.nullish() }).strict()).max(20),
  preview: z.object({ command: presentationCommand, path: previewPath }).strict().optional(),
  unavailableReason: z.string().trim().min(1).max(4000).optional(),
}).strict();
