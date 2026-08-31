import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// Deliberately separate from vite.config.ts: the app build carries plugins and
// env handling that the unit suite neither needs nor should depend on.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    // Vite inlines import.meta.env at build time. Tests that pin §11 must be
    // able to vary it, so nothing is hardcoded here - use vi.stubEnv().
    env: {},
    restoreMocks: true,
    clearMocks: true,
  },
});
