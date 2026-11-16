import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentAdapter, AgentRunRequest, AgentRunResponse, BossPlan, ProviderStatus } from '../../contracts/src/index.js';
import { abortError, command } from './process.js';
import { validateProviderResources } from '../../processes/src/index.js';
import { fakeProjectChat } from './fake-chat.js';

const escape = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));
const hash = (value: unknown, field: string) => { if (typeof value !== 'string' || !/^[a-f0-9]{40,64}$/i.test(value)) throw new Error(`Missing or invalid ${field}.`); return value; };
const gitIdentity = ['-c', 'user.name=Bossbench Sample Worker', '-c', 'user.email=sample-worker@bossbench.local', '-c', 'commit.gpgsign=false'];

/** An explicit sample adapter: deterministic behavior with real filesystem and Git effects. */
export class FakeAdapter implements AgentAdapter {
  readonly id = 'fake' as const;
  async detect(): Promise<ProviderStatus> { return { id: this.id, installed: true, ready: true, version: '1', message: 'Deterministic sample provider. No model usage or account balance is available.' }; }
  async run(request: AgentRunRequest): Promise<AgentRunResponse> {
    if (request.signal?.aborted) throw abortError();
    validateProviderResources(request.env, request.writableRoots);
    request.onEvent?.({ type: 'progress', text: `Sample ${request.role} started.` });
    const context = request.context ?? {};
    if(request.role==='boss' && context.mode==='repair-reassessment') {
      const structured={status:'stop',summary:'The deterministic sample provider has no revised repair approach for this failure.',instructions:null,question:null};
      return {text:structured.summary,structured,usage:{status:'unavailable'}};
    }
    if(request.role==='worker' && context.mode==='setup-repair') return {text:'Sample setup repair inspected the failure.',structured:{status:'repaired',summary:'The sample provider left the project setup unchanged.',question:null},usage:{status:'unavailable'}};
    if (request.role === 'boss' && context.mode === 'project-chat') {
      const structured = fakeProjectChat(context);
      return { text: structured.reply, structured, usage: { status: 'unavailable' } };
    }
    const description = typeof context.description === 'string' ? context.description : request.prompt;
    const answers = Array.isArray(context.answers) ? context.answers : [];
    const parallel = /parallel demo:\s*(alpha|beta|combined)\b/i.exec(description)?.[1]?.toLowerCase();
    const demoContents: Record<string, string> = { alpha: 'Alpha result\n', beta: 'Beta result\n', combined: 'Alpha result\nBeta result\n' };
    if (context.mode === 'result-presentation') {
      const tickets = context.ticketResults as {title:string;result:{writtenResult:string}}[];
      const structured = {applicationCommit:(await command('git',['rev-parse','HEAD'],{cwd:request.cwd,signal:request.signal})).trim(),summary:'The complete outcome is ready to review.',writtenResult:tickets.map(ticket=>`${ticket.title}: ${ticket.result.writtenResult}`).join('\n\n'),presentation:{kind:'written',instructions:['Read the complete result below.'],artifacts:[],capture:[],preview:null,unavailableReason:null}};
      return {text:structured.summary,structured,usage:{status:'unavailable'}};
    }
    if (request.role === 'boss') {
      if (/delegated demo/i.test(description)) {
        const plan = { title: 'Delegated demo', summary: 'Prepare independent alpha and beta results, then combine their accepted outputs.', acceptanceCriteria: ['alpha.txt and beta.txt contain their expected results.', 'combined.txt contains both accepted results.'], steps: ['Prepare independent results.', 'Combine accepted outputs.', 'Review the final workspace.'], question: null, tickets: [ { key: 'alpha', title: 'Alpha', description: 'Parallel demo: alpha', steps: ['Write and verify alpha.txt.', 'Commit alpha.txt.'], resources: [], acceptanceCriteria: ['alpha.txt contains Alpha result.'], dependsOn: [] }, { key: 'beta', title: 'Beta', description: 'Parallel demo: beta', steps: ['Write and verify beta.txt.', 'Commit beta.txt.'], resources: [], acceptanceCriteria: ['beta.txt contains Beta result.'], dependsOn: [] }, { key: 'combined', title: 'Combined', description: 'Parallel demo: combined', steps: ['Read the accepted alpha and beta files.', 'Write, verify, and commit combined.txt.'], resources: [], acceptanceCriteria: ['combined.txt contains both accepted results.'], dependsOn: ['alpha', 'beta'] } ] };
        return { text: JSON.stringify(plan), structured: plan, usage: { status: 'unavailable' } };
      }
      if (parallel) {
        const plan = { title: `Parallel demo: ${parallel}`, summary: `Prepare ${parallel}.txt in an isolated workspace.`, acceptanceCriteria: [`${parallel}.txt contains the verified ${parallel} result.`, ...(parallel === 'combined' ? ['The combined result includes the accepted alpha and beta outputs.'] : [])], steps: ['Inspect the assigned workspace.', ...(parallel === 'combined' ? ['Read alpha.txt and beta.txt.'] : []), `Write and check ${parallel}.txt.`, 'Commit the scoped result.'], question: null };
        return { text: JSON.stringify(plan), structured: plan, usage: { status: 'unavailable' } };
      }
      const needsColor = /accent|colou?r|ask me|clarif/i.test(description) && answers.length === 0 && !/\b(blue|green|purple|orange|red|teal)\b/i.test(description);
      if (/written report|nonvisual/i.test(description)) {
        const plan = { title: description.slice(0, 72), summary: 'Prepare a written assessment of the sample project.', acceptanceCriteria: ['The report explains the sample purpose and its limits.'], steps: ['Inspect the project.', 'Write the assessment.'], question: null };
        return { text: JSON.stringify(plan), structured: plan, usage: { status: 'unavailable' } };
      }
      const plan: BossPlan = { title: description.slice(0, 72), summary: 'Add a working newsletter signup to the sample web page.', acceptanceCriteria: ['Visitors can enter an email address and subscribe.', 'The page confirms a submitted subscription locally.', 'The sample checks pass.'], steps: ['Inspect the sample page.', 'Implement the signup form and selected accent.', 'Run checks and prepare a written result.'], ...(needsColor ? { question: { prompt: 'Which accent color should the signup form use?', choices: ['Blue', 'Green', 'Purple'] } } : {}) };
      return { text: JSON.stringify({ ...plan, question: plan.question ?? null }), structured: { ...plan, question: plan.question ?? null }, usage: { status: 'unavailable' } };
    }
    if (request.role === 'reviewer') {
      if (/delegated demo/i.test(description)) {
        let passed = true;
        for (const [name, expected] of Object.entries(demoContents)) { try { if (await readFile(join(request.cwd, `${name}.txt`), 'utf8') !== expected) passed = false; } catch { passed = false; } }
        const structured = { passed, summary: passed ? 'All delegated outputs match their accepted content.' : 'A delegated output is missing or incorrect.' };
        return { text: structured.summary, structured, usage: { status: 'unavailable' } };
      }
      if (parallel) {
        let passed = false;
        try { passed = (await readFile(join(request.cwd, `${parallel}.txt`), 'utf8')) === demoContents[parallel]; } catch { /* Missing output is a failed review. */ }
        const structured = { passed, summary: passed ? `${parallel}.txt matches its expected content.` : `${parallel}.txt is missing or contains an incorrect result.` };
        return { text: structured.summary, structured, usage: { status: 'unavailable' } };
      }
      if (/written report|nonvisual/i.test(description) || (context.plan && /written assessment/i.test(JSON.stringify(context.plan)))) {
        const structured = { passed: true, summary: 'The sample report explains the purpose and limitations without changing project files.' };
        return { text: structured.summary, structured, usage: { status: 'unavailable' } };
      }
      const html = await readFile(join(request.cwd, 'index.html'), 'utf8');
      const passed = html.includes('data-bossbench-result') && html.includes('type="email"') && html.includes('addEventListener');
      const structured = { passed, summary: passed ? 'The sample signup form includes validation and submission feedback.' : 'The expected sample signup result is missing.' };
      return { text: structured.summary, structured, usage: { status: 'unavailable' } };
    }
    if (context.sampleProject !== true) throw new Error('The deterministic provider can write only to an explicit Bossbench sample project.');
    const git = (args: string[], input?: string) => command('git', args, { cwd: request.cwd, input, signal: request.signal });
    if ((await git(['status', '--porcelain'])).trim()) throw new Error('The assigned sample workspace is not clean. Preserve its changes and retry with a clean isolated workspace.');
    if (request.role === 'worker') {
      if (parallel) {
        await new Promise<void>((accept, reject) => {
          const onAbort = () => { clearTimeout(timer); reject(abortError()); };
          const timer = setTimeout(() => { request.signal?.removeEventListener('abort', onAbort); accept(); }, 2000);
          request.signal?.addEventListener('abort', onAbort, { once: true }); if (request.signal?.aborted) onAbort();
        });
        let content = demoContents[parallel]!;
        if (parallel === 'combined') {
          const alpha = await readFile(join(request.cwd, 'alpha.txt'), 'utf8'); const beta = await readFile(join(request.cwd, 'beta.txt'), 'utf8');
          if (alpha !== demoContents.alpha || beta !== demoContents.beta) throw new Error('The combined demo requires verified alpha and beta files from accepted dependencies.');
          content = alpha + beta;
        }
        await writeFile(join(request.cwd, `${parallel}.txt`), content);
        await git(['add', '--', `${parallel}.txt`]);
        if ((await git(['diff', '--cached', '--name-only'])).trim()) await git([...gitIdentity, 'commit', '-m', `Prepare parallel demo ${parallel}`]);
        const structured = { summary: `${parallel}.txt is ready.`, writtenResult: `Prepared ${parallel}.txt with verified content${parallel === 'combined' ? ' by combining the accepted alpha and beta files' : ''}.`, applicationCommit: (await git(['rev-parse', 'HEAD'])).trim(), commit: (await git(['rev-parse', 'HEAD'])).trim() };
        return { text: structured.writtenResult, structured, usage: { status: 'unavailable' } };
      }
      if (/written report|nonvisual/i.test(description)) {
        const structured = { summary: 'Sample project assessment is ready.', writtenResult: 'This sample is a local static web project served by Node.js. It demonstrates the Bossbench plan, delegated execution, evidence, and completion workflow. It has no production authentication or backend storage. The configured checks validate its page structure; browser behavior requires separate inspection.' };
        return { text: structured.writtenResult, structured, usage: { status: 'unavailable' } };
      }
      const path = join(request.cwd, 'index.html');
      const html = await readFile(path, 'utf8');
      const selected = answers.map(answer => String(answer?.answer ?? '')).join(' ') + ' ' + description;
      const accent = /green/i.test(selected) ? '#16794b' : /purple/i.test(selected) ? '#7245b5' : '#2563eb';
      const section = `<section data-bossbench-result style="padding:2rem;border-radius:16px;background:#f4f7fb;margin:2rem 0"><h2>${escape('Stay in the loop')}</h2><p>${escape('Subscribe for updates from our team.')}</p><form id="bossbench-signup"><label for="bossbench-email">Email address</label><input id="bossbench-email" type="email" required placeholder="you@example.com" style="padding:.75rem;margin:.5rem"><button type="submit" style="padding:.75rem 1rem;background:${accent};color:white;border:0;border-radius:6px">Subscribe</button><p id="bossbench-confirmation" role="status" aria-live="polite"></p></form></section><script data-bossbench-result>document.querySelector('#bossbench-signup').addEventListener('submit',event=>{event.preventDefault();document.querySelector('#bossbench-confirmation').textContent='Thanks for subscribing!';});</script>`;
      const original = html.replace(/<section data-bossbench-result[\s\S]*?<\/section><script data-bossbench-result>[\s\S]*?<\/script>/g, '');
      await writeFile(path, original.includes('</body>') ? original.replace('</body>', `${section}\n</body>`) : original + section);
      await git(['add', '--', 'index.html']);
      if ((await git(['diff', '--cached', '--name-only'])).trim()) await git([...gitIdentity, 'commit', '-m', 'Add sample newsletter signup']);
      const commit = (await git(['rev-parse', 'HEAD'])).trim();
      const structured = { summary: 'Newsletter signup is ready.', writtenResult: 'Added an accessible email form with browser validation and local confirmation. This sample does not send email or store subscriber data on a server.', applicationCommit:commit, commit };
      return { text: structured.writtenResult, structured, usage: { status: 'unavailable' } };
    }
    const sources = Array.isArray(context.sources) && context.sources.length ? context.sources as {sourceCommit:unknown;baseCommit:unknown}[] : [{ sourceCommit: context.sourceCommit, baseCommit: context.baseCommit }];
    const operation = context.operationId;
    if (typeof operation !== 'string' || !/^[A-Za-z0-9_-]+$/.test(operation)) throw new Error('Missing or invalid completion operation ID.');
    for (const entry of sources) {
      const source = hash(entry.sourceCommit, 'sourceCommit'); const base = hash(entry.baseCommit, 'baseCommit');
      const patch = await git(['diff', '--binary', base, source, '--']);
      if (patch) await git(['apply', '--3way', '--index', '--binary', '-'], patch);
    }
    if ((await git(['diff', '--cached', '--name-only'])).trim()) await git([...gitIdentity, 'commit', '-m', `Apply accepted sample result\n\nBossbench-Operation: ${operation}\n${sources.map(entry => `Bossbench-Source: ${entry.sourceCommit}`).join('\n')}`]);
    const commit = (await git(['rev-parse', 'HEAD'])).trim();
    const structured = { summary: 'Accepted result integrated in the isolated candidate.', commit };
    return { text: structured.summary, structured, usage: { status: 'unavailable' } };
  }
}
