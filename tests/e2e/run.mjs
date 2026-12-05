#!/usr/bin/env node
/**
 * Unified CLI runner for the Family Budget PWA E2E Testing Track (Tiers 1–4).
 *
 * Usage:
 *   node tests/e2e/run.mjs --all
 *   node tests/e2e/run.mjs --tier 1 [--tier 3]
 *   node tests/e2e/run.mjs --list
 *   node tests/e2e/run.mjs --self-check
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startStaticServer } from './helpers/static_server.mjs';
import { startMockRtdbServer } from './helpers/mock_rtdb_server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

export const SUITES = Object.freeze([
  {
    tier: 1,
    runner: 'node:test',
    file: 'tests/e2e/tier1_pwa_hygiene.test.mjs',
    description: 'Tier 1 — Crypto v1/v2 gzip, State v1->v2 CRDT, MQTT split-topic, Manifest/SW v2, Zero-PII & .gitignore',
  },
  {
    tier: 1,
    runner: 'pytest',
    file: 'tests/e2e/test_tier1_features.py',
    description: 'Tier 1 — Core Feature Coverage (T1-01..T1-09, T1-11 browser shortcut)',
  },
  {
    tier: 2,
    runner: 'node:test',
    file: 'tests/e2e/tier2_contracts_boundary.test.mjs',
    description: 'Tier 2 — Pure-module math & Curacao receipt parser boundary contracts',
  },
  {
    tier: 2,
    runner: 'pytest',
    file: 'tests/e2e/test_tier2_boundaries.py',
    description: 'Tier 2 — UI Boundary & Corner Cases (T2-01..T2-13)',
  },
  {
    tier: 3,
    runner: 'pytest',
    file: 'tests/e2e/test_tier3_combinations.py',
    description: 'Tier 3 — Cross-Feature Workflows & 2-Phone Live CRDT/Thumbnail Sync (T3-01..T3-06)',
  },
  {
    tier: 4,
    runner: 'pytest',
    file: 'tests/e2e/test_tier4_scenarios.py',
    description: 'Tier 4 — Real-World Daily Couple Scenarios & Offline Reload Persistence (T4-01..T4-04)',
  },
]);

function parseArgs(argv) {
  const opts = {
    all: false,
    list: false,
    selfCheck: false,
    tiers: new Set(),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all') {
      opts.all = true;
    } else if (arg === '--list') {
      opts.list = true;
    } else if (arg === '--self-check') {
      opts.selfCheck = true;
    } else if (arg === '--tier') {
      const next = argv[++i];
      if (!next || !/^[1-4]$/.test(next)) {
        throw new Error(`Invalid --tier value: ${next ?? '(missing)'}. Expected 1, 2, 3, or 4.`);
      }
      opts.tiers.add(Number(next));
    } else if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length);
      if (!/^[1-4]$/.test(val)) {
        throw new Error(`Invalid --tier value: ${val}. Expected 1, 2, 3, or 4.`);
      }
      opts.tiers.add(Number(val));
    } else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!opts.list && !opts.selfCheck && opts.tiers.size === 0) {
    opts.all = true;
  }
  return opts;
}

function printHelp() {
  console.log(`Family Budget PWA — E2E Test Runner

Usage:
  node tests/e2e/run.mjs --all
  node tests/e2e/run.mjs --tier <1|2|3|4> [--tier <1|2|3|4>]
  node tests/e2e/run.mjs --list
  node tests/e2e/run.mjs --self-check`);
}

function runProcess(cmd, args, { env = process.env, cwd = REPO_ROOT, capture = false } = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let stdout = '';
    let stderr = '';
    if (capture) {
      child.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString();
      });
    }
    child.on('error', (err) => {
      resolve({ code: 1, durationMs: Date.now() - start, stdout, stderr: `${stderr}\n${err.message}` });
    });
    child.on('close', (code) => {
      resolve({ code: code ?? 1, durationMs: Date.now() - start, stdout, stderr });
    });
  });
}

function httpRequest(target, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const onResponse = (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    };
    const req =
      typeof target === 'string'
        ? http.request(target, { method, headers }, onResponse)
        : http.request({ method, headers, ...target }, onResponse);
    req.on('error', reject);
    if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

async function runSelfCheck() {
  const results = [];
  const check = async (name, fn) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      results.push({ name, ok: true, ms: Date.now() - t0, detail: detail || 'ok' });
      console.log(`  [PASS] ${name}${detail ? ` (${detail})` : ''}`);
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t0, detail: err.message });
      console.error(`  [FAIL] ${name}: ${err.message}`);
    }
  };

  console.log('Running E2E Harness Self-Check...\n');

  // 1. Node >= 22
  await check('Node.js runtime >= 22', async () => {
    const major = Number(process.versions.node.split('.')[0]);
    if (major < 22) throw new Error(`Expected Node >= 22, got ${process.versions.node}`);
    return `v${process.versions.node}`;
  });

  // 2. Python 3.12 + pytest + Playwright + Pillow + Chrome 390x844
  await check('Python 3.12 + pytest + Playwright + Pillow + Chrome (390x844)', async () => {
    const pyScript = `
import sys, json, pytest, PIL
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    pg = ctx.new_page()
    pg.set_content('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>ok</body></html>')
    vw = pg.evaluate("() => [window.innerWidth, window.innerHeight]")
    ctx.close()
    b.close()
print(json.dumps({"py": sys.version.split()[0], "pytest": pytest.__version__, "pillow": PIL.__version__, "viewport": vw}))
`;
    const res = await runProcess('python3', ['-c', pyScript], { capture: true });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || res.stdout.trim() || 'Python/Playwright check failed');
    }
    const info = JSON.parse(res.stdout.trim());
    if (info.viewport[0] !== 390 || info.viewport[1] !== 844) {
      throw new Error(`Unexpected viewport: ${JSON.stringify(info.viewport)}`);
    }
    return `Python ${info.py}, pytest ${info.pytest}, Pillow ${info.pillow}, Chrome ${info.viewport.join('x')}`;
  });

  // 3. Static server MIME types + traversal 403
  await check('static_server.mjs MIME types & path traversal 403', async () => {
    const srv = await startStaticServer(REPO_ROOT);
    try {
      const checks = [
        ['/', 'text/html'],
        ['/index.html', 'text/html'],
        ['/manifest.json', 'application/json'],
        ['/sw.js', 'application/javascript'],
        ['/styles.css', 'text/css'],
        ['/icon.svg', 'image/svg+xml'],
        ['/js/app.js', 'application/javascript'],
      ];
      for (const [reqPath, expectedMime] of checks) {
        const resp = await httpRequest(`${srv.url}${reqPath}`);
        if (resp.status !== 200) {
          throw new Error(`GET ${reqPath} returned ${resp.status}`);
        }
        const ct = String(resp.headers['content-type'] || '');
        if (!ct.includes(expectedMime)) {
          throw new Error(`GET ${reqPath} Content-Type ${ct} missing ${expectedMime}`);
        }
      }
      const traversal = await httpRequest(
        { hostname: '127.0.0.1', port: srv.port, path: '/../etc/passwd' }
      );
      if (traversal.status !== 403) {
        throw new Error(`Traversal request expected 403, got ${traversal.status}`);
      }
      const encodedTraversal = await httpRequest(
        { hostname: '127.0.0.1', port: srv.port, path: '/%2e%2e/etc/passwd' }
      );
      if (encodedTraversal.status !== 403) {
        throw new Error(`Encoded traversal request expected 403, got ${encodedTraversal.status}`);
      }
      return `7 assets OK, traversal 403`;
    } finally {
      await srv.close();
    }
  });

  // 4. Mock RTDB server CORS + SSE event: put/patch + PUT/PATCH fanout + /img/ round-trip
  await check('mock_rtdb_server.mjs CORS, SSE put/patch fanout & /img/ round-trip', async () => {
    const rtdb = await startMockRtdbServer();
    try {
      const opt = await httpRequest(`${rtdb.url}/family_budget/selfcheck.json`, { method: 'OPTIONS' });
      if (opt.status !== 204 || opt.headers['access-control-allow-origin'] !== '*') {
        throw new Error(`OPTIONS CORS failed: status=${opt.status}`);
      }

      // Open SSE subscriber and verify initial put + live PUT fanout + live PATCH fanout
      const sseFrames = [];
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('SSE put/patch fanout timed out')), 5000);
        const req = http.request(
          `${rtdb.url}/family_budget/selfcheck.json`,
          { method: 'GET', headers: { Accept: 'text/event-stream' } },
          (res) => {
            if (res.statusCode !== 200) {
              clearTimeout(timeout);
              reject(new Error(`SSE status ${res.statusCode}`));
              return;
            }
            let buf = '';
            let putSent = false;
            let patchSent = false;
            res.on('data', async (chunk) => {
              try {
                buf += chunk.toString('utf8');
                if (buf.includes('event: put') && !putSent) {
                  putSent = true;
                  sseFrames.push('initial');
                  const putRes = await httpRequest(`${rtdb.url}/family_budget/selfcheck.json`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ payload: 'v2:test-cipher', updatedAt: 12345, keepField: 'preserved' }),
                  });
                  if (putRes.status !== 200) {
                    throw new Error(`PUT returned ${putRes.status}`);
                  }
                }
                if (buf.includes('v2:test-cipher') && !patchSent) {
                  patchSent = true;
                  sseFrames.push('put-fanout');
                  const patchRes = await httpRequest(`${rtdb.url}/family_budget/selfcheck.json`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ payload: 'v2:patched-cipher', updatedAt: 12346 }),
                  });
                  if (patchRes.status !== 200) {
                    throw new Error(`PATCH returned ${patchRes.status}`);
                  }
                }
                if (buf.includes('event: patch') && buf.includes('v2:patched-cipher')) {
                  sseFrames.push('patch-fanout');
                  clearTimeout(timeout);
                  req.destroy();
                  resolve();
                }
              } catch (err) {
                clearTimeout(timeout);
                req.destroy();
                reject(err);
              }
            });
          }
        );
        req.on('error', (err) => {
          if (sseFrames.includes('patch-fanout')) return;
          clearTimeout(timeout);
          reject(err);
        });
        req.end();
      });

      // Verify /img/:receiptId.json PUT -> GET round-trip + inspect endpoint
      const imgPut = await httpRequest(`${rtdb.url}/family_budget/selfcheck/img/rcpt_1.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: 'v2:thumb-cipher', bytes: 1234 }),
      });
      if (imgPut.status !== 200) throw new Error(`IMG PUT returned ${imgPut.status}`);

      const imgGet = await httpRequest(`${rtdb.url}/family_budget/selfcheck/img/rcpt_1.json`);
      const imgData = JSON.parse(imgGet.body);
      if (!imgData || imgData.payload !== 'v2:thumb-cipher') {
        throw new Error(`IMG GET mismatch: ${imgGet.body}`);
      }

      const inspect = await httpRequest(`${rtdb.url}/__inspect/state/selfcheck`);
      const inspectJson = JSON.parse(inspect.body);
      if (
        !inspectJson.exists ||
        inspectJson.state?.payload !== 'v2:patched-cipher' ||
        inspectJson.state?.updatedAt !== 12346 ||
        inspectJson.state?.keepField !== 'preserved'
      ) {
        throw new Error(`Inspect state mismatch after PATCH: ${inspect.body}`);
      }
      return `CORS 204, SSE put+patch fanout, PATCH merge, /img/ & /__inspect/ OK`;
    } finally {
      await rtdb.close();
    }
  });

  // 5. curacao_receipts.json schema & zero-PII check
  await check('fixtures/curacao_receipts.json schema & zero-PII check', async () => {
    const raw = await fs.readFile(path.join(__dirname, 'fixtures/curacao_receipts.json'), 'utf8');
    const data = JSON.parse(raw);
    if (!Array.isArray(data.receipts) || data.receipts.length < 10) {
      throw new Error(`Expected >= 10 receipts, got ${data.receipts?.length}`);
    }
    for (const r of data.receipts) {
      if (!r.id || !r.rawText || !r.expected || typeof r.expected.total !== 'number') {
        throw new Error(`Invalid receipt entry schema: ${JSON.stringify(r.id)}`);
      }
    }
    return `${data.receipts.length} synthetic receipts valid`;
  });

  // 6. generate_images.py --verify
  await check('fixtures/generate_images.py --verify (normal + oversized >1.2MB)', async () => {
    const res = await runProcess('python3', [path.join(__dirname, 'fixtures/generate_images.py'), '--verify'], {
      capture: true,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || res.stdout.trim() || 'generate_images.py --verify failed');
    }
    const info = JSON.parse(res.stdout.trim());
    return `oversized=${(info.sizes.oversized_jpg / 1024 / 1024).toFixed(2)} MB (${info.oversized_dims.join('x')})`;
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSelf-check summary: ${results.length - failed.length}/${results.length} passed.`);
  return failed.length === 0 ? 0 : 1;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  if (opts.list) {
    console.log('Registered E2E Suites:\n');
    for (const s of SUITES) {
      console.log(`  Tier ${s.tier} | ${s.runner.padEnd(9)} | ${s.file}`);
      console.log(`         ${s.description}`);
    }
    process.exit(0);
  }

  if (opts.selfCheck) {
    const code = await runSelfCheck();
    process.exit(code);
  }

  const selected = opts.all ? [...SUITES] : SUITES.filter((s) => opts.tiers.has(s.tier));
  if (selected.length === 0) {
    console.error('No suites matched selection.');
    process.exit(1);
  }

  const staticSrv = await startStaticServer(REPO_ROOT);
  const rtdbSrv = await startMockRtdbServer();

  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    await Promise.allSettled([staticSrv.close(), rtdbSrv.close()]);
  };

  const onSignal = async (sig) => {
    console.error(`\nReceived ${sig}, shutting down E2E servers...`);
    await cleanup();
    process.exit(130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const childEnv = {
    ...process.env,
    E2E_BASE_URL: staticSrv.url,
    E2E_RTDB_URL: rtdbSrv.url,
    E2E_REPO_ROOT: REPO_ROOT,
  };

  const summary = [];
  try {
    console.log(`E2E Static Server : ${staticSrv.url}`);
    console.log(`E2E Mock RTDB     : ${rtdbSrv.url}`);
    console.log(`Running ${selected.length} suite(s)...\n`);

    for (const suite of selected) {
      console.log(`=== [Tier ${suite.tier}] ${suite.file} (${suite.runner}) ===`);
      const res =
        suite.runner === 'node:test'
          ? await runProcess('node', ['--test', suite.file], { env: childEnv })
          : await runProcess('python3', ['-m', 'pytest', '-v', suite.file], { env: childEnv });

      summary.push({
        tier: suite.tier,
        file: suite.file,
        runner: suite.runner,
        passed: res.code === 0,
        durationMs: res.durationMs,
      });
      console.log('');
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }

  console.log('================ E2E Summary ================');
  let failures = 0;
  for (const row of summary) {
    const status = row.passed ? 'PASS' : 'FAIL';
    if (!row.passed) failures += 1;
    console.log(
      `  [${status}] Tier ${row.tier} | ${row.runner.padEnd(9)} | ${row.file.padEnd(42)} | ${(row.durationMs / 1000).toFixed(2)}s`
    );
  }
  console.log('=============================================');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
