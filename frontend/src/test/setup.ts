import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// Every test starts from a clean browser: no leaked session, no leaked cache.
// Several findings (§8, §12) are about state that survives when it should not,
// so leakage between tests would hide exactly what we are pinning.
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
