import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication } from '@playwright/test';
import type { AgentRunRequest, AppCommand } from '../packages/contracts/src/index';
import { FakeAdapter } from '../packages/providers/src/fake';
import { RecordsStore } from '../packages/records/src/index';
import { BossbenchRuntime } from '../packages/runtime/src/index';

// Actual retained screenshot, runtime, IPC and preview, using only a disposable sample.
const directory = await mkdtemp('/private/tmp/bossbench-result-review-ui-');
const evidence = resolve('.bossbench-local/result-review-ui');
await mkdir(evidence,{recursive:true});
class Presenter extends FakeAdapter {
  override async run(request:AgentRunRequest) {
    const response = await super.run(request);
    if (request.role === 'worker' && !/written report|legacy/i.test(String(request.context?.description))) {
      response.structured = {...response.structured as object, presentation:{
        kind:'visual', instructions:['Check the signup layout and readable email field.','Enter an email address, select Subscribe, and look for the confirmation.'],
        artifacts:[{path:'signup.png',label:'Newsletter signup',caption:'The completed signup form, captured from this result. Sample data only.'}],
        preview:{command:{command:'node',args:['server.mjs']},path:'/index.html'}, unavailableReason:null,
        capture:[{command:'node',args:['--input-type=module','-e',`import {chromium} from ${JSON.stringify(import.meta.resolve('@playwright/test'))}; const browser=await chromium.launch({channel:'chrome'});try{const page=await browser.newPage({viewport:{width:1000,height:720}});await page.goto(process.env.BOSSBENCH_PREVIEW_URL);await page.locator('section[data-bossbench-result]').screenshot({path:'signup.png'});}finally{await browser.close();}`]}],
      }};
    }
    return response;
  }
}
const runtime = new BossbenchRuntime({dataDirectory:join(directory,'runtime'),adapters:[new Presenter()]});
type Input<T> = T extends unknown ? Omit<T,'commandId'> : never;
const send = (command:Input<AppCommand>) => runtime.command({...command,commandId:randomUUID()} as AppCommand);
let app: ElectronApplication | undefined;
try {
  await runtime.initialize();
  const project = (await send({type:'createSample',provider:'fake'})).projects[0]!;
  await send({type:'updateRecipe',projectId:project.id,recipe:{check:[]}});
  const visual = (await send({type:'createTask',projectId:project.id,description:'Add an email newsletter signup.',start:true})).projects[0]!.tasks[0]!;
  await runtime.waitForIdle();
  const result = (await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===visual.id)!;
  assert.equal(result.stage,'results',result.intervention?.prompt ?? 'Result did not finish');
  assert.equal(result.result!.artifacts.length,1);
  await send({type:'createTask',projectId:project.id,description:'Legacy signup result without review media.',start:true});
  await send({type:'createTask',projectId:project.id,description:'Written report of the sample project.',start:true});
  const mixedTask=(await send({type:'createTask',projectId:project.id,description:'Legacy mixed preview with review-only files.',start:true})).projects[0]!.tasks.at(-1)!;
  await runtime.waitForIdle();
  await runtime.shutdown();
  const store=new RecordsStore(project.repositoryPath,join(directory,'record-fixture'));const record=(await store.load())!;const mixed=record.tasks.find(task=>task.id===mixedTask.id)!;
  const legacyResult={...mixed.result!,id:`result-${randomUUID()}`,presentation:{kind:'visual' as const,instructions:['Try the newsletter signup.'],artifacts:[],preview:{command:{command:'node',args:['server.mjs']},path:'/index.html'}}};delete legacyResult.reviewSourceCommit;
  mixed.result=legacyResult;mixed.resultHistory!.push(legacyResult);mixed.decision='approved';mixed.acceptedResultId=legacyResult.id;record.revision++;await store.save(record,'Fixture: approved legacy preview needs isolation');
  const profile = join(directory,'profile'); await mkdir(profile);
  const entry = join(directory,'launch.cjs');
  await writeFile(entry,`const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});require(${JSON.stringify(resolve('dist/desktop/main.cjs'))});`);
  app = await _electron.launch({args:[entry],env:{...process.env,BOSSBENCH_DATA_DIR:join(directory,'runtime')},timeout:60_000});
  const page = await app.firstWindow();
  const win = await app.browserWindow(page);
  const drawer = page.getByRole('dialog',{name:'Task details',exact:true});
  await page.locator(`[data-task-id="${visual.id}"] .card-title`).click();
  await expect(drawer.getByRole('img',{name:'Newsletter signup',exact:true})).toBeVisible();
  await expect.poll(()=>drawer.getByRole('img',{name:'Newsletter signup',exact:true}).evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(1000);
  await expect(drawer.locator('.result-technical')).not.toHaveAttribute('open');
  await expect(drawer.locator('.written-result')).not.toBeVisible();
  for (const [width,height] of [[1440,940],[1040,700]]) {
    await win.evaluate((window,size)=>window.setSize(size.width,size.height),{width,height});
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(width);
    await drawer.locator('.result-panel').scrollIntoViewIfNeeded();
    await page.screenshot({path:join(evidence,`review-${width}.png`)});
    assert.equal(await drawer.evaluate(element=>element.scrollWidth<=element.clientWidth),true);
  }
  await drawer.getByRole('button',{name:'Enlarge Newsletter signup'}).click();
  await expect.poll(()=>app!.evaluate(({webContents})=>webContents.getAllWebContents().some(contents=>contents.getURL().startsWith('data:text/html')))).toBe(true);
  await drawer.getByRole('button',{name:/^(Open|Restart) preview$/}).click();
  await expect.poll(()=>app!.evaluate(({webContents})=>webContents.getAllWebContents().some(contents=>/^http:\/\/127\.0\.0\.1:\d+\/index.html$/.test(contents.getURL())))).toBe(true);
  const preview = await app.evaluate(async ({webContents}) => {
    const contents = webContents.getAllWebContents().find(contents=>/^http:\/\/127\.0\.0\.1:\d+\/index.html$/.test(contents.getURL()))!;
    return contents.executeJavaScript(`(()=>{const input=document.querySelector('input[type="email"]');input.value='sample@example.com';input.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));return {bridge:typeof window.bossbench,text:document.body.innerText};})()`);
  });
  assert.equal(preview.bridge,'undefined'); assert.match(preview.text,/Thanks for subscribing/);
  await drawer.locator('.result-technical > summary').click();
  await expect(drawer.locator('.written-result')).toBeVisible();
  await drawer.getByRole('button',{name:'Close',exact:true}).click();
  const snapshot = await page.evaluate(()=>window.bossbench!.snapshot());
  const legacy = snapshot.projects[0]!.tasks.find(task=>task.description.startsWith('Legacy'))!;
  await page.locator(`[data-task-id="${legacy.id}"] .card-title`).click();
  await expect(drawer.getByText('No review preview was saved',{exact:true})).toBeVisible();
  await expect(drawer.getByRole('button',{name:'Prepare review',exact:true})).toBeEnabled();
  await page.screenshot({path:join(evidence,'legacy-review.png')});
  await drawer.getByRole('button',{name:'Close',exact:true}).click();
  await page.locator(`[data-task-id="${mixedTask.id}"] .card-title`).click();
  await expect(drawer.getByText('Separate preview files before applying',{exact:true})).toBeVisible();
  await expect(drawer.getByRole('button',{name:'Prepare clean result',exact:true})).toBeEnabled();
  await expect(drawer.getByRole('button',{name:'Complete',exact:true})).toHaveCount(0);
  await expect(drawer.getByRole('button',{name:/^(Open|Restart) preview$/})).toBeVisible();
  await drawer.locator('.result-review-gap').scrollIntoViewIfNeeded();
  await page.screenshot({path:join(evidence,'legacy-isolation.png')});
  await drawer.getByRole('button',{name:'Close',exact:true}).click();
  const written = snapshot.projects[0]!.tasks.find(task=>task.description.startsWith('Written'))!;
  await page.locator(`[data-task-id="${written.id}"] .card-title`).click();
  await expect(drawer.locator('.result-summary .written-result')).toBeVisible();
  await writeFile(join(evidence,'report.json'),JSON.stringify({status:'passed',directory,checks:['Real screenshot retained and rendered inline','Responsive result review','Collapsed technical details','Enlarged artifact in isolated viewer','Task preview route and interactive signup','Legacy result preparation action','Legacy mixed preview blocked with clean-revision action','Written deliverable visible']},null,2));
  console.log(JSON.stringify({status:'passed',evidence}));
} catch(error) {
  await app?.windows()[0]?.screenshot({path:join(evidence,'failure.png')}).catch(()=>undefined);
  throw error;
} finally { await runtime.shutdown(); await app?.close(); }
