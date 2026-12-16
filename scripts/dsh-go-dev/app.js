const ui = {
  snapshot: null,
  surface: 'chat-slots',
  inspectorTab: 'audit',
  activeTabs: { 'go-console': 0, 'go-accounts': 0 },
  plusOpen: true,
  configQuery: '',
  showHiddenConfig: false,
  showConfigHints: true,
  configErrors: {},
  pendingConfirm: null,
  toastTimer: null,
}

const el = id => document.getElementById(id)

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') node.className = v
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v)
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v)
    else if (k === 'checked' || k === 'value' || k === 'disabled' || k === 'open') node[k] = v
    else node.setAttribute(k, String(v))
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue
    node.append(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child)
  }
  return node
}

function resolveBinding(val, data) {
  if (val && typeof val === 'object' && typeof val.$ === 'string' && Object.keys(val).length === 1) {
    const expr = val.$.startsWith('data.') ? val.$.slice(5) : val.$
    let cur = data
    for (const part of expr.split('.')) {
      if (cur == null || typeof cur !== 'object') return undefined
      cur = Array.isArray(cur) ? cur[Number(part)] : cur[part]
    }
    return cur
  }
  return val
}

function showToast(text) {
  const toast = el('phoneToast')
  toast.textContent = text
  toast.hidden = false
  if (ui.toastTimer) clearTimeout(ui.toastTimer)
  ui.toastTimer = setTimeout(() => { toast.hidden = true }, 2600)
}

async function apiPost(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return res.json()
}

async function triggerAction(panelId, actionId, payload = {}) {
  const pendingEl = el('phonePending')
  const pendingText = el('phonePendingText')
  let slowTimer = setTimeout(() => {
    pendingText.textContent = '执行中…'
    pendingEl.hidden = false
  }, 180)
  try {
    const result = await apiPost('/api/action', { panelId, actionId, payload })
    clearTimeout(slowTimer)
    pendingEl.hidden = true
    if (result.snapshot) {
      ui.snapshot = result.snapshot
    }
    if (Array.isArray(result.effects)) {
      for (const eff of result.effects) {
        if (eff.type === 'copy' && typeof eff.text === 'string') {
          try { await navigator.clipboard?.writeText(eff.text) } catch {}
        }
        if (eff.type === 'toast' && eff.text) showToast(eff.text)
        if (eff.type === 'open' && typeof eff.page === 'string') {
          if (eff.page.startsWith('panel:')) {
            const target = eff.page.slice('panel:'.length)
            if (ui.snapshot?.panels?.[target]) setSurface(target)
          } else if (eff.page === 'plugins') {
            setSurface('plugin-config')
            showToast('已跳转原生插件设置页')
          }
        }
      }
    }
    render()
  } catch (err) {
    clearTimeout(slowTimer)
    pendingEl.hidden = true
    showToast(`调用失败: ${err.message}`)
  }
}

function setSurface(surface) {
  ui.surface = surface
  ui.pendingConfirm = null
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.surface === surface)
  })
  render()
}

