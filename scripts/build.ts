import { build } from 'esbuild';
import { build as buildUI } from 'vite';
await build({ entryPoints: ['apps/desktop/src/main.ts', 'apps/desktop/src/preload.ts', 'apps/desktop/src/runtime-host.ts'], outdir: 'dist/desktop', outExtension: { '.js': '.cjs' }, platform: 'node', format: 'cjs', bundle: true, external: ['electron', '@anthropic-ai/claude-agent-sdk'], sourcemap: true, target: 'node22' });
await buildUI();
