import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Blocks real network access, so the suite provably runs offline.
    setupFiles: ['test/setup/no-network.ts'],
  },
});
