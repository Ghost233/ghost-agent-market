import { run, cliSignal } from './managed-process.mjs';
const signal = cliSignal();
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import util from 'node:util';

const accountVariable = 'PR_REVIEW_CF_ACCOUNT_ID';
const tokenVariable = 'PR_REVIEW_CF_API_TOKEN';
const credentialsFile = join(homedir(), '.config', 'pr-review-diagrams', 'cloudflare-pages.env');

async function readLocalCredentials() {
  let contents;
  try {
    contents = await readFile(credentialsFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  if (typeof util.parseEnv !== 'function') {
    throw new Error('读取 cloudflare-pages.env 需要 Node.js 20.12 或更新版本。');
  }
  return util.parseEnv(contents);
}

async function main([action, ...args]) {
  if (action === '--skip' && args.length === 0) {
    console.log(JSON.stringify({ status: 'skipped' }));
    return 0;
  }

  const [html, project, branch] = args;
  const check = action === '--check' && args.length === 0;
  const deploy =
    action === 'deploy' &&
    args.length === 3 &&
    extname(html).toLowerCase() === '.html' &&
    project.trim() &&
    branch.trim();
  if (!check && !deploy) {
    console.error(
      '用法：node pages-preview.mjs --check | --skip | deploy <审查图.html> <Pages 项目名> <预览分支>',
    );
    return 1;
  }

  let account = process.env[accountVariable]?.trim();
  let token = process.env[tokenVariable]?.trim();
  if (!account || !token) {
    const local = await readLocalCredentials();
    account ||= local[accountVariable]?.trim();
    token ||= local[tokenVariable]?.trim();
  }
  const missing = [];
  if (!account) missing.push(accountVariable);
  if (!token) missing.push(tokenVariable);
  if (missing.length > 0) {
    console.log(JSON.stringify({ status: 'missing_credentials', missing }));
    return 2;
  }
  if (check) {
    console.log(JSON.stringify({ status: 'ready' }));
    return 0;
  }

  const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token };
  for (const name of [
    accountVariable,
    tokenVariable,
    'CLOUDFLARE_API_KEY',
    'CLOUDFLARE_EMAIL',
    'CF_ACCOUNT_ID',
    'CF_API_TOKEN',
    'CF_API_KEY',
    'CF_EMAIL',
  ]) {
    delete env[name];
  }

  const stage = await mkdtemp(join(tmpdir(), 'pr-review-pages-'));
  try {
    await copyFile(html, join(stage, 'index.html'));
    await run('wrangler', ['pages', 'deploy', '.', `--project-name=${project}`, `--branch=${branch}`], {
      cwd: stage,
      env,
      inherit: true,
      signal,
      timeout: 175000,
    });
    return 0;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