function renderV2Node(node, data, panelId, formBag = null) {
  if (!node || typeof node !== 'object') return null
  const type = node.type

  if (type === 'tabs') {
    const items = node.items ?? []
    const currentIdx = Math.min(ui.activeTabs[panelId] ?? 0, Math.max(0, items.length - 1))
    const bar = items.length > 1
      ? h('div', { class: 'v2-tabs-bar' }, items.map((tab, idx) =>
        h('button', {
          type: 'button',
          class: `v2-tab-btn${idx === currentIdx ? ' active' : ''}`,
          onClick: () => {
            ui.activeTabs[panelId] = idx
            renderPhone()
          },
        }, tab.label ?? `Tab ${idx + 1}`),
      ))
      : null
    const body = h('div', { class: 'v2-stack' }, (items[currentIdx]?.children ?? []).map(c => renderV2Node(c, data, panelId, formBag)))
    return h('div', { class: 'v2-stack' }, bar, body)
  }

  if (type === 'stack') {
    const style = resolveBinding(node.style, data) ?? {}
    return h('div', {
      class: 'v2-stack',
      'data-card': style.card,
      'data-gap': style.gap,
    }, (node.children ?? []).map(c => renderV2Node(c, data, panelId, formBag)))
  }

  if (type === 'row') {
    const style = resolveBinding(node.style, data) ?? {}
    if (Array.isArray(style.columns) && style.columns.length > 0) {
      return h('div', {
        class: 'v2-row-cols',
        style: { gridTemplateColumns: style.columns.map(w => `minmax(0, ${Number(w) || 1}fr)`).join(' ') },
      }, (node.children ?? []).map(c => renderV2Node(c, data, panelId, formBag)))
    }
    return h('div', {
      class: 'v2-row',
      style: style.align === 'center' ? { alignItems: 'center' } : undefined,
    }, (node.children ?? []).map(c => renderV2Node(c, data, panelId, formBag)))
  }

  if (type === 'grid') {
    const cols = Number(node.columns) || 2
    return h('div', {
      class: 'v2-grid',
      style: { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` },
    }, (node.children ?? []).map(c => renderV2Node(c, data, panelId, formBag)))
  }

  if (type === 'divider') return h('div', { class: 'v2-divider' })

  if (type === 'text') {
    const style = resolveBinding(node.style, data) ?? {}
    if (Array.isArray(node.spans) && node.spans.length > 0) {
      return h('p', {
        class: 'v2-text',
        'data-size': style.size,
        'data-weight': style.weight,
        'data-tone': node.tone,
        'data-color': style.color,
      }, node.spans.map(sp => h('span', {
        class: sp.color === 'accent' ? 'v2-span-accent' : undefined,
      }, String(resolveBinding(sp.text, data) ?? ''))))
    }
    const text = resolveBinding(node.text, data)
    if (!text) return null
    return h('p', {
      class: 'v2-text',
      'data-size': style.size,
      'data-weight': style.weight,
      'data-tone': node.tone,
      'data-color': style.color,
    }, String(text))
  }

  if (type === 'tag') {
    const text = resolveBinding(node.text, data)
    const tone = resolveBinding(node.tone, data)
    return h('span', { class: 'v2-tag', 'data-tone': tone }, String(text ?? ''))
  }

  if (type === 'progress') {
    const value = Number(resolveBinding(node.value, data) ?? 0)
    const max = Number(node.max ?? 100) || 100
    const pct = Math.max(0, Math.min(100, (value / max) * 100))
    const caption = resolveBinding(node.caption, data) ?? `${Math.round(pct)}%`
    const tone = resolveBinding(node.tone, data)
    if (node.shape === 'ring') {
      const r = 25
      const circ = 2 * Math.PI * r
      const offset = circ * (1 - pct / 100)
      const svgNS = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(svgNS, 'svg')
      svg.setAttribute('viewBox', '0 0 64 64')
      svg.setAttribute('class', 'v2-ring-svg')
      const track = document.createElementNS(svgNS, 'circle')
      track.setAttribute('cx', '32')
      track.setAttribute('cy', '32')
      track.setAttribute('r', String(r))
      track.setAttribute('class', 'v2-ring-track')
      const fill = document.createElementNS(svgNS, 'circle')
      fill.setAttribute('cx', '32')
      fill.setAttribute('cy', '32')
      fill.setAttribute('r', String(r))
      fill.setAttribute('class', 'v2-ring-fill')
      fill.setAttribute('stroke-dasharray', circ.toFixed(2))
      fill.setAttribute('stroke-dashoffset', offset.toFixed(2))
      svg.append(track, fill)
      return h('div', { class: 'v2-ring', 'data-tone': tone },
        h('div', { class: 'v2-ring-wrap' },
          svg,
          h('span', { class: 'v2-ring-val' }, String(caption)),
        ),
        node.label ? h('span', { class: 'v2-ring-label' }, node.label) : null,
      )
    }
    return h('div', { class: 'v2-progress', 'data-tone': tone },
      h('div', { class: 'v2-progress-head' },
        h('span', {}, node.label ?? ''),
        h('span', { class: 'v2-progress-caption' }, String(caption)),
      ),
      h('div', { class: 'v2-progress-track' },
        h('div', { class: 'v2-progress-fill', style: { width: `${pct}%` } }),
      ),
    )
  }

  if (type === 'keyValue') {
    const items = resolveBinding(node.items, data) ?? []
    if (!Array.isArray(items) || items.length === 0) {
      return h('div', { class: 'v2-node-empty' }, '暂无数据')
    }
    return h('div', { class: 'v2-kv' }, items.map(entry => {
      const label = Array.isArray(entry) ? entry[0] : (entry?.label ?? entry?.name ?? '')
      const value = Array.isArray(entry) ? entry[1] : (entry?.value ?? '')
      const tone = Array.isArray(entry) ? undefined : entry?.tone
      return h('div', { class: 'v2-kv-row' },
        h('span', { class: 'v2-kv-label' }, String(label)),
        h('span', { class: 'v2-kv-val', 'data-tone': tone }, String(value)),
      )
    }))
  }

  if (type === 'list') {
    const items = resolveBinding(node.items, data) ?? []
    if (!Array.isArray(items) || items.length === 0) {
      return h('div', { class: 'v2-node-empty' }, '暂无数据')
    }
    const iconGlyph = name => {
      if (name === 'account' || name === 'user') return '👤'
      if (name === 'check' || name === 'done') return '✓'
      if (name === 'warning') return '⚠'
      if (name === 'error') return '✕'
      if (name === 'chart') return '📊'
      return '•'
    }
    return h('div', { class: 'v2-list' }, items.map(item => {
      const clickable = Boolean(item?.action)
      const actId = typeof item?.action === 'string' ? item.action : item?.action?.id
      const actArgs = typeof item?.action === 'object' ? (item.action.args ?? {}) : {}
      const tag = clickable ? 'button' : 'div'
      return h(tag, {
        type: clickable ? 'button' : undefined,
        class: `v2-list-item${clickable ? ' clickable' : ''}`,
        'data-tone': item?.tone,
        onClick: clickable && actId ? () => { void triggerAction(panelId, actId, actArgs) } : undefined,
      },
      item?.icon ? h('span', { class: 'v2-list-icon', 'data-tone': item?.tone }, iconGlyph(item.icon)) : null,
      h('span', { class: 'v2-list-main' },
        h('span', { class: 'v2-list-title' }, String(item?.title ?? '')),
        item?.subtitle ? h('span', { class: 'v2-list-sub' }, String(item.subtitle)) : null,
      ),
      item?.trailing ? h('span', { class: 'v2-list-trailing', 'data-tone': item?.tone }, String(item.trailing)) : null,
      clickable ? h('span', { class: 'v2-list-chevron' }, '›') : null,
      )
    }))
  }

  if (type === 'callout') {
    const text = resolveBinding(node.text, data)
    const tone = resolveBinding(node.tone, data) ?? 'info'
    if (!text) return null
    const glyph = tone === 'good' ? '✓' : tone === 'warn' ? '⚠' : tone === 'bad' ? '✕' : 'ℹ'
    return h('div', { class: 'v2-callout', 'data-tone': tone },
      h('span', { class: 'v2-callout-icon' }, glyph),
      h('span', { class: 'v2-callout-text' }, String(text)),
    )
  }

  if (type === 'chart') {
    const categories = resolveBinding(node.categories, data) ?? []
    const series = resolveBinding(node.series, data) ?? []
    const unit = resolveBinding(node.unit, data) ?? ''
    const caption = resolveBinding(node.caption, data) ?? ''
    const values = Array.isArray(series?.[0]?.values) ? series[0].values : []
    if (!Array.isArray(categories) || categories.length === 0 || values.length === 0) {
      return h('div', { class: 'v2-chart-empty' },
        caption ? h('div', { class: 'v2-chart-caption' }, String(caption)) : null,
        h('div', { class: 'v2-node-empty' }, '暂无趋势数据'),
      )
    }
    const nums = values.map(v => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0))
    const maxVal = Math.max(...nums, 0.001)
    const peakIdx = nums.indexOf(Math.max(...nums))
    const midIdx = Math.floor((categories.length - 1) / 2)
    return h('div', { class: 'v2-chart' },
      h('div', { class: 'v2-chart-head' },
        h('span', { class: 'v2-chart-caption' }, String(caption)),
        unit ? h('span', { class: 'v2-chart-unit' }, `单位: ${unit}`) : null,
      ),
      h('div', { class: 'v2-chart-bars' }, nums.map((val, idx) => {
        const pct = Math.max(4, Math.round((val / maxVal) * 100))
        return h('div', {
          class: `v2-chart-bar-col${idx === peakIdx ? ' peak' : ''}`,
          title: `${categories[idx] ?? ''} · ${val}${unit}`,
        }, h('div', { class: 'v2-chart-bar', style: { height: `${pct}%` } }))
      })),
      h('div', { class: 'v2-chart-axis' },
        h('span', {}, String(categories[0] ?? '')),
        categories.length > 2 ? h('span', {}, String(categories[midIdx] ?? '')) : null,
        categories.length > 1 ? h('span', {}, String(categories[categories.length - 1] ?? '')) : null,
      ),
    )
  }

  if (type === 'select') {
    const opts = resolveBinding(node.options, data) ?? []
    const curVal = resolveBinding({ $: node.bind }, data) ?? ''
    return h('label', { class: 'v2-field' },
      node.label ? h('span', { class: 'v2-field-label' }, node.label) : null,
      h('select', {
        class: 'v2-select',
        value: String(curVal),
        onChange: e => {
          if (node.onChange) void triggerAction(panelId, node.onChange, { value: e.target.value })
        },
      }, opts.map(opt => h('option', { value: opt.value, selected: opt.value === curVal ? 'selected' : undefined }, opt.label))),
    )
  }

  if (type === 'segmented') {
    const opts = resolveBinding(node.options, data) ?? []
    const curVal = resolveBinding({ $: node.bind }, data)
    return h('div', { class: 'v2-field' },
      node.label ? h('span', { class: 'v2-field-label' }, node.label) : null,
      h('div', { class: 'v2-segmented' }, opts.map(opt =>
        h('button', {
          type: 'button',
          class: `v2-seg-btn${opt.value === curVal ? ' active' : ''}`,
          onClick: () => {
            if (node.onChange) void triggerAction(panelId, node.onChange, { value: opt.value })
          },
        }, opt.label),
      )),
    )
  }

  if (type === 'toggle') {
    const checked = Boolean(resolveBinding({ $: node.bind }, data))
    return h('label', { class: 'v2-toggle-row' },
      h('span', {}, node.label ?? ''),
      h('input', {
        type: 'checkbox',
        class: 'v2-switch',
        checked,
        onChange: e => {
          if (node.onChange) void triggerAction(panelId, node.onChange, { value: e.target.checked })
        },
      }),
    )
  }

  if (type === 'textField') {
    const initial = String(resolveBinding({ $: node.bind }, data) ?? '')
    const input = h('input', {
      type: 'text',
      class: 'v2-input',
      value: initial,
      placeholder: node.placeholder ?? '',
      maxlength: node.maxLength,
      required: node.required ? 'required' : undefined,
      onInput: e => {
        if (formBag && node.bind) formBag[node.bind] = e.target.value
        if (node.onChange) void triggerAction(panelId, node.onChange, { value: e.target.value })
      },
    })
    if (formBag && node.bind) formBag[node.bind] = initial
    return h('label', { class: 'v2-field' },
      node.label ? h('span', { class: 'v2-field-label' }, node.label) : null,
      input,
    )
  }

  if (type === 'form') {
    const bag = {}
    return h('form', {
      class: 'v2-form',
      onSubmit: e => {
        e.preventDefault()
        if (node.submit) void triggerAction(panelId, node.submit, { values: { ...bag } })
      },
    },
    ...(node.children ?? []).map(c => renderV2Node(c, data, panelId, bag)),
    h('button', { type: 'submit', class: 'v2-btn' }, node.submitLabel ?? node.label ?? 'Submit'),
    )
  }

  if (type === 'collapsible') {
    return h('details', { class: 'v2-collapsible', open: Boolean(node.expanded) },
      h('summary', {}, node.label ?? ''),
      h('div', { class: 'v2-collapsible-body' }, (node.children ?? []).map(c => renderV2Node(c, data, panelId, formBag))),
    )
  }

  if (type === 'accordion') {
    return h('div', { class: 'v2-accordion' }, (node.items ?? []).map(item =>
      h('details', { class: 'v2-acc-item' },
        h('summary', {}, item.label ?? ''),
        h('div', { class: 'v2-collapsible-body' }, (item.children ?? []).map(c => renderV2Node(c, data, panelId, formBag))),
      ),
    ))
  }

  if (type === 'confirm') {
    const confirmKey = `${panelId}:${node.id}`
    const asking = ui.pendingConfirm === confirmKey
    if (!asking) {
      return h('button', {
        type: 'button',
        class: 'v2-btn v2-btn-danger',
        onClick: () => {
          ui.pendingConfirm = confirmKey
          renderPhone()
        },
      }, node.confirmLabel ?? 'Confirm')
    }
    return h('div', { class: 'v2-actions' },
      h('button', {
        type: 'button',
        class: 'v2-btn',
        onClick: () => {
          ui.pendingConfirm = null
          renderPhone()
        },
      }, node.cancelLabel ?? 'Cancel'),
      h('button', {
        type: 'button',
        class: 'v2-btn v2-btn-danger',
        onClick: () => {
          ui.pendingConfirm = null
          void triggerAction(panelId, node.id, { confirmed: true })
        },
      }, node.confirmLabel ?? 'Confirm'),
    )
  }

  if (type === 'options') {
    const opts = resolveBinding(node.options, data) ?? []
    return h('div', { class: 'v2-options' }, opts.map(opt =>
      h('button', {
        type: 'button',
        class: 'v2-option-row',
        onClick: () => {
          if (node.id) void triggerAction(panelId, node.id, { value: opt.value })
        },
      },
      h('span', {}, opt.label),
      opt.description ? h('span', { class: 'v2-option-desc' }, opt.description) : null,
      ),
    ))
  }

  if (type === 'actions') {
    return h('div', { class: 'v2-actions' }, (node.items ?? []).map(item =>
      h('button', {
        type: 'button',
        class: 'v2-btn',
        onClick: () => { void triggerAction(panelId, item.action, {}) },
      }, item.label),
    ))
  }

  if (type === 'emptyState') {
    return h('div', { class: 'v2-empty' },
      h('div', { class: 'v2-empty-icon' }, node.icon === 'chart' ? '📊' : '👛'),
      h('div', { class: 'v2-empty-title' }, node.title ?? ''),
      node.message ? h('div', { class: 'v2-empty-msg' }, node.message) : null,
      node.action ? h('button', {
        type: 'button',
        class: 'v2-btn',
        onClick: () => { void triggerAction(panelId, node.action.action, {}) },
      }, node.action.label) : null,
    )
  }

  if (type === 'metric') {
    return h('div', { class: 'v2-metric' },
      h('span', { class: 'v2-metric-label' }, node.label ?? ''),
      h('span', { class: 'v2-metric-val' }, String(resolveBinding(node.value, data) ?? '—')),
      node.caption ? h('span', { class: 'v2-metric-cap' }, String(resolveBinding(node.caption, data) ?? '')) : null,
    )
  }

  if (type === 'table') {
    const cols = node.columns ?? []
    const rows = resolveBinding(node.rows, data) ?? []
    return h('div', { class: 'v2-table-wrap' },
      h('table', { class: 'v2-table' },
        h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, typeof c === 'string' ? c : c.label)))),
        h('tbody', {}, rows.length > 0
          ? rows.map(row => h('tr', {}, row.map(cell => h('td', {}, String(cell ?? '')))))
          : [h('tr', {}, h('td', { colspan: cols.length, style: { textAlign: 'center', color: 'var(--p-muted)' } }, '—'))],
        ),
      ),
    )
  }

  return h('div', { class: 'v2-text', 'data-color': 'amber' }, `[Unsupported v2 node: ${type}]`)
}

function localizedLabel(obj, locale) {
  if (!obj) return ''
  if (typeof obj === 'string') return obj
  const lang = /^zh/i.test(locale) ? 'zh' : 'en'
  return obj[lang] ?? obj.zh ?? obj.en ?? ''
}

function renderChatSlots(snap) {
  const contribs = snap.dshGoManifest?.contributes ?? {}
  const strip = snap.strips?.['go-quota']
  const sessionActions = contribs['session.actions'] ?? []
  const composerActions = contribs['composer.actions'] ?? []
  const composerTools = contribs['composer.tools'] ?? []

  const openEffect = effect => {
    if (effect?.type === 'open' && effect.page?.startsWith('panel:')) {
      setSurface(effect.page.slice('panel:'.length))
    }
  }

  return h('div', { class: 'chat-shell' },
    h('div', { class: 'v2-stack', 'data-card': 'surface', 'data-gap': 'S' },
      h('p', { class: 'v2-text', 'data-size': 'caption', 'data-tone': 'muted' }, '对话信息栏 · session.actions'),
      h('div', { class: 'chat-session-actions' }, sessionActions.map(item =>
        h('button', {
          type: 'button',
          class: 'slot-pill',
          onClick: () => openEffect(item.effect),
        }, `⚡ ${localizedLabel(item.label, snap.locale)}`),
      )),
    ),
    h('div', { class: 'chat-messages' },
      h('div', { class: 'chat-bubble user' }, '帮我检查一下今天 OpenCode Go 的配额和最近 7 天模型用量'),
      h('div', { class: 'chat-bubble assistant' }, '你可以直接点下方状态条打开 Go 控制台，或从加号工具栏进入账号池与用量面板。'),
    ),
    strip?.text
      ? h('button', {
        type: 'button',
        class: 'composer-strip',
        'data-tone': strip.tone,
        title: `composer.strip (长度 ${[...strip.text].length}/24)`,
        onClick: () => setSurface('go-console'),
      },
      h('img', { src: '/icon.png', alt: '' }),
      h('span', {}, strip.text),
      )
      : h('div', { class: 'composer-strip-hidden' }, 'composer.strip 已隐藏（showComposerQuota = false）'),
    composerActions.length > 0
      ? h('div', { class: 'chat-session-actions' }, composerActions.map(item =>
        h('button', {
          type: 'button',
          class: 'slot-pill',
          onClick: () => openEffect(item.effect),
        }, `⚙ ${localizedLabel(item.label, snap.locale)}`),
      ))
      : null,
    h('div', { class: 'composer-box' },
      h('button', {
        type: 'button',
        class: 'composer-plus',
        onClick: () => {
          ui.plusOpen = !ui.plusOpen
          renderPhone()
        },
      }, ui.plusOpen ? '×' : '+'),
      h('span', { class: 'composer-placeholder' }, '发送消息给 DSH…'),
    ),
    ui.plusOpen
      ? h('div', { class: 'plus-drawer' }, composerTools.map(tool =>
        h('button', {
          type: 'button',
          class: 'plus-tool',
          onClick: () => setSurface(tool.panel),
        },
        h('span', { style: { fontSize: '18px' } }, tool.icon === 'chart' ? '📊' : '👥'),
        h('span', {}, localizedLabel(tool.label, snap.locale)),
        ),
      ))
      : null,
  )
}

function formatNumberPreview(val, unit, locale) {
  const n = Number(val)
  if (!Number.isFinite(n)) return ''
  const zh = /^zh/i.test(locale)
  if (unit === 'ms') {
    if (n >= 60_000 && n % 60_000 === 0) return zh ? `${n / 60_000} 分钟` : `${n / 60_000} min`
    if (n >= 1_000 && n % 1_000 === 0) return zh ? `${n / 1_000} 秒` : `${n / 1_000} s`
    return `${n} ms`
  }
  if (unit === 'min') return zh ? `${n} 分钟` : `${n} min`
  if (unit === 's') return zh ? `${n} 秒` : `${n} s`
  return unit ? `${n} ${unit}` : ''
}

function renderConfigField(field, locale, isHidden = false) {
  const lang = /^zh/i.test(locale) ? 'zh' : 'en'
  const titleText = field.displayTitle?.[lang] ?? field.labelFallback
  const hintText = field.displayHint?.[lang] ?? localizedLabel(field.description, locale)
  const err = ui.configErrors[field.key]

  const commit = async nextVal => {
    const res = await apiPost('/api/config', { key: field.key, value: nextVal })
    if (res.ok) {
      delete ui.configErrors[field.key]
      if (res.snapshot) ui.snapshot = res.snapshot
      showToast(`${titleText} 已立即生效`)
    } else {
      ui.configErrors[field.key] = res.error ?? '校验失败'
    }
    render()
  }

  let control
  if (field.kind === 'toggle') {
    control = h('label', { class: 'v2-toggle-row' },
      h('span', { class: 'cfg-field-title' }, titleText),
      h('input', {
        type: 'checkbox',
        class: 'v2-switch',
        checked: Boolean(field.value),
        disabled: isHidden,
        onChange: e => { void commit(e.target.checked) },
      }),
    )
  } else if (field.kind === 'choice') {
    control = h('div', { class: 'v2-segmented' }, (field.choices ?? []).map(choice => {
      const choiceDesc = localizedLabel(field.choiceDescriptions?.[String(choice)], locale)
      return h('button', {
        type: 'button',
        class: `v2-seg-btn${field.value === choice ? ' active' : ''}`,
        disabled: isHidden,
        onClick: () => { void commit(choice) },
      }, choiceDesc || String(choice))
    }))
  } else if (field.kind === 'number') {
    const formatted = formatNumberPreview(field.value, field.unit, locale)
    control = h('div', { class: 'cfg-number-row' },
      h('input', {
        type: 'number',
        class: 'v2-input',
        value: field.value ?? '',
        min: field.min ?? undefined,
        max: field.max ?? undefined,
        step: field.step ?? undefined,
        disabled: isHidden,
        onChange: e => {
          const n = Number(e.target.value)
          if (!Number.isNaN(n)) void commit(n)
        },
      }),
      formatted ? h('span', { class: 'cfg-unit-pill' }, formatted) : null,
    )
  } else if (field.kind === 'credential') {
    control = h('div', { class: 'v2-row' },
      h('input', {
        type: 'text',
        class: 'v2-input',
        style: { flex: 1 },
        value: String(field.value ?? ''),
        disabled: isHidden,
        onChange: e => { void commit(e.target.value) },
      }),
    )
  } else if (field.kind === 'complex') {
    control = h('pre', { class: 'json-box', style: { maxHeight: '90px' } }, JSON.stringify(field.value, null, 2))
  } else {
    control = h('input', {
      type: 'text',
      class: 'v2-input',
      value: String(field.value ?? ''),
      disabled: isHidden,
      onChange: e => { void commit(e.target.value) },
    })
  }

  const badges = []
  if (ui.showConfigHints) {
    badges.push(h('span', { class: 'cfg-badge' }, field.key))
    if (isHidden) badges.push(h('span', { class: 'cfg-badge' }, field.role === 'credential-ref' ? 'credential-ref' : 'hidden()'))
    if (field.volatile) badges.push(h('span', { class: 'cfg-badge info' }, 'live'))
    if (!field.description && !isHidden) badges.push(h('span', { class: 'cfg-badge warn' }, '无 description'))
  }

  return h('div', { class: `cfg-field-card${isHidden ? ' cfg-hidden-card' : ''}` },
    field.kind === 'toggle'
      ? [
        control,
        badges.length ? h('div', { class: 'cfg-badges' }, ...badges) : null,
      ]
      : [
        h('div', { class: 'cfg-field-head' },
          h('span', { class: 'cfg-field-title' }, titleText),
          h('div', { class: 'cfg-badges' }, ...badges),
        ),
        control,
      ],
    hintText
      ? h('div', { class: 'cfg-desc' }, hintText)
      : h('div', { class: 'cfg-desc', style: { fontStyle: 'italic' } }, `key: ${field.key} · 默认: ${JSON.stringify(field.defaultValue)}`),
    err ? h('div', { class: 'cfg-error' }, err) : null,
  )
}

function renderPluginConfigPage(snap) {
  const cfg = snap.configPage
  const q = ui.configQuery.trim().toLowerCase()
  const matches = field => {
    if (!q) return true
    const text = [field.key, field.labelFallback, localizedLabel(field.description, snap.locale)].join(' ').toLowerCase()
    return text.includes(q)
  }

  const mainList = cfg.mainFields.filter(matches)
  const advList = cfg.foldedAdvanced.filter(matches)
  const hiddenList = cfg.hiddenFields.filter(matches)

  return h('div', { class: 'v2-stack' },
    cfg.configureAutoFalse
      ? h('div', { class: 'cfg-banner' },
        h('strong', {}, '此插件自带网页设置页（configure({ auto: false })）'),
        h('span', {}, 'DSH Go 会在页首提示「在网页版设置」，下方照常渲染所有未 hidden() 的 Config 字段。'),
      )
      : null,
    h('div', { class: 'cfg-toolbar' },
      h('input', {
        type: 'text',
        class: 'v2-input',
        placeholder: '搜索设置项 / 字段名…',
        value: ui.configQuery,
        onInput: e => {
          ui.configQuery = e.target.value
          renderPhone()
        },
      }),
    ),
    h('div', { class: 'v2-row' },
      h('button', {
        type: 'button',
        class: 'slot-pill',
        onClick: async () => {
          const next = snap.bridgeConfigMode === 'bridge' ? 'volatile-fallback' : 'bridge'
          const res = await apiPost('/api/options', { bridgeConfigMode: next })
          if (res.snapshot) { ui.snapshot = res.snapshot; render() }
        },
      }, snap.bridgeConfigMode === 'bridge' ? '模式: Bridge 完整配置' : '模式: Volatile 回落'),
      h('button', {
        type: 'button',
        class: 'slot-pill',
        onClick: () => {
          ui.showConfigHints = !ui.showConfigHints
          renderPhone()
        },
      }, ui.showConfigHints ? '隐藏诊断标签' : '显示诊断标签'),
      h('button', {
        type: 'button',
        class: 'slot-pill',
        onClick: () => {
          ui.showHiddenConfig = !ui.showHiddenConfig
          renderPhone()
        },
      }, ui.showHiddenConfig ? `隐藏 hidden() (${cfg.hiddenFields.length})` : `查看 hidden() (${cfg.hiddenFields.length})`),
    ),
    h('p', { class: 'v2-text', 'data-size': 'caption', 'data-tone': 'muted' },
      `可见字段 ${cfg.foldMeta.totalVisible} 个（主界面 ${cfg.mainFields.length} · 高级折叠 ${cfg.foldedAdvanced.length}）· allLive=${cfg.foldMeta.allLive ? 'true' : 'false'} → ${cfg.foldMeta.folded ? '自动折叠「高级」' : '未折叠'}`,
    ),
    ...mainList.map(field => renderConfigField(field, snap.locale, false)),
    advList.length > 0
      ? h('details', { class: 'v2-collapsible' },
        h('summary', {}, `高级 (${advList.length})`),
        h('div', { class: 'v2-collapsible-body' }, advList.map(field => renderConfigField(field, snap.locale, false))),
      )
      : null,
    ui.showHiddenConfig
      ? [
        h('div', { class: 'v2-divider' }),
        h('p', { class: 'v2-text', 'data-size': 'caption', 'data-tone': 'muted' }, `被 DSH_GO_HIDDEN_FIELDS 隐藏的字段（${hiddenList.length} 项，真机不可见）`),
        ...hiddenList.map(field => renderConfigField(field, snap.locale, true)),
      ]
      : null,
  )
}

function renderPhone() {
  const snap = ui.snapshot
  if (!snap) return
  const body = el('phoneBody')
  const titleEl = el('phoneTitle')
  const badgeEl = el('phoneBadge')
  body.innerHTML = ''

  if (ui.surface === 'chat-slots') {
    titleEl.textContent = snap.useSession ? '当前对话 · DSH Go' : '全局视图 · DSH Go'
    badgeEl.textContent = '原生插槽总览'
    body.append(renderChatSlots(snap))
    return
  }

  if (ui.surface === 'plugin-config') {
    titleEl.textContent = 'OpenCode Go · 插件设置'
    badgeEl.textContent = `plugin-config · rev ${snap.configPage.revision}`
    body.append(renderPluginConfigPage(snap))
    return
  }

  const panelSnap = snap.panels?.[ui.surface]
  const panelDecl = (snap.dshGoManifest?.contributes?.panels ?? []).find(p => p.id === ui.surface)
  titleEl.textContent = panelDecl ? localizedLabel(panelDecl.title, snap.locale) : ui.surface
  badgeEl.textContent = `插件内容 · ${ui.surface} · v${panelSnap?.view?.v ?? 1}`

  if (!panelSnap?.view) {
    body.append(h('div', { class: 'v2-empty' }, h('div', { class: 'v2-empty-title' }, '面板未注册')))
    return
  }
  const tree = renderV2Node(panelSnap.view, panelSnap.data ?? {}, ui.surface)
  if (tree) body.append(tree)
}

function renderInspector() {
  const snap = ui.snapshot
  const body = el('inspectorBody')
  if (!snap) return
  body.innerHTML = ''

  if (ui.inspectorTab === 'audit') {
    for (const check of snap.diagnostics.checks) {
      body.append(
        h('div', { class: 'check-item', 'data-level': check.level },
          h('div', { class: 'check-title' }, `[${check.area}] ${check.title}`),
          h('div', { class: 'check-detail' }, check.detail),
        ),
      )
    }
    for (const audit of Object.values(snap.diagnostics.panelAudits)) {
      body.append(
        h('div', { class: 'budget-card' },
          h('div', { class: 'budget-row' }, h('strong', {}, `面板预算: ${audit.panelId}`), h('span', {}, audit.brokenBindings.length ? `${audit.brokenBindings.length} 处断绑` : '绑定全部有效')),
          h('div', { class: 'budget-row' }, h('span', {}, '节点数 (max 120)'), h('strong', {}, `${audit.nodes} / ${audit.maxNodes}`)),
          h('div', { class: 'budget-row' }, h('span', {}, '树深度 (max 8)'), h('strong', {}, `${audit.depth} / ${audit.maxDepth}`)),
          h('div', { class: 'budget-row' }, h('span', {}, 'View JSON 体积'), h('strong', {}, `${audit.viewBytes} / ${audit.maxViewBytes} B`)),
          h('div', { class: 'budget-row' }, h('span', {}, 'Data JSON 体积'), h('strong', {}, `${audit.dataBytes} / ${audit.maxDataBytes} B`)),
        ),
      )
    }
    return
  }

  if (ui.inspectorTab === 'json') {
    const target = ui.surface === 'plugin-config'
      ? snap.configPage
      : ui.surface === 'chat-slots'
        ? { strips: snap.strips, dshGoManifest: snap.dshGoManifest }
        : snap.panels?.[ui.surface]
    body.append(h('pre', { class: 'json-box' }, JSON.stringify(target, null, 2)))
    return
  }

  if (snap.eventLog.length === 0) {
    body.append(h('p', { class: 'v2-text', 'data-tone': 'muted' }, '暂无交互事件，请在手机界面里点按按钮或修改设置。'))
    return
  }
  for (const item of snap.eventLog) {
    const time = new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false })
    const summary = item.kind === 'action'
      ? `${item.panelId} → ${item.actionId} (${item.durationMs}ms)`
      : item.kind === 'config-edit'
        ? `config.${item.key} = ${JSON.stringify(item.value)}`
        : `account.${item.command?.kind}`
    body.append(
      h('div', { class: 'log-item' },
        h('div', { class: 'log-head' }, h('span', {}, summary), h('span', {}, time)),
        h('div', { class: 'log-body' }, JSON.stringify(item.effects ?? item.error ?? item.command ?? item.payload ?? {}, null, 2)),
      ),
    )
  }
}

function renderChrome() {
  const snap = ui.snapshot
  if (!snap) return
  el('pkgMeta').textContent = `${snap.packageName} v${snap.version} · live hot-reload`

  const sel = el('scenarioSelect')
  if (sel.options.length === 0) {
    for (const sc of snap.scenarios) {
      const opt = h('option', { value: sc.id }, sc.label.zh)
      if (sc.id === 'live' && !snap.liveKeyAvailable) opt.textContent += '（未检测到 Key）'
      sel.append(opt)
    }
  }
  sel.value = snap.scenarioId
  el('localeSelect').value = snap.locale
  el('scopeSelect').value = snap.useSession ? 'session' : 'global'

  const c = snap.dshGoManifest?.contributes ?? {}
  const card = el('manifestCard')
  card.innerHTML = ''
  card.append(
    h('strong', {}, 'dshGo v1 清单摘要'),
    h('div', {}, 'panels: ', h('code', {}, String(c.panels?.length ?? 0)), ' · strip: ', h('code', {}, String(c['composer.strip']?.length ?? 0))),
    h('div', {}, 'actions: ', h('code', {}, String(c['composer.actions']?.length ?? 0)), ' · tools: ', h('code', {}, String(c['composer.tools']?.length ?? 0))),
    h('div', {}, 'session.actions: ', h('code', {}, String(c['session.actions']?.length ?? 0))),
  )
}

function render() {
  renderChrome()
  renderPhone()
  renderInspector()
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => setSurface(btn.dataset.surface))
  })
  document.querySelectorAll('.insp-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      ui.inspectorTab = btn.dataset.tab
      document.querySelectorAll('.insp-tab').forEach(b => b.classList.toggle('active', b === btn))
      renderInspector()
    })
  })
  el('phoneBackBtn').addEventListener('click', () => setSurface('chat-slots'))
  el('phoneRefreshBtn').addEventListener('click', async () => {
    const res = await fetch('/api/state')
    ui.snapshot = await res.json()
    render()
    showToast('已刷新快照')
  })
  el('scenarioSelect').addEventListener('change', async e => {
    const res = await apiPost('/api/scenario', { scenarioId: e.target.value })
    if (res.snapshot) { ui.snapshot = res.snapshot; render() }
  })
  el('localeSelect').addEventListener('change', async e => {
    const res = await apiPost('/api/options', { locale: e.target.value })
    if (res.snapshot) { ui.snapshot = res.snapshot; render() }
  })
  el('scopeSelect').addEventListener('change', async e => {
    const res = await apiPost('/api/options', { useSession: e.target.value === 'session' })
    if (res.snapshot) { ui.snapshot = res.snapshot; render() }
  })
  el('viewportSelect').addEventListener('change', e => {
    const [w, ht] = e.target.value.split('x')
    const frame = el('phoneFrame')
    frame.style.width = `${w}px`
    frame.style.height = `${ht}px`
    el('phoneViewportTag').textContent = `${w}×${ht}`
  })
  el('fontScaleSelect').addEventListener('change', e => {
    el('phoneFrame').style.setProperty('--p-scale', e.target.value)
  })
  el('themeBtn').addEventListener('click', () => {
    const frame = el('phoneFrame')
    const next = frame.getAttribute('data-phone-theme') === 'dark' ? 'light' : 'dark'
    frame.setAttribute('data-phone-theme', next)
    el('themeBtn').textContent = next === 'dark' ? '浅色主题' : '深色主题'
  })
}

function connectSSE() {
  const pill = el('connPill')
  const es = new EventSource('/api/events')
  es.onopen = () => {
    pill.setAttribute('data-live', 'true')
    pill.querySelector('span').textContent = '热重载已连接'
  }
  es.onmessage = event => {
    const msg = JSON.parse(event.data)
    if (msg.type === 'state' && msg.snapshot) {
      ui.snapshot = msg.snapshot
      render()
    }
  }
  es.onerror = () => {
    pill.setAttribute('data-live', 'false')
    pill.querySelector('span').textContent = '重载中…'
  }
}

bindEvents()
fetch('/api/state').then(r => r.json()).then(snap => {
  ui.snapshot = snap
  render()
  connectSSE()
})
