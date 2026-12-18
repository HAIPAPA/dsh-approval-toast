/**
 * Approval toast — browser half.
 *
 * Exposes the seven live switches in two proven surfaces:
 * - **Settings → 审批通知**: a dedicated settings section.
 * - **Plugins → dsh-approval-toast**: the bundle's own configuration page.
 *
 * Values are read/written through the shared settings transport
 * (`ctx.configForms.get('approval-toast')`), so toggling commits to the profile
 * patch and the Host applies it live.
 */
window.__ModuleLoader__.load({
  id: 'dsh-approval-toast',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace owned by this plugin. */
    const NS = 'approvalToast'
    /** Loader entry id of the Host row the switches belong to. */
    const ENTRY_ID = 'approval-toast'
    /** Package name used as the bundle-config slot key. */
    const PACKAGE_NAME = 'dsh-approval-toast'

    const en = {
      title: 'Approval notifications',
      intro: 'Choose which DeepSeek Harness events raise a Windows notification.',
      summary: 'Notifications for approvals, questions, background jobs, turns and subagents, plus plan progress on the taskbar.',
      approval: 'Approval requests',
      approvalHint: 'While the window is in the background, answer an approval from the toast with Allow once or Deny.',
      questions: 'Questions from DSH',
      questionsHint: 'While the window is in the background, notify when DSH asks you a question. Answer in the app as usual.',
      jobs: 'Background job completion',
      jobsHint: 'Notify when a background job no one is waiting on settles.',
      turns: 'Turn completion',
      turnsHint: 'Notify when an agent finishes a turn. Off also silences the taskbar flash for turns.',
      flash: 'Flash the taskbar',
      flashHint: 'Pulse the taskbar button while a notification is waiting in the background.',
      subagents: 'Subagent completion',
      subagentsHint: 'Also notify when delegated subagents finish, aggregated per conversation. Off by default.',
      progress: 'Plan progress on the taskbar',
      progressHint: 'While the window is in the background, draw plan progress on the taskbar button. Every conversation with a plan list is added together.',
      unavailable: 'Configuration is unavailable right now.',
      loading: 'Loading configuration…',
    }

    const zh = {
      title: '审批通知',
      intro: '选择哪些 DeepSeek Harness 事件需要弹出 Windows 通知。',
      summary: '审批、提问、后台任务、回合与子智能体的通知，以及任务栏计划进度。',
      approval: '审批请求',
      approvalHint: '窗口在后台时，可直接在通知上用「允许一次 / 拒绝」回应审批请求。',
      questions: 'DSH 向你提问',
      questionsHint: '窗口在后台时，DSH 发起提问会发送通知；回答仍在应用内完成。',
      jobs: '后台任务完成',
      jobsHint: '无调用方等待的后台任务结束时发送通知。',
      turns: '回合完成',
      turnsHint: '智能体结束一个回合时发送通知。关闭后同时不再为回合闪烁任务栏。',
      flash: '闪烁任务栏',
      flashHint: '有通知在后台等待时闪烁任务栏按钮。',
      subagents: '子智能体完成',
      subagentsHint: '子智能体完成任务时也发送通知（按会话聚合，默认关闭）。',
      progress: '任务栏计划进度',
      progressHint: '窗口在后台时，在任务栏按钮上显示计划进度；多个会话的计划会累加。',
      unavailable: '当前无法读取配置。',
      loading: '正在加载配置…',
    }

    const CSS = [
      '.at-page{display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary);max-width:640px}',
      '.at-title{margin:0;font-size:15px;font-weight:600;line-height:22px}',
      '.at-intro{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px}',
      '.at-row{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:12px 0;border-top:.5px solid var(--dsw-alias-border-l2)}',
      '.at-text{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.at-label{font-size:13px;line-height:20px}',
      '.at-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      '.at-note{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px}',
      '.at-switch{position:relative;display:inline-flex;flex:none;cursor:pointer;margin-top:2px}',
      '.at-switch-input{position:absolute;width:1px;height:1px;margin:0;opacity:0}',
      '.at-switch-track{display:inline-flex;align-items:center;width:36px;height:20px;padding:2px;box-sizing:border-box;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);transition:background .15s ease,border-color .15s ease}',
      '.at-switch-thumb{display:block;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-tertiary);transition:transform .15s ease,background .15s ease}',
      '.at-switch:hover .at-switch-track{border-color:var(--dsw-alias-label-dimmed)}',
      '.at-switch-input:checked+.at-switch-track{border-color:var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-button-primary-fill)}',
      '.at-switch-input:checked+.at-switch-track .at-switch-thumb{transform:translateX(16px);background:var(--dsw-alias-bg-layer-3)}',
      '.at-switch-input:focus-visible+.at-switch-track{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}',
      '.at-switch-input:disabled+.at-switch-track{opacity:.5}',
      '@media (prefers-reduced-motion: reduce){.at-switch-track,.at-switch-thumb{transition:none}}',
    ].join('')

    function Switch(props) {
      return h('label', { className: 'at-switch' },
        h('input', {
          type: 'checkbox',
          className: 'at-switch-input',
          checked: props.checked === true,
          disabled: props.disabled === true,
          'aria-label': props.label,
          onChange: () => { props.onChange(!(props.checked === true)) },
        }),
        h('span', { className: 'at-switch-track', 'aria-hidden': true },
          h('span', { className: 'at-switch-thumb' })))
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'approval-toast: dictionaries')
        const t = ctx.locale.bind(NS)

        // Resolve the settings form lazily so a late-provided service cannot
        // break this plugin's activation.
        let form
        const getForm = () => {
          if (form === undefined) form = ctx.configForms.get(ENTRY_ID)
          return form
        }
        const subscribe = (callback) => getForm().subscribe(callback)
        const getSnapshot = () => getForm().getSnapshot()

        /** Render the switch panel for either surface. */
        function ApprovalToastPanel(props) {
          const tt = typeof props.t === 'function' ? props.t : t
          const snapshot = React.useSyncExternalStore(subscribe, getSnapshot)
          const header = h('style', null, CSS)
          if (snapshot.status !== 'ready') {
            const message = snapshot.status === 'unavailable' ? tt('unavailable') : tt('loading')
            return h('div', { className: 'at-page' }, header, h('p', { className: 'at-note' }, message))
          }
          const value = snapshot.value || {}
          const disabled = snapshot.writable !== true
          const set = (field, next) => { void getForm().set(field, next) }
          const rows = [
            { key: 'approval', label: tt('approval'), hint: tt('approvalHint'), checked: value.approval !== false, change: (next) => { set('approval', next) } },
            { key: 'questions', label: tt('questions'), hint: tt('questionsHint'), checked: value.questions !== false, change: (next) => { set('questions', next) } },
            { key: 'jobs', label: tt('jobs'), hint: tt('jobsHint'), checked: value.jobs !== false, change: (next) => { set('jobs', next) } },
            { key: 'turns', label: tt('turns'), hint: tt('turnsHint'), checked: value.turns !== 'off', change: (next) => { set('turns', next ? 'unfocused' : 'off') } },
            { key: 'flash', label: tt('flash'), hint: tt('flashHint'), checked: value.flash !== false, change: (next) => { set('flash', next) } },
            { key: 'subagents', label: tt('subagents'), hint: tt('subagentsHint'), checked: value.subagents === true, change: (next) => { set('subagents', next) } },
            { key: 'progress', label: tt('progress'), hint: tt('progressHint'), checked: value.progress !== false, change: (next) => { set('progress', next) } },
          ]
          return h('div', { className: 'at-page' },
            header,
            h('h3', { className: 'at-title' }, tt('title')),
            h('p', { className: 'at-intro' }, tt('intro')),
            rows.map((row) => h('div', { className: 'at-row', key: row.key },
              h('div', { className: 'at-text' },
                h('div', { className: 'at-label' }, row.label),
                h('div', { className: 'at-hint' }, row.hint)),
              h(Switch, { checked: row.checked, disabled: disabled, label: row.label, onChange: row.change }))))
        }

        // Settings navigation entry.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'approval-toast',
          order: 55,
          label: () => t('title'),
          locale: NS,
          inject: () => ({ t }),
        }, (ownerProps = {}) => h(ApprovalToastPanel, { t, close: ownerProps.close })))

        // The bundle's own configuration page under Plugins → dsh-approval-toast.
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE_NAME,
          locale: NS,
          inject: () => ({ t }),
        }, (ownerProps = {}) => ownerProps.view === 'summary' ? null : h(ApprovalToastPanel, { t })))
      },
    }
  },
})
