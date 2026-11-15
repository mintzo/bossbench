// Opt-in, no inference: prove the configured-check path can launch real Chrome.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { ProcessResources } from '../packages/processes/src/index.js';

if (process.argv.includes('--check')) {
  const origin=process.env.BOSSBENCH_PREVIEW_URL!;
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const browser=await chromium.launchPersistentContext(join(process.env.BOSSBENCH_RUN_BROWSER_DIR!,'smoke'),{
    headless:true,
    // Keep Chromium's own sandbox enabled; only the agent command sandbox is absent.
    chromiumSandbox:true,
    ...(process.env.BOSSBENCH_SMOKE_BROWSER_EXECUTABLE ? {executablePath:process.env.BOSSBENCH_SMOKE_BROWSER_EXECUTABLE} : {}),
  });
  try {
    await browser.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    const page=await browser.newPage();await page.goto(origin);
    const result=JSON.parse(await page.locator('body').innerText());
    assert.equal(result.run,process.env.BOSSBENCH_RUN_ID);
    await page.setContent('<button onclick="this.textContent=\'Verified\'">Check browser</button>');
    await page.getByRole('button',{name:'Check browser'}).click();
    assert.equal(await page.getByRole('button').innerText(),'Verified');
    console.log(JSON.stringify({browser:browser.browser()?.version(),navigation:'passed',interaction:'passed',profile:'isolated'}));
  } finally {await browser.close();}
} else {
  const root=await mkdtemp('/private/tmp/bossbench-browser-runtime-');
  const manager=new ProcessResources({directory:root});
  try {
    await manager.initialize();const lease=await manager.allocate({projectId:'probe',taskId:'browser',attemptId:'smoke'});
    const preview=await manager.startPreview({key:'browser-smoke',lease,cwd:resolve('.'),command:{command:'node',args:[fileURLToPath(new URL('../packages/processes/test/fixtures/server.mjs',import.meta.url))]}});
    const output=await manager.run({lease,cwd:resolve('.'),command:{command:'node',args:['--import','tsx',fileURLToPath(import.meta.url),'--check']},env:{BOSSBENCH_PREVIEW_URL:preview.url},timeoutMs:30_000});
    console.log(output.trim());
    await manager.stopPreview(preview.key);
    await assert.rejects(fetch(preview.url));
    assert.throws(()=>process.kill(preview.pid,0));
    console.log('Preview process and browser command stopped; no project or task was changed.');
  } finally {await manager.shutdown();await rm(root,{recursive:true,force:true});}
}
