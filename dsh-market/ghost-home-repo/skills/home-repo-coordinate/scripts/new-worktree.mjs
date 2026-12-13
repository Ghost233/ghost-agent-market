import { mkdir, writeFile, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cliSignal, run } from './managed-process.mjs';

const signal = cliSignal(175000);
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { root: { type: 'string' }, 'local-only': { type: 'boolean' } },
  });
  const [repo, issue, slug, branch] = positionals;
  if (!repo || !issue || !slug || positionals.length > 4)
    throw new Error('new-worktree.sh <repo> <issue|-> <slug> [branch] [--root <home>]');
  for (const part of [repo, issue, slug]) {
    if (['.', '..'].includes(part) || part.includes('/')) throw new Error('invalid path component');
  }
  const root = resolve(
    values.root || (await run('git', ['rev-parse', '--show-toplevel'], { signal })).stdout.trim(),
  );
  const src = join(root, repo);
  await lstat(join(src, '.git'));
  const task = issue === '-';
  const id = task ? slug : `${issue}-${slug}`;
  const ref = branch || `${task ? 'task' : 'issue'}/${id}`;
  const dir = join(root, 'worktrees', repo, id);
  const ctx = join(root, 'worktrees', '_ctx', `${repo}-${id}.md`);
  const git = (args) => run('git', args, { cwd: src, signal, timeout: 120000 });
  if (
    await lstat(dir).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    })
  )
    throw new Error(`worktree 已存在: ${dir}`);
  let body = '';
  if (!task && !values['local-only']) {
    const result = await run('gh', ['issue', 'view', issue, '--json', 'title,body'], { cwd: src, signal });
    const data = JSON.parse(result.stdout);
    body = `${data.title}\n\n${data.body}`;
  }
  await mkdir(join(root, 'worktrees', '_ctx'), { recursive: true });
  await mkdir(join(root, 'worktrees', repo), { recursive: true });
  await git(['worktree', 'add', '-b', ref, '--', dir]);
  const text = [
    `# ${repo} ${task ? '内联任务' : '#' + issue}`,
    `worktree: ${dir}`,
    `branch: ${ref}`,
    `main checkout（只读）: ${src}`,
    '只在自己的 worktree 内写入，跨仓库需求报告 lead。',
    '验证分支后执行，完成后回报 workdir、改动、验收结果和未决项。',
    body,
  ].join('\n');
  await writeFile(ctx, text, { mode: 0o600, signal });
  console.log(text);
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 2;
});
