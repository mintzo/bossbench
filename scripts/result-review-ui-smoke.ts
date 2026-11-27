import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication } from '@playwright/test';
import type { AgentRunRequest, AppCommand, CheckResult } from '../packages/contracts/src/index';
import { FakeAdapter } from '../packages/providers/src/fake';
import { BossbenchRuntime } from '../packages/runtime/src/index';

// Actual retained screenshot, runtime, IPC and preview, using only a disposable sample.
const directory = await mkdtemp('/private/tmp/bossbench-result-review-ui-');
const evidence = resolve('.bossbench-local/result-review-ui');
await mkdir(evidence,{recursive:true});
class Presenter extends FakeAdapter {
  override async run(request:AgentRunRequest) {
    const present = request.role === 'worker' && !/written report|without review media/i.test(String(request.context?.description));
    const revised = !!request.context?.feedback;
    if (present) {
      // Earlier test captures remain as untracked files in the reusable workspace.
      await Promise.all(['signup.png', 'signup-mobile.png', 'signup-tablet.png'].map(path => rm(join(request.cwd, path), { force: true })));
    }
    const response = await super.run(request);
    if (request.role === 'reviewer' && request.context?.description === 'Add an email newsletter signup.') {
      const check = (request.context.checks as CheckResult[]).find(item => item.command.includes('verify.mjs') && item.status === 'passed');
      if (check) response.structured = {...response.structured as object, verifiedCriteria:[{criterion:3,evidence:check.output.trim()}]};
    }
    if (present) {
      response.structured = {...response.structured as object, presentation:{
        kind:'visual', instructions:['Check the layout and readable email field in Mobile signup.','Enter an email address, select Subscribe, and look for the confirmation.'],
        artifacts:[
          ...(revised ? [{path:'signup-tablet.png',label:'Tablet signup',caption:'The new tablet capture.',capture:{view:'Newsletter signup',device:'tablet',width:768,version:'after',annotations:[]}}] : []),
          {path:'signup.png',label:'Newsletter signup',caption:'The completed signup form, captured from this result. Sample data only.',capture:{view:'Newsletter signup',device:'desktop',width:1000,version:'after',annotations:[{x:45,y:50,note:'Email signup field'}]}},
          {path:'signup-mobile.png',label:'Mobile signup',caption:'The signup form at a narrow viewport.',capture:{view:'Newsletter signup',device:'mobile',width:390,version:'after',annotations:[]}},
        ],
        preview:{command:{command:'node',args:['server.mjs']},path:'/index.html'}, unavailableReason:null,
        capture:[{command:'node',args:['--input-type=module','-e',`
          import {chromium} from ${JSON.stringify(import.meta.resolve('@playwright/test'))};
          const browser = await chromium.launch({channel:'chrome'});
          try {
            for (const [width, path] of ${JSON.stringify([[1000, 'signup.png'], [390, 'signup-mobile.png'], ...(revised ? [[768, 'signup-tablet.png']] : [])])}) {
              const page = await browser.newPage({viewport:{width,height:720}});
              await page.goto(process.env.BOSSBENCH_PREVIEW_URL);
              await page.locator('section[data-bossbench-result]').screenshot({path});
              await page.close();
            }
          } finally { await browser.close(); }
        `]}],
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
  await send({type:'updateRecipe',projectId:project.id,recipe:{check:[{command:'node',args:['verify.mjs']}]}});
  const visual = (await send({type:'createTask',projectId:project.id,description:'Add an email newsletter signup.',start:true})).projects[0]!.tasks[0]!;
  await runtime.waitForIdle();
  const original = (await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===visual.id)!;
  assert.equal(original.stage,'results',original.intervention?.prompt ?? 'Result did not finish');
  assert.equal(original.result!.artifacts.length,2);
  await send({type:'approve',projectId:project.id,taskId:visual.id,resultId:original.result!.id});
  await send({type:'requestChanges',projectId:project.id,taskId:visual.id,resultId:original.result!.id,feedback:'Preserve the mobile evidence and repeat the verification.'});
  await runtime.waitForIdle();
  const revised = (await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===visual.id)!;
  assert.equal(revised.stage,'results',revised.intervention?.prompt ?? 'Revision did not finish');
  assert.notEqual(revised.result!.id,original.result!.id);
  assert.equal(revised.result!.presentation?.artifacts[0]?.label,'Tablet signup');
  await assert.rejects(send({
    type:'requestChanges',projectId:project.id,taskId:visual.id,resultId:original.result!.id,
    feedback:'This feedback was drafted before the current revision arrived.',
  }), /The result changed/);
  const unchanged = (await runtime.snapshot()).projects[0]!.tasks.find(task=>task.id===visual.id)!;
  assert.equal(unchanged.result!.id,revised.result!.id);
  assert.equal(unchanged.evidence,'ready');
  assert.equal(unchanged.feedbackHistory?.length,1);
  await send({type:'createTask',projectId:project.id,description:'Signup result without review media.',start:true});
  await send({type:'createTask',projectId:project.id,description:'Written report of the sample project.',start:true});
  await runtime.waitForIdle();
  await runtime.shutdown();
  const profile = join(directory,'profile'); await mkdir(profile);
  const entry = join(directory,'launch.cjs');
  await writeFile(entry,`const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});require(${JSON.stringify(resolve('dist/desktop/main.cjs'))});`);
  app = await _electron.launch({args:[entry],env:{...process.env,BOSSBENCH_DATA_DIR:join(directory,'runtime')},timeout:60_000});
  const page = await app.firstWindow();
  const win = await app.browserWindow(page);
  const drawer = page.getByRole('dialog',{name:'Task details',exact:true});
  // Startup discovers providers and restores the retained project before cards appear.
  await expect(page.locator(`[data-task-id="${visual.id}"] .card-title`)).toBeVisible({timeout:120_000});
  await page.locator(`[data-task-id="${visual.id}"] .card-title`).click();
  await expect(drawer.getByRole('img',{name:'Newsletter signup',exact:true})).toBeVisible();
  await expect.poll(()=>drawer.getByRole('img',{name:'Newsletter signup',exact:true}).evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(1000);
  await expect(drawer.getByText('Fixture data',{exact:true})).toBeVisible();
  await expect(drawer.getByText('New revision needs a decision.',{exact:true})).toBeVisible();
  await expect(drawer.locator('.result-technical')).not.toHaveAttribute('open');
  await expect(drawer.locator('.written-result')).not.toBeVisible();
  const gallery = drawer.getByRole('region',{name:'Visual evidence',exact:true});
  const thumbnails = gallery.getByRole('group',{name:'Choose visual evidence'});
  const compare = gallery.getByRole('button',{name:'Compare',exact:true});
  const slider = gallery.getByRole('slider',{name:'Before and after comparison'});
  await expect(thumbnails.getByRole('button')).toHaveText(['Newsletter signup','Mobile signup','Tablet signup']);
  await expect(compare).toHaveAttribute('aria-pressed','true');
  await expect(slider).toBeVisible();
  await slider.fill('73');
  const imageTools = gallery.locator('figure > figcaption > .inspection-tools:first-child');
  await expect(imageTools.getByRole('button',{name:'Compare',exact:true}).locator('svg')).toBeVisible();
  await expect(imageTools.getByRole('button',{name:'Pin feedback',exact:true}).locator('svg')).toBeVisible();
  await thumbnails.getByRole('button',{name:'Tablet signup',exact:true}).click();
  await expect(gallery.getByRole('img',{name:'Tablet signup',exact:true})).toBeVisible();
  await expect(compare).toHaveCount(0);
  await gallery.getByRole('button',{name:'Mobile signup',exact:true}).click();
  await expect(gallery.getByRole('img',{name:'Mobile signup',exact:true})).toBeVisible();
  await expect(gallery.getByRole('button',{name:'Mobile signup',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(compare).toHaveAttribute('aria-pressed','true');
  await gallery.getByRole('button',{name:'Newsletter signup',exact:true}).click();
  await expect(compare).toHaveAttribute('aria-pressed','true');
  await compare.click();
  await expect(slider).toHaveCount(0);
  const agentPin = gallery.getByRole('button',{name:'Agent note 1: Email signup field'});
  await agentPin.scrollIntoViewIfNeeded();
  const pinCenter = await agentPin.evaluate(pin => {
    const rect = pin.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    if (document.elementFromPoint(x, y) !== pin) throw new Error('The agent pin is obscured.');
    return {x,y};
  });
  await page.mouse.click(pinCenter.x,pinCenter.y);
  await expect(gallery.locator('.agent-callout')).toContainText('Email signup field');
  await gallery.getByLabel('Filter captures by device').selectOption('mobile');
  await expect(gallery.getByRole('img',{name:'Mobile signup',exact:true})).toBeVisible();
  await gallery.getByRole('button',{name:'Pin feedback',exact:true}).click();
  await gallery.getByRole('button',{name:'Place feedback pin on Mobile signup'}).click();
  await expect(drawer.getByLabel('Revision feedback',{exact:true})).toBeFocused();
  await expect(drawer.locator('.feedback-panel').getByText(/Evidence: Mobile signup/)).toBeVisible();
  await drawer.locator('.feedback-panel').getByRole('button',{name:'Cancel',exact:true}).click();
  await drawer.getByRole('button',{name:'Restore quick view',exact:true}).click();
  await expect(gallery.getByRole('img',{name:'Mobile signup',exact:true})).toBeVisible();
  await drawer.getByRole('button',{name:'Expand task view',exact:true}).click();
  await expect(gallery.getByRole('img',{name:'Mobile signup',exact:true})).toBeVisible();
  await gallery.getByLabel('Filter captures by device').selectOption('all');
  await gallery.getByRole('button',{name:'Mobile signup',exact:true}).press('ArrowLeft');
  await expect(gallery.getByRole('img',{name:'Newsletter signup',exact:true})).toBeVisible();
  const criterion = drawer.getByRole('region',{name:'Acceptance criteria'}).getByRole('checkbox').first();
  await expect(drawer.getByText('Verified by reviewer',{exact:true})).toBeVisible();
  await criterion.check();
  await drawer.getByLabel('Result revision').selectOption(original.result!.id);
  await expect(drawer.getByRole('region',{name:'Acceptance criteria'}).getByRole('checkbox').first()).not.toBeChecked();
  await drawer.getByLabel('Result revision').selectOption(revised.result!.id);
  await expect(criterion).toBeChecked();
  await win.evaluate(window=>window.setMinimumSize(680,700));
  for (const [width,height,columns] of [[1440,940,2],[680,700,1]]) {
    await win.evaluate((window,size)=>window.setSize(size.width,size.height),{width,height});
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(width);
    assert.equal(await drawer.locator('.review-workspace').evaluate(element=>getComputedStyle(element).gridTemplateColumns.split(' ').length),columns);
    await drawer.getByRole('tabpanel',{name:'Review',exact:true}).evaluate(element=>element.scrollTop=0);
    await expect(gallery.getByRole('img',{name:'Newsletter signup',exact:true})).toBeVisible();
    await page.screenshot({path:join(evidence,`review-${width}.png`)});
    assert.equal(await drawer.evaluate(element=>element.scrollWidth<=element.clientWidth),true);
  }
  await drawer.locator('.review-comparison > summary').click();
  await expect(drawer.locator('.review-comparison-grid').getByRole('img',{name:'Newsletter signup',exact:true})).toHaveCount(2);
  await drawer.locator('.review-comparison > summary').click();
  await drawer.locator('.review-history > summary').click();
  const feedback = drawer.locator('.review-history li details');
  await expect(feedback.locator('summary')).toContainText('Preserve the mobile evidence');
  await feedback.locator('summary').click();
  await expect(feedback.locator('p')).toHaveText('Preserve the mobile evidence and repeat the verification.');
  await drawer.locator('.review-history > summary').click();
  await compare.click();
  await drawer.getByRole('button',{name:'Enlarge Newsletter signup'}).click();
  await expect.poll(()=>app!.evaluate(({webContents})=>webContents.getAllWebContents().some(contents=>contents.getURL().startsWith('data:text/html')))).toBe(true);
  const imageInspection = await app.evaluate(async ({ webContents }) => {
    const contents = webContents.getAllWebContents().find(contents=>contents.getURL().startsWith('data:text/html'))!;
    return contents.executeJavaScript(`(() => {
      document.getElementById('actual').click();
      const image = document.getElementById('image');
      const actualWidth = image.getBoundingClientRect().width;
      document.getElementById('in').click();
      const viewport = document.getElementById('viewport');
      viewport.scrollLeft = viewport.scrollWidth;
      return { actualWidth, zoomedWidth: image.getBoundingClientRect().width, pan: viewport.scrollLeft, bridge: typeof window.bossbench };
    })()`);
  });
  assert.equal(imageInspection.actualWidth,1000);
  assert.equal(imageInspection.zoomedWidth,1250);
  assert.ok(imageInspection.pan>0);
  assert.equal(imageInspection.bridge,'undefined');
  const toggleFullscreen = () => app!.evaluate(async ({webContents}) => {
    const contents = webContents.getAllWebContents().find(item => item.getURL().startsWith('data:text/html'))!;
    await contents.executeJavaScript("document.getElementById('fullscreen').click()",true);
  });
  const fullscreen = () => app!.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().some(win => win.getTitle().includes('signup.png') && (process.platform === 'darwin' ? win.isSimpleFullScreen() : win.isFullScreen())));
  await toggleFullscreen();
  await expect.poll(fullscreen).toBe(true);
  await toggleFullscreen();
  await expect.poll(fullscreen).toBe(false);
  await drawer.getByRole('button',{name:'Open live preview',exact:true}).click();
  await expect.poll(()=>app!.evaluate(({webContents})=>webContents.getAllWebContents().some(contents=>/^http:\/\/127\.0\.0\.1:\d+\/index.html$/.test(contents.getURL())))).toBe(true);
  const preview = await app.evaluate(async ({webContents}) => {
    const contents = webContents.getAllWebContents().find(contents=>/^http:\/\/127\.0\.0\.1:\d+\/index.html$/.test(contents.getURL()))!;
    return contents.executeJavaScript(`(()=>{const input=document.querySelector('input[type="email"]');input.value='sample@example.com';input.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));return {bridge:typeof window.bossbench,text:document.body.innerText};})()`);
  });
  assert.equal(preview.bridge,'undefined'); assert.match(preview.text,/Thanks for subscribing/);
  await expect(page.getByRole('dialog',{name:'Live preview',exact:true})).toBeVisible();
  await page.getByLabel('Close live preview').click();
  await expect(drawer.locator('.changed-files')).toHaveCount(1);
  await drawer.locator('.changed-files > summary').click();
  await drawer.getByRole('button',{name:'View diff'}).first().click();
  await expect(drawer.locator('.review-diff')).toContainText('index.html');
  await expect(drawer.locator('.review-diff .hljs-name').first()).toBeVisible();
  await drawer.locator('.commit-preview > summary').click();
  await expect(drawer.locator('.commit-preview')).toContainText(revised.result!.sourceCommit);
  await drawer.locator('.changed-files').getByRole('button',{name:'Discuss with Boss'}).first().click();
  await expect(page.locator('.boss-review-context')).toContainText('index.html');
  await page.getByRole('button',{name:'Explain what changed',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Message Boss'})).toHaveValue('Explain what changed');
  await page.getByRole('button',{name:'Collapse Boss panel'}).click();
  await drawer.locator('.result-technical > summary').click();
  await expect(drawer.locator('.written-result')).toBeVisible();
  await drawer.getByRole('button',{name:'Approve & apply',exact:true}).click();
  await expect(drawer.getByRole('heading',{name:'Changes applied',exact:true})).toBeVisible({timeout:60000});
  await expect(drawer.locator('.integration-summary')).toContainText('integration checks passed');
  await win.evaluate(window => window.setSize(1440,940));
  await drawer.getByRole('tabpanel',{name:'Review',exact:true}).evaluate(panel => { panel.scrollTop = 0; });
  await page.screenshot({path:join(evidence,'completed-review.png')});
  await drawer.getByRole('button',{name:'Close',exact:true}).click();
  const snapshot = await page.evaluate(()=>window.bossbench!.snapshot());
  const withoutMedia = snapshot.projects[0]!.tasks.find(task=>task.description.includes('without review media'))!;
  await page.locator(`[data-task-id="${withoutMedia.id}"] .card-title`).click();
  await expect(drawer.getByText('No review preview was saved',{exact:true})).toBeVisible();
  await expect(drawer.getByRole('button',{name:'Prepare review',exact:true})).toBeEnabled();
  await page.screenshot({path:join(evidence,'missing-review.png')});
  await drawer.getByRole('button',{name:'Close',exact:true}).click();
  const written = snapshot.projects[0]!.tasks.find(task=>task.description.startsWith('Written'))!;
  await page.locator(`[data-task-id="${written.id}"] .card-title`).click();
  await expect(drawer.locator('.result-summary .written-result')).toBeVisible();
  await writeFile(join(evidence,'report.json'),JSON.stringify({status:'passed',directory,checks:['Captured screenshots, device filters and keyboard navigation','Responsive quick and expanded review','Point-specific feedback and agent annotations','Reviewer evidence and revision-specific checklist persistence','Embedded preview without desktop bridge access','Revision file diffs, commit details and contextual Boss drawer','Completion summary and integration checks after approval','Paired revision evidence and retained feedback text','Stale revision feedback rejected without changing the current result','Collapsed technical details','Actual-size zoom and scroll panning in the isolated image viewer','Task preview route and interactive signup','Missing review preparation action','Written deliverable visible']},null,2));
  console.log(JSON.stringify({status:'passed',evidence}));
} catch(error) {
  await app?.windows()[0]?.screenshot({path:join(evidence,'failure.png')}).catch(()=>undefined);
  throw error;
} finally { await runtime.shutdown(); await app?.close(); }
