window.__ModuleLoader__.load({
  id: 'dsh-ghost-home-repo',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'ghost-home-repo';
    const SEP = '\u001f';
    const TIERS = [2, 3];

    const row = { display: 'grid', gridTemplateColumns: 'min(44%, 11rem) minmax(0, 1fr)', gap: '0.5rem', alignItems: 'center', marginBottom: '0.5rem' };
    const labelStyle = { fontSize: '0.85rem', opacity: 0.8 };
    const control = { padding: '0.35rem 0.5rem', borderRadius: 6, border: '1px solid currentColor', background: 'transparent', color: 'inherit', font: 'inherit', minWidth: 0, width: '100%' };
    const button = { padding: '0.35rem 0.9rem', borderRadius: 6, border: '1px solid currentColor', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' };

    function useSnapshot(scope) {
      return React.useSyncExternalStore(
        (listener) => scope.subscribe(listener),
        () => scope.getSnapshot(),
        () => scope.getSnapshot(),
      );
    }

    // plugins.item 槽位会在列表行（view: summary）和详情页（view: detail）各渲染一次。
    // 列表行只要一句说明，完整表单留给详情页。
    function Card({ scope, remote, view }) {
      if (view === 'summary') {
        return h('span', null, '为第二层 / 第三层绑定模型和推理强度，并按需开启模式提示。');
      }
      return CardDetail({ scope, remote });
    }

    function CardDetail({ scope, remote }) {
      const snap = useSnapshot(scope);
      const [options, setOptions] = React.useState([]);
      const [catalogState, setCatalogState] = React.useState('loading');
      const [drafts, setDrafts] = React.useState({});
      const [saving, setSaving] = React.useState(false);
      const [failed, setFailed] = React.useState(false);

      React.useEffect(() => {
        let alive = true;
        (async () => {
          try {
            const response = await remote.models.catalog();
            if (!alive) return;
            if (response && response.ok) {
              const groups = response.value && response.value.groups ? response.value.groups : [];
              const flat = [];
              for (const group of groups) {
                for (const model of group.models || []) {
                  flat.push({
                    key: group.id + SEP + model.id,
                    reasoning: model.reasoning,
                    label: (group.name || group.id) + ' · ' + (model.name || model.id),
                  });
                }
              }
              setOptions(flat);
              setCatalogState('ready');
            } else {
              setCatalogState('error');
            }
          } catch {
            if (alive) setCatalogState('error');
          }
        })();
        return () => { alive = false; };
      }, [remote]);

      if (!scope || snap.status !== 'ready') return null;

      const value = snap.value || {};
      const fieldOf = (name) => name in drafts
        ? drafts[name]
        : (typeof value[name] === 'string' ? value[name] : '');
      const currentKey = (tier) => {
        const provider = fieldOf('tier' + tier + 'Provider');
        const model = fieldOf('tier' + tier + 'Model');
        return provider && model ? provider + SEP + model : '';
      };
      // 草稿既可能是字符串（模型选择）也可能是布尔（开关），比较时保持类型。
      const sameValue = (next, saved) => (typeof next === 'boolean' || typeof saved === 'boolean'
        ? next === saved
        : next === (saved || ''));
      const changed = Object.keys(drafts).filter((name) => !sameValue(drafts[name], value[name]));

      const choose = (tier, key) => {
        const index = key.indexOf(SEP);
        const provider = index === -1 ? '' : key.slice(0, index);
        const model = index === -1 ? '' : key.slice(index + 1);
        setDrafts({
          ...drafts,
          ['tier' + tier + 'Provider']: provider,
          ['tier' + tier + 'Model']: model,
          ['tier' + tier + 'ReasoningEffort']: '',
        });
      };

      const save = async () => {
        if (changed.length === 0) return;
        setSaving(true);
        setFailed(false);
        const ops = changed.map((name) => {
          const next = drafts[name];
          if (typeof next === 'boolean') return { op: 'set', path: [name], value: next };
          return next === '' ? { op: 'unset', path: [name] } : { op: 'set', path: [name], value: next };
        });
        let ok = false;
        try {
          ok = await scope.mutate(ops, snap.revision);
        } catch {
          ok = false;
        }
        setSaving(false);
        if (ok) setDrafts({});
        else setFailed(true);
      };

      const announce = 'announceMode' in drafts
        ? drafts.announceMode === true
        : value.announceMode === true;

      const renderTier = (tier) => {
        const level = tier === 2 ? '第二层' : '第三层';
        const key = currentKey(tier);
        const selected = options.find(option => option.key === key);
        const field = 'tier' + tier + 'ReasoningEffort';
        const effort = fieldOf(field);
        const reasoning = selected?.reasoning;
        const efforts = reasoning?.efforts ?? [];
        const unavailable = effort && !efforts.some(item => item.id === effort);
        const modelOptions = [h('option', { key: '', value: '' }, '继承父会话')];
        if (key && !selected) modelOptions.push(h('option', { key, value: key }, '（当前已保存）' + key.split(SEP).join(' / ')));
        const disabled = !snap.writable || saving || catalogState !== 'ready';
        return h('div', { key: tier, style: { marginBottom: '1rem' } },
          h('label', { style: row },
            h('span', { style: labelStyle }, tier === 2 ? '第二层（执行负责人）' : '第三层（实际执行）'),
            h('select', { 'aria-label': level + '模型', style: control, value: key, disabled,
              onChange: event => choose(tier, event.target.value),
            }, modelOptions, options.map(option => h('option', { key: option.key, value: option.key }, option.label))),
          ),
          key && (efforts.length || effort) ? h('label', { style: row },
            h('span', { style: labelStyle }, '推理强度'),
            h('select', { 'aria-label': level + '推理强度', style: control, value: effort, disabled: disabled || !selected,
              onChange: event => setDrafts({ ...drafts, [field]: event.target.value }),
            },
              h('option', { value: '' }, '自动'),
              unavailable ? h('option', { value: effort, disabled: true }, (selected ? '已不可用，请重选 · ' : '已保存 · ') + effort) : null,
              efforts.map(item => h('option', { key: item.id, value: item.id, title: item.description },
                (item.name || item.id) + (item.id === reasoning.defaultEffort ? '（模型默认）' : ''))),
            ),
          ) : null,
        );
      };

      return h('section', { style: { padding: '0 0 1rem' } },
        h('p', { style: { margin: '0 0 0.9rem', fontSize: '0.82rem', opacity: 0.7, lineHeight: 1.5 } },
          '第一层用你会话里选的模型。这里只配第二层（执行负责人）和第三层（实际执行）。',
          '支持调节的模型会显示推理强度。选“自动”时，同模型沿用父会话强度，换模型后使用模型默认值。'),
        ...TIERS.map(renderTier),
        h('div', { style: { ...row, marginTop: '0.9rem', alignItems: 'start' } },
          h('span', { style: labelStyle }, '模式提示'),
          h('label', { style: { display: 'flex', gap: '0.5rem', alignItems: 'flex-start', fontSize: '0.85rem', lineHeight: 1.5 } },
            h('input', {
              type: 'checkbox',
              checked: announce,
              disabled: !snap.writable || saving,
              style: { marginTop: '0.2rem' },
              onChange: (event) => setDrafts({ ...drafts, announceMode: event.target.checked }),
            }),
            h('span', null, '把「当前处于 Home Repo 模式」写进每个 agent 的 system prompt。默认关闭；关闭时模型不会被告知自己在框架里。'),
          ),
        ),
        catalogState === 'error'
          ? h('p', { style: { margin: '0 0 0.6rem', fontSize: '0.8rem', opacity: 0.8 } }, '模型列表读取失败，暂时无法选择。')
          : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '0.9rem' } },
          h('button', {
            style: { ...button, opacity: changed.length === 0 || saving ? 0.5 : 1 },
            disabled: changed.length === 0 || saving || !snap.writable,
            onClick: save,
          }, saving ? '保存中…' : '保存'),
          h('button', {
            style: { ...button, opacity: changed.length === 0 ? 0.5 : 1 },
            disabled: changed.length === 0 || saving,
            onClick: () => setDrafts({}),
          }, '放弃'),
          failed ? h('span', { style: { fontSize: '0.8rem', opacity: 0.8 } }, '保存失败，请重试') : null,
        ),
      );
    }

    return {
      inject: ['slots', 'configForms', 'remote', 'remote.models'],
      apply(ctx) {
        let disposeSlot;
        ctx.effect(() => {
          const stop = ctx.configForms.whileServed([NS], () => {
            // 每次 served 变化都重建一次，先拆旧的，避免重复注册出两张卡片。
            if (typeof disposeSlot === 'function') disposeSlot();
            disposeSlot = ctx.slots.inject('plugins.item', () => ctx.slots.register({
              name: 'plugins.item',
              id: 'ghost-home-repo',
              order: 20,
              label: () => 'Home Repo 分层模型',
            }, (props) => {
              let scope;
              try {
                scope = ctx.configForms.get(NS);
              } catch {
                scope = undefined;
              }
              return Card({ view: props && props.view, scope, remote: ctx.remote });
            }));
          });
          return () => {
            if (typeof stop === 'function') stop();
            if (typeof disposeSlot === 'function') { disposeSlot(); disposeSlot = undefined; }
          };
        });
      },
    };
  },
});
