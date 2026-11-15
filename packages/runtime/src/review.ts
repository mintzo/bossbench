import { z } from 'zod';

export const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['passed', 'summary', 'guidance'],
  properties: {
    passed: { type: 'boolean' }, summary: { type: 'string' },
    guidance: { anyOf: [
      { type: 'null' },
      { type: 'object', additionalProperties: false, required: ['issue', 'resolution', 'userRequest', 'repairInstructions'], properties: {
        issue: { type: 'string' }, resolution: { type: 'string', enum: ['agent', 'user'] },
        userRequest: { type: ['string', 'null'] }, repairInstructions: { type: ['string', 'null'] },
      } },
    ] },
  },
};

export const REVIEW_GUIDANCE_PROMPT = `Return {passed:boolean,summary:string,guidance:null|{issue:string,resolution:"agent"|"user",userRequest:string|null,repairInstructions:string|null}}. When passing, guidance=null. When failing, issue names the concrete defect or missing verification and its impact in plain language. Use resolution="agent" for implementation defects, missing regression tests, and incomplete plan steps that can be fixed within the existing scope and access. Provide concrete repairInstructions and userRequest=null; do not ask the owner to click Continue or approve routine work. Use resolution="user" only when evidence shows that a specific product decision, information, access, or human-only evidence is missing. userRequest must ask for that exact missing input and explain why the agent cannot proceed; repairInstructions may be null. Distinguish missing evidence from a proven defect. Do not invent manual work or waive verification on your own. Honor explicit user decisions that revise agent-planned checks; pending manual verification alone is not a defect when the user requested it. Still report implementation defects and failures in configured project checks. A user decision does not grant permissions or mean the result was accepted.`;

// Accept older providers and retained fixtures that only return passed/summary.
const reviewOutput = z.object({
  passed: z.boolean(), summary: z.string().trim().min(1),
  guidance: z.union([
    z.object({ issue: z.string().trim().min(1), resolution: z.literal('agent'), userRequest: z.null(), repairInstructions: z.string().trim().min(1) }).transform(value=>({...value,userRequest:''})),
    z.object({ issue: z.string().trim().min(1), resolution: z.literal('user'), userRequest: z.string().trim().min(1), repairInstructions: z.string().trim().min(1).nullable() }).transform(value=>({...value,repairInstructions:value.repairInstructions ?? undefined})),
    z.object({ issue: z.string().trim().min(1), userRequest: z.string().trim().min(1), resolution: z.undefined().optional() }),
  ]).nullable().optional(),
});
export const parseReview = (value: unknown) => reviewOutput.parse(value);
