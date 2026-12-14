window.__ModuleLoader__.load({
  id: '@local/dsh-server-manager',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const copy = {
      en: {
        title: 'Background',
        wsl: 'WSL',
        windows: 'Windows',
        empty: 'Nothing listening.',
        end: 'End task',
        confirm: 'End it',
        ending: 'Ending…',
        fail: 'Could not end this server.',
        offline: 'Could not read listeners.',
      },
      zh: {
        title: '后台管理',
        wsl: 'WSL',
        windows: 'Windows',
        empty: '没有正在监听的项目服务。',
        end: '结束任务',
        confirm: '确认结束',
        ending: '正在结束…',
        fail: '没能结束这个服务。',
        offline: '读不到监听列表。',
      },
    }

    function language() {
      const id = (document.documentElement.lang || navigator.language || 'en').toLowerCase()
      return id.startsWith('zh') ? 'zh' : 'en'
    }

    function Panel() {
      const [groups, setGroups] = React.useState({ wsl: [], windows: [] })
      const [offline, setOffline] = React.useState('')
      const [armed, setArmed] = React.useState('')
      const [pending, setPending] = React.useState('')
      const [error, setError] = React.useState('')
      const [lang, setLang] = React.useState(language)
      const t = copy[lang]

      const load = React.useCallback(async () => {
        setLang(language())
        try {
          const response = await fetch('/dsh-server-manager/jobs', { cache: 'no-store' })
          const body = await response.json()
          if (!response.ok) throw new Error(body && body.error || String(response.status))
          setGroups({
            wsl: Array.isArray(body.wsl) ? body.wsl : [],
            windows: Array.isArray(body.windows) ? body.windows : [],
          })
          setOffline('')
        } catch (cause) {
          setOffline(cause instanceof Error ? cause.message : String(cause))
        }
      }, [])

      React.useEffect(() => {
        load()
        const timer = setInterval(load, 2000)
        return () => clearInterval(timer)
      }, [load])

      async function end(service) {
        if (armed !== service.id) {
          setArmed(service.id)
          setError('')
          return
        }
        setPending(service.id)
        try {
          const response = await fetch('/dsh-server-manager/jobs', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: service.id }),
          })
          const body = await response.json()
          if (!response.ok) throw new Error(body && body.error || String(response.status))
          setGroups({
            wsl: Array.isArray(body.wsl) ? body.wsl : [],
            windows: Array.isArray(body.windows) ? body.windows : [],
          })
          setError('')
        } catch {
          setError(service.id)
        } finally {
          setPending('')
          setArmed('')
        }
      }

      return h('section', { style: panelStyle },
        h('h1', { style: titleStyle }, t.title),
        offline ? h('p', { style: errorStyle }, t.offline + ' ' + offline) : null,
        ['wsl', 'windows'].map(key => h('section', { key, style: { marginBottom: '22px' } },
          h('h2', { style: groupStyle }, t[key]),
          (groups[key] || []).length === 0
            ? h('p', { style: emptyStyle }, t.empty)
            : h('ul', { style: listStyle }, groups[key].map(service => h('li', { key: service.id, style: rowStyle },
              h('div', { style: mainStyle },
                h('div', { style: nameStyle }, service.name || service.distro || key),
                h('div', { style: metaStyle }, (service.ports || []).join(', ') || service.command || ''),
              ),
              service.error ? null : h('button', {
                type: 'button',
                disabled: pending === service.id,
                onClick: () => end(service),
                style: buttonStyle,
              }, pending === service.id ? t.ending : armed === service.id ? t.confirm : t.end),
              error === service.id ? h('div', { style: failStyle }, t.fail) : null,
            ))),
        )),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const label = () => copy[language()].title
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'servers',
          order: 20,
          label,
        }, Panel))
      },
    }
  },
})

const panelStyle = {
  boxSizing: 'border-box', minHeight: '100%', overflow: 'auto', padding: '28px 32px',
  color: 'var(--dsw-alias-label-primary)', font: '14px/1.5 sans-serif',
}
const titleStyle = { margin: '0 0 8px', fontSize: '20px', fontWeight: 600 }
const groupStyle = { margin: '0 0 8px', fontSize: '13px', fontWeight: 600, letterSpacing: '0.04em', color: 'var(--dsw-alias-label-secondary)' }
const emptyStyle = { margin: 0, color: 'var(--dsw-alias-label-secondary)' }
const listStyle = { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '760px' }
const rowStyle = {
  display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '8px 12px', alignItems: 'center',
  padding: '12px 14px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '10px',
  background: 'var(--dsw-alias-bg-layer-1)',
}
const mainStyle = { minWidth: 0 }
const nameStyle = { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const metaStyle = { color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' }
const buttonStyle = {
  border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent',
  color: 'var(--dsw-alias-state-error-primary)', borderRadius: '8px', padding: '6px 10px', cursor: 'pointer',
}
const errorStyle = { margin: '0 0 12px', color: 'var(--dsw-alias-state-error-primary)' }
const failStyle = { gridColumn: '1 / -1', color: 'var(--dsw-alias-state-error-primary)' }
