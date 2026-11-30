window.__ModuleLoader__.load({
  id: 'dsh-ghost-home-repo',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'ghost-home-repo';

    const FIELDS = [
      { field: 'tier2Provider', label: '第二层 provider', placeholder: 'magpie' },
      { field: 'tier2Model', label: '第二层模型', placeholder: 'codex/gpt-6.2-sol' },
      { field: 'tier3Provider', label: '第三层 provider', placeholder: 'magpie' },
      { field: 'tier3Model', label: '第三层模型', placeholder: 'codex/gpt-6.1-terra' },
    ];

    const row = { display: 'grid', gridTemplateColumns: '9rem 1fr', gap: '0.5rem', alignItems: 'center', marginBottom: '0.5rem' };
    const label = { fontSize: '0.85rem', opacity: 0.8 };
    const input = { padding: '0.35rem 0.5rem', borderRadius: 6, border: '1px solid currentColor', background: 'transparent', color: 'inherit', font: 'inherit', minWidth: 0 };
    const button = { padding: '0.35rem 0.9rem', borderRadius: 6, border: '1px solid currentColor', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit' };

    function useSnapshot(scope) {
      return React.useSyncExternalStore(
        (listener) => scope.subscribe(listener),
        () => scope.getSnapshot(),
        () => scope.getSnapshot(),
      );
    }

    function Card({ scope }) {
      const snap = useSnapshot(scope);
      const [drafts, setDrafts] = React.useState({});
      const [saving, setSaving] = React.useState(false);
      const [failed, setFailed] = React.useState(false);
      if (!scope || snap.status !== 'ready') return null;

      const value = snap.value || {};
      const read = (field) => field in drafts
        ? drafts[field]
        : (typeof value[field] === 'string' ? value[field] : '');
      const changed = Object.keys(drafts).filter((field) => drafts[field] !== (value[field] || ''));

      const save = async () => {
        if (changed.length === 0) return;
        setSaving(true);
        setFailed(false);
        const ops = changed.map((field) => drafts[field] === ''
          ? { op: 'unset', path: [field] }
          : { op: 'set', path: [field], value: drafts[field] });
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

      return h('section', { style: { padding: '1rem 1.25rem' } },
        h('h3', { style: { margin: '0 0 0.35rem', fontSize: '1rem' } }, 'Home Repo 分层模型'),
        h('p', { style: { margin: '0 0 0.9rem', fontSize: '0.82rem', opacity: 0.7, lineHeight: 1.5 } },
          '第一层用你会话里选的模型。这里只配第二层（执行负责人）和第三层（实际执行）。',
          '留空表示继承父会话；配了分层后，子代理不能自己指定模型。'),
        ...FIELDS.map((item) => h('div', { key: item.field, style: row },
          h('span', { style: label }, item.label),
          h('input', {
            style: input,
            value: read(item.field),
            placeholder: item.placeholder,
            disabled: !snap.writable || saving,
            onChange: (event) => setDrafts({ ...drafts, [item.field]: event.target.value }),
          }),
        )),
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
      inject: ['slots', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject('plugins.item', () =>
          ctx.slots.register({
            name: 'plugins.item',
            id: 'ghost-home-repo',
            order: 20,
            label: () => 'Home Repo 分层模型',
            inject: () => {
              let scope;
              try {
                scope = ctx.configForms.get(NS);
              } catch {
                scope = undefined;
              }
              return { scope };
            },
          }, Card),
        )));
      },
    };
  },
});
