#!/usr/bin/env node
// 检查当前批次 wrap-up JSON 是否满足自动清理条件。
import { readFileSync } from 'node:fs';

const path = process.argv[2];
if (!path || process.argv.length !== 3) {
  console.error('用法: node check-gates.mjs <wrap-up-report.json>');
  process.exit(2);
}

let report;
try {
  report = JSON.parse(readFileSync(path, 'utf8'));
} catch {
  console.error('无法读取或解析收尾检查报告。');
  process.exit(2);
}

const gateIds = ['1', '2', '3', '4', '5'];
const tasksValid =
  Array.isArray(report?.tasks) &&
  report.tasks.length > 0 &&
  report.tasks.every(
    (task) =>
      typeof task?.repo === 'string' && task.repo.trim() && Number.isSafeInteger(task.issue) && task.issue > 0,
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
      (id === '3' || report.gates[id].length >= (id === '5' ? 1 : report.tasks.length)) &&
      report.gates[id].every((row) => ['OK', 'WARN', 'FAIL'].includes(row?.sev)),
  );
if (!gatesValid) {
  console.error('收尾检查报告过期、不完整或包含未知状态。');
  process.exit(2);
}

const blocked = gateIds.filter((id) => report.gates[id].some((row) => row.sev !== 'OK'));
if (blocked.length) {
  console.log(JSON.stringify({ ready: false, blockedGates: blocked }));
  process.exit(1);
}
console.log(JSON.stringify({ ready: true }));
