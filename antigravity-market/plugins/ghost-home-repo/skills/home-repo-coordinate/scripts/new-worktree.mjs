import { parseArgs } from 'node:util';
import { cliSignal, run } from './managed-process.mjs';
import { repository, prepare } from './worktree.mjs';

const signal = cliSignal(175000);
async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    plan: { type: 'string' }, root: { type: 'string' }, 'local-only': { type: 'boolean' }, task: { type: 'string' }, worktree: { type: 'string' },
  } });
  const [repo, number, slug, branch] = positionals;
  if (!repo || !number || (!slug && !values.worktree) || positionals.length > 4)
    throw new Error('new-worktree.sh <repo> <issue|-> <slug> [branch] [--task text] [--root <home>]');
  const root = values.root || (await run('git', ['rev-parse', '--show-toplevel'], { signal })).stdout.trim();
  const owner = await repository(root, repo, signal);
  const issue = number === '-' ? '' : number;
  const task = issue ? undefined : values.task;
  if (!issue && !task) throw new Error('内联任务需要 --task 文本');
  let body = task || '';
  if (issue && !values['local-only']) {
    const result = await run('gh', ['issue', 'view', issue, '--json', 'title,body'], { cwd: owner.main, signal });
    const data = JSON.parse(result.stdout);
    body = `${data.title}\n\n${data.body}`;
  }
  const tree = await prepare(owner, { issue, task, slug, branch, source: 'manual', plan: values.plan, worktree: values.worktree });
  try {
    console.log([`# ${repo} ${issue ? '#' + issue : '内联任务'}`, `worktree: ${tree.worktree}`,
      `branch: ${tree.branch}`, `main checkout（只读）: ${owner.main}`,
      ...(tree.postCreate ? ['post-create OK'] : []), '只在自己的工作树内写入，跨仓需求报告负责人。', body].join('\n'));
  } finally { await tree.release(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 2; });
