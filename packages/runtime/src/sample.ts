import { mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
export async function createSampleRepository(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}/index.html`, `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fieldnotes</title><style>body{font-family:system-ui;margin:0;background:#f8f7f2;color:#182b27}main{max-width:760px;margin:12vh auto;padding:32px}h1{font-size:64px;letter-spacing:-3px;line-height:1.05}p{line-height:1.6;max-width:540px}.eyebrow{color:#54796e;font-size:13px;text-transform:uppercase;letter-spacing:2px}input,button{font:inherit;padding:12px;border:1px solid #cad6d0;border-radius:8px}button{background:#235c4a;color:white;cursor:pointer}section{margin-top:40px}</style></head><body><main><p class="eyebrow">Fieldnotes · A small sample project</p><h1>Good ideas deserve<br>room to grow.</h1><p>A simple place for thoughtful updates. This is a disposable Bossbench sample repository; use it to try an agent task and inspect the result.</p></main></body></html>\n`);
  await writeFile(`${directory}/server.mjs`, `import http from 'node:http';\nimport {readFile} from 'node:fs/promises';\nconst server=http.createServer(async(req,res)=>{if(req.url!=='/'&&req.url!=='/index.html'){res.writeHead(404);res.end('Not found');return}try{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(await readFile(new URL('./index.html',import.meta.url)))}catch{res.writeHead(500);res.end('Preview unavailable')}});\nserver.listen(Number(process.env.PORT||4173),'127.0.0.1');\n`);
  await writeFile(`${directory}/verify.mjs`, `import {readFile} from 'node:fs/promises';\nimport assert from 'node:assert/strict';\nconst html=await readFile(new URL('./index.html',import.meta.url),'utf8');\nassert.match(html,/<!doctype html>/i);assert.match(html,/<title>[^<]+<\\/title>/i);assert.match(html,/<main[ >]/);\nconsole.log('PASS: HTML document, title and main landmark');\n`);
  await writeFile(`${directory}/README.md`, '# Fieldnotes sample\n\nRun `node server.mjs` and check with `node verify.mjs`. No dependencies required.\n');
  await exec('git', ['init', '-b', 'main', directory]);
  await exec('git', ['-C', directory, 'add', 'index.html', 'server.mjs', 'verify.mjs', 'README.md']);
  await exec('git', ['-C', directory, '-c', 'user.name=Bossbench Sample', '-c', 'user.email=sample@bossbench.local', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Create sample landing page']);
}
