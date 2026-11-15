import { z } from 'zod';

export const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['passed', 'summary', 'guidance'],
  properties: {
    passed: { type: 'boolean' }, summary: { type: 'string' },
    guidance: { anyOf: [
      { type: 'null' },
      { type: 'object', additionalProperties: false, required: ['issue', 'userRequest'], properties: {
        issue: { type: 'string' }, userRequest: { type: 'string' },
      } },
    ] },
  },
};

export const REVIEW_GUIDANCE_PROMPT = `Return {passed:boolean,summary:string,guidance:null|{issue:string,userRequest:string}}. When passing, guidance=null. When failing, write guidance for the task owner in plain language, with one or two short sentences per field. issue names the concrete problem or missing verification and why the task cannot proceed. userRequest answers "What do you need from me to unblock this?" with the smallest specific decision, information, access, or evidence needed. If the agent can resolve it, ask the owner to choose "Continue with agent" and name what the agent will fix or verify; do not invent manual work. Request a human step only when the evidence shows why the agent cannot do it, and distinguish missing evidence from a proven defect. The owner can reply with guidance and request an agent repair, or resolve an external blocker and choose "Recheck after my fix". Do not promise that a reply, approval, or retry bypasses verification, changes permissions, or guarantees success.`;

// Accept older providers and retained fixtures that only return passed/summary.
const reviewOutput = z.object({
  passed: z.boolean(), summary: z.string().trim().min(1),
  guidance: z.object({ issue: z.string().trim().min(1), userRequest: z.string().trim().min(1) }).nullable().optional(),
});
export const parseReview = (value: unknown) => reviewOutput.parse(value);
