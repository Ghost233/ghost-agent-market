#!/usr/bin/env node
// 检查当前批次 wrap-up JSON 是否满足自动清理条件。
import { isDeepStrictEqual } from 'node:util';
import { cliSignal } from '../../home-repo-coordinate/scripts/managed-process.mjs';
import { isOccupancyActive, removeWorktree, retryPostRemove } from '../../home-repo-coordinate/scripts/worktree.mjs';
import { realpathSync, readFileSync, existsSync } from 'node:fs';

const [path, root, planPath, action, target] = process.argv.slice(2);
if (path === '--retry-post-remove' && process.argv.length === 5) {
  try {
    console.log(JSON.stringify(await retryPostRemove(root, planPath, process.env.DSH_SESSION_ID, cliSignal())));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0);
}
if (!path || (process.argv.length !== 5 && !(process.argv.length === 7 && action === '--remove' && target))) {
  console.error('用法: node check-gates.mjs <报告> <根目录> <会话清单> [--remove <绝对路径>]');
  process.exit(2);
}

let report, plan;
try {
  plan = JSON.parse(readFileSync(planPath, 'utf8'));
  report = JSON.parse(readFileSync(path, 'utf8'));
  if (!process.env.DSH_SESSION_ID || plan.sessionId !== process.env.DSH_SESSION_ID ||
      report.sessionId !== plan.sessionId || report.root !== realpathSync(root) || !isDeepStrictEqual(report.tasks, plan.tasks))
    throw new Error('范围不匹配');
} catch {
  console.error('报告、仓库根或当前会话清单无效或不匹配。');
  process.exit(2);
}

const gateIds = ['1', '2', '3', '4', '5'];
const tasksValid =
  Array.isArray(report?.tasks) &&
  report.tasks.length > 0 &&
  report.tasks.every(
    (task) =>
      typeof task?.repo === 'string' && task.repo.trim() && Number.isSafeInteger(task.issue) && task.issue > 0 &&
      task.branch && task.base && typeof task.head === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(task.head) && (task.path || task.pr),
  );
const age = Date.now() - report?.checkedAt;
const gatesValid =
  Number.isSafeInteger(report?.checkedAt) &&
  age >= 0 &&
  age <= 15 * 60 * 1000 &&
  typeof report?.root === 'string' &&
  report.root.trim() &&
  tasksValid &&
  gateIds.every(
    (id) =>
      Array.isArray(report.gates?.[id]) &&
      report.gates[id].length >= (id === '5' ? 1 : report.tasks.length) &&
      report.gates[id].every((row) => ['OK', 'WARN', 'FAIL'].includes(row?.sev)),
  );
if (!gatesValid) {
  console.error('收尾检查报告过期、不完整或包含未知状态。');
  process.exit(2);
}

for (const { path } of report.tasks) {
  if (path && await isOccupancyActive(report.root, existsSync(path) ? realpathSync(path) : path)) {
    console.error(`工作树仍有执行占用，暂停清理: ${path}`);
    process.exit(1);
  }
}

const blocked = gateIds.filter((id) => report.gates[id].some((row) => row.sev !== 'OK'));
if (blocked.length) {
  console.log(JSON.stringify({ ready: false, blockedGates: blocked }));
  process.exit(1);
}
if (!action) {
  console.log(JSON.stringify({ ready: true }));
} else {
  try {
    const matches = report.tasks.filter(task => task.path === target);
    if (matches.length !== 1) throw new Error('清单中没有唯一匹配路径');
    console.log(JSON.stringify(await removeWorktree(report.root, matches[0], plan.sessionId, report.checkedAt, cliSignal())));
  } catch (error) {
    console.error(`停止清理 ${target}: ${error.message}`);
    process.exitCode = 1;
  }
}
