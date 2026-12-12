window.__ModuleLoader__.load({
  id: 'dsh-gcm-readonly-reminder',
  factory(require) {
    const { createElement: h, useEffect, useRef, useState } = require('react')
    const namespace = 'gcm-readonly-reminder'
    const dictionaries = {
      zh: {
        "status.busy": "正在读取检查结果…",
        "status.kept": "已记下本次保留。",
        "status.checked": "GCM 收尾检查",
        "status.partial": "部分未检查 · GCM",
        "status.unchecked": "未检查 · GCM 连接或读取失败",
        "status.unsupported": "未检查 · GCM 缺少所需的只读契约",
        "status.invalid": "未检查 · GCM 返回的数据无法核实",
        "status.unknown-workspace": "未检查 · 请选择明确的本地工作目录",
        "status.transport": "无法读取 DSH 中的 GCM 检查结果",
        "directory.missing": "目录已缺失",
        "directory.identityUnverified": "无法核验目录身份",
        "directory.identityChanged": "目录身份已变化",
        "group.candidates": "待审阅",
        "group.retained": "已保留",
        "group.confirmationRequired": "需要确认",
        "group.unavailable": "无法读取",
        "group.unassociated": "未关联",
        "actions.raw": "原始响应",
        "actions.retry": "重查失败步骤",
        "actions.refresh": "刷新检查结果",
        "actions.keep": "本次保留",
        "actions.width": "视图宽度",
        "actions.reset": "恢复宽度",
        "identityMissing": "缺少可靠的资源身份",
        "protectionMissing": "缺少保护依据",
        "attention": "需关注",
        "empty": "没有可供审阅的资源",
        "error": "操作失败，可重试",
      },
      en: {
        "status.busy": "Reading review…",
        "status.kept": "Kept for now.",
        "status.checked": "GCM workspace review",
        "status.partial": "Partially checked · GCM",
        "status.unchecked": "Unchecked · GCM connection or read failed",
        "status.unsupported": "Unchecked · GCM read contract unavailable",
        "status.invalid": "Unchecked · GCM returned unverifiable data",
        "status.unknown-workspace": "Unchecked · select an explicit local workspace",
        "status.transport": "Could not read the GCM result from DSH",
        "directory.missing": "Directory missing",
        "directory.identityUnverified": "Directory identity could not be verified",
        "directory.identityChanged": "Directory identity changed",
        "group.candidates": "Review",
        "group.retained": "Retained",
        "group.confirmationRequired": "Needs confirmation",
        "group.unavailable": "Unreadable",
        "group.unassociated": "Unassociated",
        "actions.raw": "Raw response",
        "actions.retry": "Retry failed step",
        "actions.refresh": "Refresh result",
        "actions.keep": "Keep for now",
        "actions.width": "View width",
        "actions.reset": "Reset width",
        "identityMissing": "Missing reliable resource identity",
        "protectionMissing": "Missing protection evidence",
        "attention": "needs attention",
        "empty": "No resources to review",
        "error": "Action failed. Try again.",
      },
    }
    const shell = { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8, padding: '6px 10px',
      color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere', boxSizing: 'border-box', maxWidth: '100%' }
    const controls = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '8px 0' }
    const mono = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '16rem', overflow: 'auto', margin: '4px 0' }
    const button = { font: 'inherit', color: 'inherit', background: 'var(--dsw-alias-interactive-bg-hover)',
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, padding: '4px 8px', cursor: 'pointer' }
    const btn = (label, onClick, disabled) => h('button', { type: 'button', style: button, onClick, disabled }, label)

    function Width({ page, t, children }) {
      const key = `${namespace}:width:${page}`
      const [width, setWidth] = useState(() => {
        try {
          const saved = Number(window.localStorage.getItem(key))
          return saved >= 60 && saved <= 100 ? saved : 100
        } catch { return 100 }
      })
      function update(value) {
        setWidth(value)
        try { window.localStorage.setItem(key, String(value)) } catch { /* Width still works until the view unmounts. */ }
      }
      return h('div', { style: { inlineSize: `${width}%`, minWidth: 'min(100%, 20em)' } },
        h('div', { style: controls },
          h('label', null, `${t('actions.width')} ${width}% `,
            h('input', { type: 'range', min: 60, max: 100, step: 5, value: width, onChange: event => update(Number(event.target.value)) })),
          btn(t('actions.reset'), () => update(100), width === 100)),
        children)
    }

    function resourceLabel(item) {
      return [item.kind, typeof item.reference === 'string' ? item.reference : item.identity].filter(Boolean).join(' · ')
    }

    function Structured({ report, t }) {
      const { resources, gaps } = report
      if (report.plan.directoryStatus !== 'available') return h('p', null, t(`directory.${report.plan.directoryStatus}`))
      const missing = gaps.filter(gap => gap.key === undefined)
      const incomplete = new Set(gaps.map(gap => gap.key))
      return h('div', null,
        !resources.length && !gaps.length && h('p', null, t('empty')),
        resources.map(({ key, observations }) => {
          const labels = [...new Set(observations.map(({ group }) => t(`group.${group}`)))].join(' / ')
          return h('details', { key },
            h('summary', null, `${resourceLabel(observations[0].item)} · ${labels}`,
              incomplete.has(key) && ` · ${t('protectionMissing')}`),
            observations.map(({ group, item }, index) => h('div', { key: index },
              h('strong', null, t(`group.${group}`)),
              item.reason && h('p', null, String(item.reason)),
              h('pre', { style: mono, tabIndex: 0 }, JSON.stringify({
                reasons: item.reasons, references: item.references, ownership: item.ownership,
                state: item.state ?? item.phase, action: item.action, dataEffect: item.dataEffect, cascade: item.cascade,
              }, null, 2)))))
        }),
        missing.length > 0 && h('details', null,
          h('summary', null, `${t('identityMissing')} (${missing.length})`),
          h('ul', null, missing.map(({ group, item }, index) => h('li', { key: index },
            [t(`group.${group}`), item ? resourceLabel(item) : ''].filter(Boolean).join(' · ')))))
      )
    }

    function attentionCount(report) {
      if (!report.plan) return 0
      if (report.plan.directoryStatus !== 'available') return 1
      const relevant = new Set(['candidates', 'confirmationRequired', 'unavailable', 'unassociated'])
      const keys = new Set(report.gaps.map(gap => gap.key).filter(Boolean))
      const count = report.resources.filter(({ key, observations }) => keys.has(key) ||
        observations.some(({ group }) => relevant.has(group))).length
      return count + report.gaps.filter(gap => gap.key === undefined).length
    }

    function Review({ request, t }) {
      const controller = useRef(null)
      const actionInFlight = useRef(false)
      const [report, setReport] = useState(undefined)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(false)
      const [kept, setKept] = useState(false)
      useEffect(() => {
        const scope = new AbortController()
        controller.current = scope
        request('show', undefined, scope.signal).then(value => {
          if (!scope.signal.aborted) setReport(value)
        }, () => {
          if (!scope.signal.aborted) setReport({ status: 'transport' })
        })
        return () => scope.abort()
      }, [request])

      async function run(action) {
        if (actionInFlight.current || !controller.current) return
        actionInFlight.current = true
        const { signal } = controller.current
        setBusy(true)
        setError(false)
        try {
          const value = await request(action, report?.fingerprint, signal)
          if (!signal.aborted) {
            setKept(action === 'acknowledge' && value?.status === 'acknowledged')
            setReport(value)
          }
        } catch {
          if (!signal.aborted) setError(true)
        } finally {
          actionInFlight.current = false
          if (!signal.aborted) setBusy(false)
        }
      }

      if (report == null) return null
      if (report.status === 'acknowledged') return kept ? h('p', { role: 'status' }, t('status.kept')) : null
      if (report.status === 'retained') return null
      const count = attentionCount(report)
      return h('details', { style: shell, 'aria-label': t('status.checked'), 'aria-busy': busy },
        h('summary', null, t(`status.${report.status}`), count > 0 && ` · ${count} ${t('attention')}`),
        report.path && h('p', null, h('code', null, report.path)),
        report.step && h('p', null, h('code', null, report.step)),
        report.plan && h(Width, { page: 'resources', t }, h(Structured, { report, t })),
        (report.policy || report.unverified) && h('details', { style: { marginBlock: 8 } },
          h('summary', null, t('actions.raw')),
          h(Width, { page: 'raw', t }, h('pre', { style: mono, tabIndex: 0 },
            JSON.stringify({ policy: report.policy, plan: report.plan, unverified: report.unverified }, null, 2)))),
        h('div', { style: controls },
          report.step && report.status !== 'unsupported' && btn(t('actions.retry'), () => run('retry'), busy),
          report.status === 'transport' && btn(t('actions.refresh'), () => run('show'), busy),
          report.status === 'checked' && report.fingerprint && btn(t('actions.keep'), () => run('acknowledge'), busy),
          h('span', { role: 'status' }, busy ? t('status.busy') : error ? t('error') : '')))
    }

    function Dock({ useProjection, request, t }) {
      const goal = useProjection('goal')?.goal
      const workspace = useProjection('workingDirectory')
      return goal?.phase === 'complete' ? h(Review, { key: JSON.stringify([goal.id, goal.revision, workspace]), request, t }) : null
    }

    return {
      inject: ['slots', 'locale', 'connection'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(namespace, dictionaries))
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: namespace, order: 20, locale: namespace,
          inject: sessionId => ({
            async request(action, fingerprint, signal) {
              const response = await ctx.connection.rpc.call('/gcm-finish-review', action, { sessionId, fingerprint }, signal)
              if (!response.ok) throw new Error(response.error.message)
              return response.value
            },
          }),
        }, Dock))
      },
    }
  },
})
