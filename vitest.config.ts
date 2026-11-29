import { configDefaults, defineConfig } from 'vitest/config';

const unitTests = [
  'apps/desktop/src/security.test.ts',
  'apps/desktop/src/releases.test.ts',
  'packages/domain/**/*.test.ts',
  'packages/ui/**/*.test.ts',
  'packages/runtime/src/{activity,scheduler,review,planning}.test.ts',
  'packages/providers/test/fake-chat.test.ts',
];

export default defineConfig({
  test: {
    testTimeout: 30000,
    hookTimeout: 30000,
    // More concurrent Git/process fixtures can push recovery tests past their deadlines.
    maxWorkers: 2,
    projects: [
      { test: { name: 'unit', include: unitTests } },
      // New tests stay in the full suite even before they are classified as unit tests.
      { test: {
        name: 'integration',
        include: ['apps/**/*.test.ts', 'packages/**/*.test.ts', 'tests/**/*.test.ts'],
        exclude: [...configDefaults.exclude, ...unitTests],
      } },
    ],
  },
});
