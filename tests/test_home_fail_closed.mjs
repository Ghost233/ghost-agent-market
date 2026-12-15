import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const root = mkdtempSync(join(tmpdir(), 'home-errors-'));
const skills = resolve('dsh-market/ghost-home-repo/skills');
const env = { ...process.env, PATH: root + ':' + process.env.PATH };
try {
  mkdirSync(join(root, 'repo', '.git'), { recursive: true });
  writeFileSync(
    join(root, 'git'),
    [
      '#!/bin/sh',
      'case "$3" in',
      '  config|remote) if [ "$FAIL_GIT" = 1 ]; then exit 128; fi; echo https://github.com/example/repo.git;;',
      '  rev-parse) echo fake;;',
      '  *) exit 128;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  writeFileSync(join(root, 'gh'), '#!/bin/sh\necho \'{"state":"CLOSED"}\'\n', { mode: 0o700 });
  const args = ['--root', root, '--issues', 'repo#5', '--json'];
  const cli = (file, ...options) =>
    spawnSync(process.execPath, [join(skills, file), ...options], { encoding: 'utf8', env, timeout: 5000 });
  env.FAIL_GIT = '1';
  const failed = cli('home-repo-wrap-up/scripts/wrap-up.mjs', ...args);
  delete env.FAIL_GIT;
  assert.match(failed.stderr, /git 128/);
  assert.notEqual(failed.status, 0);
  const report = join(root, 'report.json');
  writeFileSync(report, failed.stdout);
  assert.equal(cli('home-repo-cleanup-worktrees/scripts/check-gates.mjs', report).status, 2);
  writeFileSync(join(root, 'gh'), '#!/bin/sh\necho offline >&2\nexit 1\n');
  const audit = cli('home-repo-issue-audit/scripts/audit-issues.mjs', ...args);
  assert.equal(audit.status, 1);
  assert.equal(JSON.parse(audit.stdout).results[0].code, 'QUERY-FAILED');
  console.log('PASS failed Git and offline issue lookup block delivery');
} finally {
  rmSync(root, { recursive: true, force: true });
}
