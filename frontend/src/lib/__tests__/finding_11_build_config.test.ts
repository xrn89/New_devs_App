/**
 * Finding §11 has three independent causes: (1) getApiBase() has no
 * fallback (covered in finding_11_api_base.test.ts), (2) VITE_BACKEND_URL
 * never reaches the Vite build, and (3) nginx masks a wrong/missing API
 * route with a 200 HTML response instead of a 404.
 *
 * (2) and (3) cannot be exercised by importing frontend code at runtime -
 * they are properties of the Docker build and the nginx config file. So we
 * read the files from disk and assert on their content directly.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const frontendRoot = path.resolve(__dirname, '../../..');
const repoRoot = path.resolve(__dirname, '../../../..');

const dockerfile = readFileSync(path.join(frontendRoot, 'Dockerfile'), 'utf-8');
const composeFile = readFileSync(path.join(repoRoot, 'docker-compose.yml'), 'utf-8');
const nginxConf = readFileSync(path.join(frontendRoot, 'nginx.conf'), 'utf-8');

describe('finding 11: the Vite build arg actually reaches the build (cause 2)', () => {
  it('Dockerfile declares an ARG for VITE_BACKEND_URL', () => {
    expect(dockerfile).toMatch(/^\s*ARG\s+VITE_BACKEND_URL\s*$/m);
  });

  it('Dockerfile declares an ENV for VITE_BACKEND_URL so the ARG is visible to `npm run build`', () => {
    expect(dockerfile).toMatch(/^\s*ENV\s+VITE_BACKEND_URL[=\s]/m);
  });

  it('the ARG/ENV declarations precede `npm run build`, not follow it', () => {
    const argIndex = dockerfile.search(/ARG\s+VITE_BACKEND_URL/);
    const envIndex = dockerfile.search(/ENV\s+VITE_BACKEND_URL/);
    const buildIndex = dockerfile.search(/RUN\s+npm run build/);

    expect(argIndex).toBeGreaterThan(-1);
    expect(envIndex).toBeGreaterThan(-1);
    expect(buildIndex).toBeGreaterThan(-1);
    expect(argIndex).toBeLessThan(buildIndex);
    expect(envIndex).toBeLessThan(buildIndex);
  });

  it('docker-compose.yml passes VITE_BACKEND_URL to the frontend service under build.args', () => {
    const frontendServiceMatch = composeFile.match(
      /frontend:\n([\s\S]*?)\n {2}\S+:\n/
    );
    expect(frontendServiceMatch).not.toBeNull();
    const frontendBlock = frontendServiceMatch![1];

    expect(frontendBlock).toMatch(/build:/);
    expect(frontendBlock).toMatch(/args:/);
    expect(frontendBlock).toMatch(/VITE_BACKEND_URL/);
  });

  it('docker-compose.yml no longer sets VITE_BACKEND_URL/VITE_API_URL as a useless runtime environment entry on the frontend service', () => {
    const frontendServiceMatch = composeFile.match(
      /frontend:\n([\s\S]*?)\n {2}\S+:\n/
    );
    expect(frontendServiceMatch).not.toBeNull();
    const frontendBlock = frontendServiceMatch![1];

    // A runtime `environment:` entry on the nginx container cannot affect an
    // already-built static bundle - Vite only inlines values seen at build
    // time. Any VITE_* value here would be dead configuration.
    const nonCommentLines = frontendBlock
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(nonCommentLines).not.toMatch(/environment:/);
  });

  it('docker-compose.yml no longer declares the obsolete top-level `version:` key', () => {
    expect(composeFile).not.toMatch(/^version:/m);
  });
});

describe('finding 11: nginx no longer masks missing API routes with a 200 SPA fallback (cause 3)', () => {
  it('nginx.conf has a location block for /api/ separate from the SPA catch-all', () => {
    expect(nginxConf).toMatch(/location\s+\/api\//);
  });

  it('the /api/ location proxies to the backend rather than falling through to try_files/index.html', () => {
    const apiBlockMatch = nginxConf.match(/location\s+\/api\/\s*\{([\s\S]*?)\n\s*\}/);
    expect(apiBlockMatch).not.toBeNull();
    const apiBlock = apiBlockMatch![1];

    expect(apiBlock).toMatch(/proxy_pass/);
    expect(apiBlock).not.toMatch(/try_files/);
  });

  it('the /api/ location is defined before the generic SPA location so it takes precedence', () => {
    const apiIndex = nginxConf.search(/location\s+\/api\//);
    const spaIndex = nginxConf.search(/location\s+\/\s*\{/);

    expect(apiIndex).toBeGreaterThan(-1);
    expect(spaIndex).toBeGreaterThan(-1);
    expect(apiIndex).toBeLessThan(spaIndex);
  });
});
