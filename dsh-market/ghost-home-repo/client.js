window.__ModuleLoader__.load({
  id: 'dsh-ghost-home-repo',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'ghost-home-repo';
    const SEP = '\u001f';
    const TIERS = [2, 3];

    const row = { display: 'grid', gridTemplateColumns: '11rem 1fr', gap: '0.5rem', alignItems: 'center', marginBottom: '0.5rem' };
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
        return h('span', null, '为第二层 / 第三层绑定模型，并按需开启模式提示。');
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
            const response = await remote.session.modelCatalog();
            if (!alive) return;
            if (response && response.ok) {
              const groups = response.value && response.value.groups ? response.value.groups : [];
              const flat = [];
              for (const group of groups) {
                for (const model of group.models || []) {
                  flat.push({
                    key: group.id + SEP + model.id,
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

      const renderSelect = (tier) => {
        const key = currentKey(tier);
        const known = options.some((option) => option.key === key);
        const children = [h('option', { key: '', value: '' }, '继承父会话')];
        if (key && !known && catalogState === 'ready') {
          children.push(h('option', { key: '__saved', value: key }, '（当前已保存）' + key.split(SEP).join(' / ')));
        }
        for (const option of options) {
          children.push(h('option', { key: option.key, value: option.key }, option.label));
        }
        return h('select', {
          style: control,
          value: key,
          disabled: !snap.writable || saving || catalogState === 'loading',
          onChange: (event) => choose(tier, event.target.value),
        }, children);
      };

      return h('section', { style: { padding: '0 0 1rem' } },
        h('p', { style: { margin: '0 0 0.9rem', fontSize: '0.82rem', opacity: 0.7, lineHeight: 1.5 } },
          '第一层用你会话里选的模型。这里只配第二层（执行负责人）和第三层（实际执行）。',
          '选“继承父会话”表示不绑定；绑定后子代理不能自己指定模型。'),
        ...TIERS.map((tier) => h('div', { key: tier, style: row },
          h('span', { style: labelStyle }, tier === 2 ? '第二层（执行负责人）' : '第三层（实际执行）'),
          renderSelect(tier),
        )),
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
      inject: ['slots', 'configForms', 'remote', 'remote.session'],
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
