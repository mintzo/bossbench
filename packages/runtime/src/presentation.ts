import { z } from 'zod';
import { presentationCommand, presentationSchema } from '../../contracts/src/presentation.js';

const outputPresentation = presentationSchema.extend({
  preview: presentationSchema.shape.preview.unwrap().nullable().optional().transform(value => value ?? undefined),
  unavailableReason: presentationSchema.shape.unavailableReason.unwrap().nullable().optional().transform(value => value ?? undefined),
  capture: z.array(presentationCommand).max(10),
});
export const resultOutput = z.object({
  summary: z.string().trim().min(1), writtenResult: z.string().trim().min(1),
  // Older providers and retained checkpoints remain readable.
  presentation: outputPresentation.optional(),
});
export type ResultOutput = z.infer<typeof resultOutput>;
const commandSchema = { type: 'object', additionalProperties: false, required: ['command', 'args'], properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } } };
export const RESULT_SCHEMA = { type: 'object', additionalProperties: false, required: ['summary', 'writtenResult', 'presentation'], properties: {
  summary: { type: 'string' }, writtenResult: { type: 'string' },
  presentation: { type: 'object', additionalProperties: false, required: ['kind', 'instructions', 'artifacts', 'preview', 'capture', 'unavailableReason'], properties: {
    kind: { type: 'string', enum: ['visual', 'behavior', 'written'] },
    instructions: { type: 'array', items: { type: 'string' }, maxItems: 12 },
    artifacts: { type: 'array', maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['path', 'label', 'caption'], properties: { path: { type: 'string' }, label: { type: 'string' }, caption: { type: 'string' } } } },
    preview: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['command', 'path'], properties: { command: commandSchema, path: { type: 'string' } } }] },
    capture: { type: 'array', maxItems: 10, items: commandSchema },
    unavailableReason: { type: ['string', 'null'] },
  } },
} };

export const PRESENTATION_POLICY = `Prepare a result the owner can review as a product outcome. The summary describes what the user can now see or do, not commits, files, checks, or completed tickets. For written work, writtenResult is the actual deliverable. Otherwise writtenResult holds implementation details and verification limitations. Return presentation with kind visual for visible UI/design changes, behavior for other functionality, or written for prose. Provide a few concrete instructions identifying where to look, what to try, and the expected result.
For visual work, supply screenshots or a short video of the actual changed UI and/or a runnable preview of the relevant state. A build log or test report is not a visual deliverable. Prefer a focused reproducible example using the actual changed components and clearly labeled fixture data when authentication or production data is unavailable; never substitute an invented mockup. Do not use credentials or production mutations for a demo. Reuse existing project tooling and keep any demo scaffolding scoped to this task.
presentation.preview may specify a task-specific local server command (command and args) and an origin-relative path including query/hash to the changed view. Bossbench supplies PORT, HOST and {port} placeholders; bind only to loopback. Use null if no runnable preview is possible. Existing configured project preview can also be used.
presentation.capture lists scoped commands for Bossbench to run AFTER review, outside the agent sandbox, to capture review media; do not run browser capture in the sandbox or ask for broader sandbox permissions. When a preview exists these commands receive BOSSBENCH_PREVIEW_URL pointing to the review route. Commit any needed capture scripts, use available browser tooling, and write output to ignored workspace paths. presentation.artifacts lists the relative paths to real deliverables or these capture outputs, with a meaningful label and caption (identify fixture data and the view/state shown). Capture must not modify tracked source. Files are retained immutably, at most 10 MiB each and 50 MiB per task. Use empty arrays when unnecessary. If a visual handoff cannot be produced with available tooling/access, state the specific reason in unavailableReason and give exact manual review steps; do not claim screenshots or visual verification exist. Otherwise unavailableReason=null. Do not turn optional visual inspection into a new mandatory automated-test gate.`;
