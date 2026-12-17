import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Exercise the shipped client entry and its real callback wiring without a live profile.
const source = readFileSync(new URL('../dsh-market/ghost-home-repo/client.js', import.meta.url), 'utf8');
const sep = '\u001f';

function setup(catalog, saved = {}) {
  const values = [];
  const dependencies = [];
  let cursor = 0;
  let effects = [];
  let renderSlot;
  let definition;
  const calls = [];
  const snapshot = { status: 'ready', writable: true, revision: 7, value: {
    tier2Provider: 'magpie', tier2Model: 'group/home-repo-tier2-execution',
    tier3Provider: 'magpie', tier3Model: 'group/home-repo-tier3-worker', announceMode: true, ...saved,
  } };
  const scope = {
    subscribe: () => () => {}, getSnapshot: () => snapshot,
    async mutate(ops, revision) {
      calls.push({ ops, revision });
      for (const op of ops) {
        if (op.op === 'unset') delete snapshot.value[op.path[0]];
        else snapshot.value[op.path[0]] = op.value;
      }
      return true;
    },
  };
  const React = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children: children.flat(Infinity) }; },
    useSyncExternalStore(_subscribe, read) { return read(); },
    useState(initial) {
      const index = cursor++;
      if (!(index in values)) values[index] = initial;
      return [values[index], next => { values[index] = typeof next === 'function' ? next(values[index]) : next; }];
    },
    useEffect(effect, deps) {
      const index = cursor++;
      if (!dependencies[index] || deps.some((dep, i) => dep !== dependencies[index][i])) {
        dependencies[index] = deps;
        effects.push(effect);
      }
    },
  };
  const window = { __ModuleLoader__: { load({ factory }) { definition = factory(name => {
    assert.equal(name, 'react'); return React;
  }); } } };
  runInNewContext(source, { window });
  const context = {
    remote: { models: { catalog } },
    effect(fn) { fn(); },
    configForms: { whileServed(_names, fn) { fn(); }, get() { return scope; } },
    slots: { inject(_name, fn) { fn(); }, register(_meta, render) { renderSlot = render; } },
  };
  definition.apply(context);
  function render() {
    cursor = 0;
    effects = [];
    const tree = renderSlot({ view: 'detail' });
    for (const effect of effects) effect();
    return tree;
  }
  return { render, calls, definition };
}

function elements(tree, type) {
  if (!tree || typeof tree !== 'object') return [];
  return [...(tree.type === type ? [tree] : []), ...(tree.children ?? []).flatMap(child => elements(child, type))];
}
async function settle() { await new Promise(resolve => setImmediate(resolve)); }

let loaded = 0;
const success = setup(async () => {
  loaded++;
  return { ok: true, value: { groups: [{ id: 'magpie', name: 'Magpie', models: [
    { id: 'group/home-repo-tier2-execution', name: '执行负责人' },
    { id: 'group/home-repo-tier3-worker', name: '实际执行' },
  ] }, { id: 'other', name: 'Other', models: [{ id: 'alternate', name: '备用模型' }] }] } };
});
success.render();
await settle();
let form = success.render();
assert.ok(success.definition.inject.includes('remote.models'));
assert.equal(loaded, 1, '设置页应调用 DSH 当前模型目录');
let selectors = elements(form, 'select');
assert.deepEqual(selectors.map(s => s.props.value), [
  'magpie' + sep + 'group/home-repo-tier2-execution',
  'magpie' + sep + 'group/home-repo-tier3-worker',
]);
assert.equal(elements(form, 'option').filter(option => option.props.value).length, 6);
assert.ok(selectors.every(select => !select.props.disabled));
selectors[0].props.onChange({ target: { value: 'other' + sep + 'alternate' } });
form = success.render();
await elements(form, 'button').find(button => button.children.includes('保存')).props.onClick();
assert.deepEqual(JSON.parse(JSON.stringify(success.calls)), [{ ops: [
  { op: 'set', path: ['tier2Provider'], value: 'other' },
  { op: 'set', path: ['tier2Model'], value: 'alternate' },
], revision: 7 }]);
form = success.render();
selectors = elements(form, 'select');
assert.deepEqual(selectors.map(select => select.props.value), [
  'other' + sep + 'alternate',
  'magpie' + sep + 'group/home-repo-tier3-worker',
], '重新读取应保留新配置及未修改的第三层');

const graded = setup(async () => ({ ok: true, value: { groups: [{ id: 'magpie', models: [
  { id: 'group/home-repo-tier2-execution', reasoning: { defaultEffort: 'quick', efforts: [
    { id: 'quick', name: '快速' }, { id: 'deep', name: '深入' },
  ] } },
  { id: 'group/home-repo-tier3-worker', reasoning: { efforts: [{ id: 'max', name: '最高' }] } },
  { id: 'plain' },
] }] } }));
graded.render(); await settle();
const choose = (name, value) => elements(graded.render(), 'select').find(s => s.props['aria-label'] === name).props.onChange({ target: { value } });
const save = () => elements(graded.render(), 'button').find(b => b.children.includes('保存')).props.onClick();
const efforts = () => elements(graded.render(), 'select').filter(s => s.props['aria-label']?.endsWith('推理强度'));
assert.equal(efforts().length, 2);
assert.deepEqual(elements(efforts()[0], 'option').map(o => o.props.value), ['', 'quick', 'deep']);
assert.match(elements(efforts()[0], 'option')[1].children.join(''), /快速（模型默认）/);
choose('第二层推理强度', 'deep'); choose('第三层推理强度', 'max');
assert.equal(graded.calls.length, 0);
await save();
assert.deepEqual(efforts().map(s => s.props.value), ['deep', 'max']);
choose('第二层推理强度', '');
await elements(graded.render(), 'button').find(b => b.children.includes('放弃')).props.onClick();
assert.deepEqual(efforts().map(s => s.props.value), ['deep', 'max']);
choose('第二层模型', 'magpie' + sep + 'group/home-repo-tier3-worker');
assert.deepEqual(efforts().map(s => s.props.value), ['', 'max']);
await save();
assert.ok(graded.calls[1].ops.some(o => o.op === 'unset' && o.path[0] === 'tier2ReasoningEffort'));
choose('第二层模型', 'magpie' + sep + 'plain'); choose('第三层模型', '');
assert.equal(efforts().length, 0); await save();
assert.ok(graded.calls[2].ops.some(o => o.op === 'unset' && o.path[0] === 'tier3ReasoningEffort'));

const failed = setup(async () => { throw new Error('catalog unavailable'); }, { tier2ReasoningEffort: 'deep' });
form = failed.render();
selectors = elements(form, 'select');
assert.ok(selectors.every(select => elements(select, 'option').some(option => option.props.value === select.props.value)),
  '目录加载时保留已保存的选项');
await settle();
form = failed.render();
selectors = elements(form, 'select');
assert.ok(selectors.some(select => select.props.value === 'deep'));
assert.ok(selectors.every(select => select.props.disabled), '目录失败时禁止选择，避免误改');
assert.ok(selectors.every(select => elements(select, 'option').some(option => option.props.value === select.props.value)),
  '目录失败时仍显示已保存模型');
elements(form, 'input')[0].props.onChange({ target: { checked: false } });
form = failed.render();
await elements(form, 'button').find(button => button.children.includes('保存')).props.onClick();
assert.deepEqual(JSON.parse(JSON.stringify(failed.calls)), [{ ops: [{ op: 'set', path: ['announceMode'], value: false }], revision: 7 }],
  '独立保存其他字段不会清除模型');
console.log('Home Repo 分层模型设置：目录加载、失败保留和独立保存均通过');
