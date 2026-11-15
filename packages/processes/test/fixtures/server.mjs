import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
const port = Number(process.env.PORT);
if (process.argv.includes('--expected-port') && Number(process.argv[process.argv.indexOf('--expected-port')+1]) !== port) throw new Error('Preview port argument was not substituted.');
if (process.argv.includes('--fail')) { console.error('Intentional startup failure'); process.exit(12); }
if (process.argv.includes('--ignore-term')) process.on('SIGTERM', () => {});
let descendant;
if (process.argv.includes('--child')) descendant = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: 'inherit' });
if (process.argv.includes('--contention') && process.env.BOSSBENCH_PREVIEW_ATTEMPT === '1') {
  const blocker = createServer();
  blocker.listen(port, '127.0.0.1', () => {
    const rejected = createServer();
    rejected.on('error', error => { console.error(error.code); blocker.close(() => process.exit(1)); });
    rejected.listen(port, '127.0.0.1');
  });
} else {
  const server = createServer((_request, response) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ pid: process.pid, descendant: descendant?.pid, run: process.env.BOSSBENCH_RUN_ID, data: process.env.BOSSBENCH_RUN_DATA_DIR })); });
  server.on('error', error => { console.error(error.code); process.exit(1); });
  server.listen(port, process.env.HOST);
}
