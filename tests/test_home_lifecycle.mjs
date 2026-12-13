import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from '../dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts/managed-process.mjs';
const root = fs.mkdtempSync(join(tmpdir(), 'managed-lifecycle-'));
const original = fs.watch;
const handles = new Set();
fs.watch = (...args) => {
  const w = original(...args);
  handles.add(w);
  w.once('close', () => handles.delete(w));
  return w;
};
syncBuiltinESMExports();
const { apply } = await import('../dsh-market/ghost-home-repo/index.mjs');
function setup() {
  const ac = new AbortController();
  let provider;
  apply({
    skills: {
      registerProvider(f) {
        provider = f({ signal: ac.signal, invalidate() {} });
      },
    },
  });
  return { ac, provider };
}
try {
  for (let i = 0; i < 48; i++) fs.mkdirSync(join(root, String(i)));
  await delay(450);
  const { ac, provider } = setup();
  for (let i = 0; i < 48; i++) await provider.list({ cwd: join(root, String(i)) });
  await delay(450);
  assert.ok(handles.size <= 32, `retained ${handles.size}`);
  ac.abort();
  await delay(50);
  assert.equal(handles.size, 0);
  const race = setup();
  const listing = race.provider.list({ cwd: root });
  race.ac.abort();
  await listing;
  await delay(50);
  assert.equal(handles.size, 0);
  for (const abort of [false, true]) {
    const marker = join(root, String(abort) + '.pid');
    const childCode =
      "process.on('SIGTERM',()=>{}); require('node:fs').writeFileSync(process.argv[1],String(process.pid)); setTimeout(()=>{},5000);";
    const code = `require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(childCode)},process.argv[1]],{stdio:"ignore"});`;
    const controller = new AbortController();
    const check = assert.rejects(
      run(process.execPath, ['-e', code, marker], {
        timeout: abort ? 3000 : 800,
        signal: controller.signal,
        grace: 100,
      }),
      abort ? /abort/i : /timeout/,
    );
    for (let i = 0; i < 65 && !fs.existsSync(marker); i++) await delay(10);
    if (abort) controller.abort();
    await check;
    const pid = Number(fs.readFileSync(marker, 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  }
  await assert.rejects(
    run(process.execPath, ['-e', "process.stdout.write('x'.repeat(8192))"], { maxBuffer: 64 }),
    /output exceeds/,
  );
  const bin = join(root, 'tools');
  fs.mkdirSync(bin);
  const pidFile = join(root, 'git.pid');
  fs.mkdirSync(join(root, 'repo', '.git'), { recursive: true });
  fs.writeFileSync(
    join(bin, 'git'),
    [
      '#!/usr/bin/env node',
      "process.on('SIGTERM',()=>{});",
      "require('node:fs').writeFileSync(process.env.TEST_PID,String(process.pid));",
      'setTimeout(()=>{},5000);',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  const ctrl = new AbortController();
  const cli = join(
    process.cwd(),
    'dsh-market/ghost-home-repo/skills/home-repo-coordinate/scripts/verify-boundaries.mjs',
  );
  const args = [cli, 'snapshot', '--root', root];
  const pending = assert.rejects(
    run(process.execPath, args, {
      env: { ...process.env, PATH: bin + ':' + process.env.PATH, TEST_PID: pidFile },
      signal: ctrl.signal,
      grace: 3000,
    }),
    /abort/i,
  );
  for (let i = 0; i < 150 && !fs.existsSync(pidFile); i++) await delay(10);
  try {
    assert.ok(fs.existsSync(pidFile));
    await assert.rejects(run(process.execPath, args), /busy/);
  } finally {
    ctrl.abort();
    await pending;
  }
  assert.throws(() => process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 0), { code: 'ESRCH' });
  assert.ok(!fs.existsSync(join(root, 'worktrees', '_ctx', 'verify.lock')));
  console.log('PASS bounded watchers, late abort, timeout, cancellation, stubborn descendant, output limit');
} finally {
  for (const w of handles) w.close();
  fs.watch = original;
  syncBuiltinESMExports();
  fs.rmSync(root, { recursive: true, force: true });
}
