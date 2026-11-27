import { BossbenchRuntime } from '../../../packages/runtime/src/index';
import { validateCommand } from './security';

const port = process.parentPort;
if (!port) throw new Error('Bossbench runtime must be started by the desktop host.');
const dataDirectory = process.argv[2];
if (!dataDirectory) throw new Error('Missing runtime data directory.');
const runtime = new BossbenchRuntime({
  dataDirectory,
  onJobsActiveChange: active => port.postMessage({ type: 'jobs-active', active }),
});
const initialized = runtime.initialize();
runtime.subscribe(snapshot => port.postMessage({ type: 'snapshot', snapshot }));

port.on('message', async event => {
  const request = event.data as { id: string; method: string; args?: any[] };
  if (!request || typeof request.id !== 'string') return;
  try {
    await initialized;
    let result: unknown;
    switch (request.method) {
      case 'snapshot': result = await runtime.snapshot(); break;
      case 'command': {
        const command = request.args?.[0];
        validateCommand(command);
        result = await runtime.command(command);
        break;
      }
      case 'getPreviewUrl': result = await runtime.getPreviewUrl(request.args?.[0], request.args?.[1], request.args?.[2]); break;
      case 'exportProject': result = await runtime.exportProject(request.args?.[0], request.args?.[1]); break;
      case 'importProject': result = await runtime.importProject(request.args?.[0], request.args?.[1]); break;
      case 'readArtifact': result = await runtime.readArtifact(request.args?.[0], request.args?.[1], request.args?.[2], request.args?.[3]); break;
      case 'findProjectFiles': result = await runtime.findProjectFiles(request.args?.[0], request.args?.[1]); break;
      case 'resultDiff': result = await runtime.resultDiff(request.args?.[0], request.args?.[1], request.args?.[2], request.args?.[3]); break;
      case 'resultFiles': result = await runtime.resultFiles(request.args?.[0], request.args?.[1], request.args?.[2]); break;
      case 'shutdown': result = await runtime.shutdown(); break;
      default: throw new Error('Unknown runtime operation.');
    }
    port.postMessage({ type: 'reply', id: request.id, result });
  } catch (error) {
    port.postMessage({ type: 'reply', id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
});
initialized.catch(error => port.postMessage({ type: 'startup-error', error: String(error) }));
