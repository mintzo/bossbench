import type { BossPlan, ProjectRecipe } from '../../contracts/src/index.js';

export const QUESTION_POLICY = 'For each question choice, return a short answer label in choices and a matching choiceDetails entry with the exact same answer string. Describe the consequence in one concise sentence. Use direct for a reversible choice that can proceed as written, details when the user must supply information (describe what to provide), and confirm when proceeding has an irreversible consequence (describe exactly what changes). Use empty arrays when an open-ended answer is needed.';

export const PLANNING_POLICY = `Default to one task (tickets=null, delegationReason=null): one worker owns implementation and focused regression tests, followed by project checks and one independent review. A change spanning state, UI, and tests is usually one task. Do not split implementation, wiring, and verification into separate tickets. Delegate only independent work that can actually run in parallel, or substantial self-contained deliverables whose isolation justifies repeated setup, assembly, and review. When delegating, explain that concrete benefit in delegationReason; file count or separable concerns alone is not a reason. Keep each ticket's tests with its implementation. Preserve the requested scope; do not add speculative hardening or unrelated test suites.`;

export function verificationPolicy(recipe: ProjectRecipe): string {
  return `Plan verification that this environment can execute. Configured project checks: ${JSON.stringify(recipe.check)}. Configured browser checks: ${JSON.stringify(recipe.browserCheck ?? [])}. Browser execution through Bossbench is ${recipe.preview && recipe.browserCheck?.length ? 'configured' : 'not configured'}. Do not make an unconfigured browser smoke a mandatory acceptance gate. User-review media is separate: workers can return scoped presentation.capture commands and a task-specific preview for runtime execution after independent review, even without a project browser-check recipe. Use focused available checks and clearly record any browser behavior still requiring manual review; ask only if automated browser evidence is essential to the requested outcome. Never describe pending manual verification as passed. Workers should not duplicate configured checks; reviewers should use their supplied evidence and rerun a check only to investigate a concrete concern. Existing configured checks remain required.`;
}

/** Older/over-eager plans can split one change into a chain without any benefit. */
export function streamlinePlan(plan: BossPlan): BossPlan {
  const tickets = plan.tickets;
  if (!tickets?.length) return plan;
  // Ticket resource locks are acquired by the scheduler, after planning.
  // Folding them into an already-running parent would bypass those locks.
  if (tickets.some(ticket => ticket.resources?.length)) return plan;
  const byKey = new Map(tickets.map(ticket => [ticket.key, ticket]));
  const ancestors = (key: string): Set<string> => {
    const result = new Set<string>();
    for (const dependency of byKey.get(key)!.dependsOn) {
      result.add(dependency);
      for (const ancestor of ancestors(dependency)) result.add(ancestor);
    }
    return result;
  };
  const independent = tickets.some((a, i) => tickets.slice(i + 1).some(b =>
    !ancestors(a.key).has(b.key) && !ancestors(b.key).has(a.key)));
  if (tickets.length > 1 && (independent || plan.delegationReason?.trim())) return plan;
  const ordered: typeof tickets = [];
  const visit = (key: string) => {
    const ticket = byKey.get(key)!;
    if (ordered.includes(ticket)) return;
    ticket.dependsOn.forEach(visit); ordered.push(ticket);
  };
  tickets.forEach(ticket => visit(ticket.key));
  const { tickets: _tickets, delegationReason: _reason, ...single } = plan;
  return { ...single, acceptanceCriteria: [...new Set([...plan.acceptanceCriteria, ...ordered.flatMap(ticket => ticket.acceptanceCriteria)])],
    steps: [...plan.steps, ...ordered.flatMap(ticket => [ticket.description, ...ticket.steps].map(step => `${ticket.title}: ${step}`))] };
}
