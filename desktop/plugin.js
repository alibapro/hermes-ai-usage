// AI Usage — token & cost dashboard per provider (Claude, Gemini, GPT, ...).
// Data: GET /api/plugins/ai-usage/summary (dashboard/plugin_api.py, reads every profile's state.db read-only).
import {
  host,
  useQuery,
  profileColor,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  PALETTE_AREA,
  PANES_AREA
} from '@hermes/plugin-sdk'
import { useState, useEffect } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ROUTE = '/ai-usage'
const LIMITS_ROUTE = '/ai-limits'
let CTX = null

// ── formatting ────────────────────────────────────────────────────────────────
const nf = new Intl.NumberFormat('ru-RU')
const fmtTok = n => {
  n = n || 0
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' B'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + ' M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + ' K'
  return String(n)
}
const fmtUsd = n => '$' + (n || 0).toFixed(n >= 100 ? 0 : 2)
const colorOf = id => {
  try {
    const c = profileColor(id)
    if (typeof c === 'string' && c) return c
  } catch {}
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360
  return `hsl(${h} 65% 55%)`
}
const BILLING = {
  subscription: { text: 'подписка', hint: 'OAuth-вход: оплачивается подпиской, стоимость — оценка по API-тарифу' },
  api_key: { text: 'API-ключ', hint: 'Оплата по факту использования API' },
  unknown: { text: '—', hint: '' }
}
const STATUS = s =>
  s === 'ok' ? '✓ ok' : s === 'exhausted' ? '⛔ лимит исчерпан' : s ? s : '—'

// ── small UI pieces ───────────────────────────────────────────────────────────
const muted = { color: 'var(--ui-text-tertiary)' }
const border = '1px solid var(--ui-stroke-secondary)'

function Card({ label, value, sub }) {
  return jsxs('div', {
    style: { border, borderRadius: 10, padding: '12px 14px', minWidth: 150, flex: '1 1 150px' },
    children: [
      jsx('div', { style: { ...muted, fontSize: 12 }, children: label }),
      jsx('div', { style: { fontSize: 22, fontWeight: 600, marginTop: 4 }, children: value }),
      sub ? jsx('div', { style: { ...muted, fontSize: 11, marginTop: 2 }, children: sub }) : null
    ]
  })
}

function Bar({ parts, total, height = 8 }) {
  return jsx('div', {
    style: { display: 'flex', height, borderRadius: 4, overflow: 'hidden', background: 'var(--ui-stroke-secondary)' },
    children: parts
      .filter(p => p.value > 0)
      .map((p, i) =>
        jsx('div', { key: i, title: `${p.label}: ${nf.format(p.value)}`, style: { width: `${(p.value / (total || 1)) * 100}%`, background: p.color } })
      )
  })
}

function Section({ title, children, right }) {
  return jsxs('section', {
    style: { marginTop: 22 },
    children: [
      jsxs('div', {
        style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 8 },
        children: [jsx('h3', { style: { fontSize: 14, fontWeight: 600, margin: 0 }, children: title }), right || null]
      }),
      children
    ]
  })
}

const th = { textAlign: 'left', fontWeight: 500, padding: '6px 8px', borderBottom: border, ...muted, fontSize: 12, whiteSpace: 'nowrap' }
const td = { padding: '6px 8px', borderBottom: border, fontSize: 13, whiteSpace: 'nowrap' }
const num = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }

function Table({ head, rows, numericFrom = 1 }) {
  return jsx('div', {
    style: { overflowX: 'auto' },
    children: jsxs('table', {
      style: { width: '100%', borderCollapse: 'collapse' },
      children: [
        jsx('thead', { children: jsx('tr', { children: head.map((h, i) => jsx('th', { key: i, style: i >= numericFrom ? { ...th, textAlign: 'right' } : th, children: h })) }) }),
        jsx('tbody', { children: rows.map((r, ri) => jsx('tr', { key: ri, children: r.map((c, ci) => jsx('td', { key: ci, style: ci >= numericFrom ? num : td, children: c })) })) })
      ]
    })
  })
}

// ── daily chart (stacked columns, pure divs → follows theme & resizes) ────────
function Daily({ daily, providers }) {
  const ids = providers.map(p => p.id)
  const max = Math.max(1, ...daily.map(d => Object.values(d.by_provider).reduce((a, b) => a + b, 0)))
  return jsxs('div', {
    children: [
      jsx('div', {
        style: { display: 'flex', alignItems: 'flex-end', gap: 2, height: 140, borderBottom: border },
        children: daily.map(d => {
          const tot = Object.values(d.by_provider).reduce((a, b) => a + b, 0)
          return jsx('div', {
            key: d.day,
            title: `${d.day}: ${fmtTok(tot)} токенов\n` + ids.filter(id => d.by_provider[id]).map(id => `${id}: ${fmtTok(d.by_provider[id])}`).join('\n'),
            style: { flex: 1, minWidth: 3, height: `${(tot / max) * 100}%`, display: 'flex', flexDirection: 'column-reverse', borderRadius: '3px 3px 0 0', overflow: 'hidden' },
            children: ids.filter(id => d.by_provider[id]).map(id =>
              jsx('div', { key: id, style: { height: `${(d.by_provider[id] / (tot || 1)) * 100}%`, background: colorOf(id) } })
            )
          })
        })
      }),
      jsxs('div', {
        style: { display: 'flex', justifyContent: 'space-between', ...muted, fontSize: 11, marginTop: 4 },
        children: [jsx('span', { children: daily[0]?.day }), jsx('span', { children: daily[daily.length - 1]?.day })]
      })
    ]
  })
}

// ── page ──────────────────────────────────────────────────────────────────────
const RANGES = [
  [1, '24 ч'],
  [7, '7 дней'],
  [30, '30 дней'],
  [90, '90 дней'],
  [0, 'всё время']
]

function UsagePage() {
  const [days, setDays] = useState(() => CTX?.storage.get('days', 30) ?? 30)
  const pick = d => {
    setDays(d)
    CTX?.storage.set('days', d)
  }
  const q = useQuery({
    queryKey: ['ai-usage', 'summary', days],
    queryFn: () => CTX.rest(`/summary?days=${days}`),
    refetchInterval: 30000
  })

  const header = jsxs('div', {
    style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
    children: [
      jsxs('div', {
        children: [
          jsx('h2', { style: { fontSize: 18, fontWeight: 600, margin: 0 }, children: 'Использование AI' }),
          jsx('div', { style: { ...muted, fontSize: 12 }, children: 'Токены и оценка стоимости по провайдерам, все профили Hermes' })
        ]
      }),
      jsxs('div', {
        style: { display: 'flex', gap: 4, alignItems: 'center' },
        children: [
          ...RANGES.map(([d, label]) =>
            jsx('button', {
              key: d,
              type: 'button',
              onClick: () => pick(d),
              style: {
                padding: '4px 10px',
                borderRadius: 6,
                fontSize: 12,
                border,
                cursor: 'pointer',
                background: 'transparent',
                color: days === d ? 'var(--ui-accent)' : 'var(--ui-text-secondary)',
                borderColor: days === d ? 'var(--ui-accent)' : 'var(--ui-stroke-secondary)'
              },
              children: label
            })
          ),
          jsx('button', {
            type: 'button',
            title: 'Обновить',
            onClick: () => q.refetch(),
            style: { padding: '4px 8px', borderRadius: 6, fontSize: 12, border, cursor: 'pointer', background: 'transparent', color: 'var(--ui-text-secondary)' },
            children: q.isFetching ? '…' : '⟳'
          })
        ]
      })
    ]
  })

  let body
  if (q.isLoading) body = jsx('div', { style: { ...muted, marginTop: 24 }, children: 'Загрузка…' })
  else if (q.error || !q.data)
    body = jsxs('div', {
      style: { marginTop: 24, fontSize: 13 },
      children: [
        jsx('div', { children: 'Не удалось получить данные от backend-плагина.' }),
        jsx('div', { style: { ...muted, marginTop: 6 }, children: String(q.error?.message || q.error || '') }),
        jsx('div', { style: { ...muted, marginTop: 6 }, children: 'Проверьте: hermes plugins enable ai-usage, затем перезапустите gateway.' })
      ]
    })
  else {
    const d = q.data
    const t = d.totals
    const provs = d.providers
    const paid = provs.filter(p => p.billing !== 'subscription').reduce((a, p) => a + p.cost, 0)
    const subEq = provs.filter(p => p.billing === 'subscription').reduce((a, p) => a + p.cost, 0)
    const maxTot = Math.max(1, ...provs.map(p => p.total))

    body = jsxs('div', {
      children: [
        jsxs('div', {
          style: { display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 16 },
          children: [
            jsx(Card, { label: 'Всего токенов', value: fmtTok(t.total), sub: `вход ${fmtTok(t.input)} · выход ${fmtTok(t.output)} · кэш ${fmtTok(t.cache_read + t.cache_write)}` }),
            jsx(Card, { label: 'API-запросов', value: nf.format(t.calls), sub: `${t.sessions} сессий` }),
            jsx(Card, { label: 'Оплата по API (оценка)', value: fmtUsd(paid), sub: 'провайдеры с API-ключом' }),
            jsx(Card, { label: 'Подписки: эквивалент API', value: fmtUsd(subEq), sub: 'не списывается, входит в подписку' })
          ]
        }),

        jsx(Section, {
          title: 'По провайдерам',
          children: jsx('div', {
            style: { display: 'flex', flexDirection: 'column', gap: 10 },
            children: provs.map(p =>
              jsxs('div', {
                key: p.id,
                style: { border, borderRadius: 10, padding: '10px 12px' },
                children: [
                  jsxs('div', {
                    style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
                    children: [
                      jsx('span', { style: { width: 10, height: 10, borderRadius: 3, background: colorOf(p.id), flex: 'none' } }),
                      jsx('span', { style: { fontWeight: 600, fontSize: 14 }, children: p.label }),
                      jsx('span', {
                        title: BILLING[p.billing]?.hint,
                        style: { fontSize: 11, padding: '1px 6px', borderRadius: 4, border, ...muted },
                        children: BILLING[p.billing]?.text
                      }),
                      ...p.credentials.map((c, i) =>
                        jsx('span', {
                          key: i,
                          title: `${c.label} · ${c.auth_type}` + (c.failure_reason ? ` · последняя ошибка: ${c.failure_reason}` : ''),
                          style: { fontSize: 11, ...muted, color: c.last_status === 'exhausted' ? 'var(--ui-danger, var(--ui-accent))' : 'var(--ui-text-tertiary)' },
                          children: STATUS(c.last_status)
                        })
                      ),
                      jsx('span', { style: { marginLeft: 'auto', fontSize: 13, fontVariantNumeric: 'tabular-nums' }, children: `${fmtTok(p.total)} ток · ${p.calls} запр · ${fmtUsd(p.cost)}${p.billing === 'subscription' ? '*' : ''}` })
                    ]
                  }),
                  jsx('div', { style: { marginTop: 8, width: `${Math.max(2, (p.total / maxTot) * 100)}%` }, children:
                    jsx(Bar, {
                      total: p.total,
                      parts: [
                        { label: 'вход', value: p.input, color: colorOf(p.id) },
                        { label: 'выход', value: p.output, color: 'var(--ui-accent)' },
                        { label: 'кэш (чтение)', value: p.cache_read, color: 'var(--ui-text-quaternary)' },
                        { label: 'кэш (запись)', value: p.cache_write, color: 'var(--ui-text-tertiary)' }
                      ]
                    })
                  }),
                  jsx('div', { style: { ...muted, fontSize: 11, marginTop: 4 }, children:
                    `вход ${nf.format(p.input)} · выход ${nf.format(p.output)} · reasoning ${nf.format(p.reasoning)} · кэш чтение ${nf.format(p.cache_read)} · кэш запись ${nf.format(p.cache_write)} · сессий ${p.sessions}` })
                ]
              })
            )
          })
        }),

        jsx(Section, { title: 'Токены по дням', children: jsx(Daily, { daily: d.daily, providers: provs }) }),

        jsx(Section, {
          title: 'По моделям',
          children: jsx(Table, {
            numericFrom: 2,
            head: ['Модель', 'Провайдер', 'Запросы', 'Вход', 'Выход', 'Кэш', 'Всего', '$ (оценка)'],
            rows: d.models.map(m => [m.model, m.provider_label, nf.format(m.calls), fmtTok(m.input), fmtTok(m.output), fmtTok(m.cache_read + m.cache_write), fmtTok(m.total), fmtUsd(m.cost)])
          })
        }),

        jsx(Section, {
          title: 'По профилям (агентам)',
          children: jsx(Table, {
            head: ['Профиль', 'Запросы', 'Всего токенов', '$ (оценка)'],
            rows: d.profiles.map(p => [p.profile, nf.format(p.calls), fmtTok(p.total), fmtUsd(p.cost)])
          })
        }),

        jsxs('div', {
          style: { ...muted, fontSize: 11, marginTop: 18, lineHeight: 1.5 },
          children: [
            jsx('div', { children: '* Для подписок (Claude Pro/Max, ChatGPT) — стоимость по публичным API-тарифам, фактически не списывается. Лимиты подписок у провайдера здесь не видны.' }),
            jsx('div', { children: `Источник: ${d.stores.length} хранилищ (${d.stores.join(', ')}) · обновлено ${new Date(d.generated_at * 1000).toLocaleTimeString('ru-RU')}` }),
            d.errors?.length ? jsx('div', { children: 'Ошибки чтения: ' + d.errors.join('; ') }) : null
          ]
        })
      ]
    })
  }

  return jsx('div', {
    className: 'h-full',
    style: { overflowY: 'auto' },
    children: jsxs('div', { style: { padding: '20px 24px 40px', maxWidth: 1100 }, children: [header, body] })
  })
}


// ── AI Limits (live) ──────────────────────────────────────────────────────────
const STATE = {
  blocked: { text: 'ЛИМИТ ИСЧЕРПАН', color: '#ef4444' },
  partial: { text: 'ЧАСТИЧНО ОГРАНИЧЕН', color: '#f59e0b' },
  recovered: { text: 'ВОССТАНОВЛЕН', color: '#22c55e' },
  ok: { text: 'ДОСТУПЕН', color: '#22c55e' },
  no_credentials: { text: 'НЕТ КЛЮЧА', color: 'var(--ui-text-quaternary)' }
}
const stateOf = s => STATE[s] || { text: String(s || '—').toUpperCase(), color: 'var(--ui-text-tertiary)' }
const fDur = sec => {
  sec = Math.max(0, Math.floor(sec))
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s2 = sec % 60
  if (d) return `${d}д ${h}ч ${m}м`
  if (h) return `${h}ч ${String(m).padStart(2, '0')}м ${String(s2).padStart(2, '0')}с`
  return `${m}м ${String(s2).padStart(2, '0')}с`
}
const fAgo = ts => (ts ? fDur(Date.now() / 1000 - ts) + ' назад' : '—')
const fClock = ts => (ts ? new Date(ts * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—')
const WIN_LABEL = { '1h': '1 час', '5h': '5 часов', '24h': '24 часа', '7d': '7 дней' }

function useNow() {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

function Countdown({ until, now }) {
  const left = until - now
  if (left <= 0) return jsx('span', { style: { color: '#22c55e' }, children: 'сброшен — можно пробовать' })
  return jsxs('span', { style: { fontVariantNumeric: 'tabular-nums' }, children: ['сброс через ', jsx('b', { children: fDur(left) }), jsx('span', { style: muted, children: ` (${fClock(until)})` })] })
}

function LimitCard({ p, now, active }) {
  const st = stateOf(p.state)
  const maxTok = Math.max(1, ...Object.values(p.windows).map(w => w.tokens))
  return jsxs('div', {
    style: { border, borderLeft: `4px solid ${st.color}`, borderRadius: 10, padding: '12px 14px' },
    children: [
      jsxs('div', {
        style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
        children: [
          jsx('span', { style: { width: 10, height: 10, borderRadius: 5, background: st.color, boxShadow: `0 0 6px ${st.color}` } }),
          jsx('span', { style: { fontWeight: 600, fontSize: 15 }, children: p.label }),
          jsx('span', { style: { fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: st.color }, children: st.text }),
          jsx('span', { style: { fontSize: 11, padding: '1px 6px', borderRadius: 4, border, ...muted }, children: BILLING[p.billing]?.text || p.billing }),
          active ? jsx('span', { style: { fontSize: 11, padding: '1px 6px', borderRadius: 4, border: '1px solid var(--ui-accent)', color: 'var(--ui-accent)' }, children: 'активный' }) : null,
          jsx('span', { style: { marginLeft: 'auto', ...muted, fontSize: 12 }, children: 'последний запрос: ' + fAgo(p.last_used) })
        ]
      }),
      ...p.credentials.map((c, i) =>
        jsxs('div', {
          key: i,
          style: { marginTop: 8, fontSize: 12.5, lineHeight: 1.55 },
          children: [
            jsxs('div', {
              children: [
                jsx('span', { style: muted, children: `${c.label} · ${c.auth_type === 'oauth' ? 'вход в аккаунт' : 'API-ключ'} · запросов через ключ: ${c.request_count ?? 0}` }),
              ]
            }),
            c.state === 'blocked'
              ? jsxs('div', {
                  style: { color: '#ef4444' },
                  children: [
                    `⛔ ${c.last_error_code || ''} ${c.failure_reason === 'rate_limit' ? 'превышен лимит запросов' : c.failure_reason || ''} · `,
                    c.last_error_reset_at ? jsx(Countdown, { until: c.last_error_reset_at, now }) : 'время сброса неизвестно'
                  ]
                })
              : null,
            c.state === 'recovered' ? jsx('div', { style: { color: '#22c55e' }, children: `✓ лимит сброшен ${fClock(c.last_error_reset_at)} — Hermes снова может использовать ключ` }) : null,
            ...Object.entries(c.active_model_cooldowns || {}).map(([m, t]) =>
              jsxs('div', { key: m, style: { color: '#f59e0b' }, children: [`⏳ модель ${m} на паузе (${(c.model_cooldown_kinds || {})[m] || 'cooldown'}) · `, jsx(Countdown, { until: t, now })] })
            ),
            c.last_error_message && c.state !== 'ok'
              ? jsx('div', { style: { ...muted, fontSize: 11.5, marginTop: 2, whiteSpace: 'normal' }, children: c.last_error_message })
              : null,
            c.state === 'ok' && c.failure_reason
              ? jsx('div', { style: { ...muted, fontSize: 11.5 }, children: `последняя ошибка в прошлом: ${c.failure_reason === 'rate_limit' ? 'лимит запросов' : c.failure_reason === 'auth' ? 'авторизация' : c.failure_reason} — сейчас работает` })
              : null
          ]
        })
      ),
      jsx('div', {
        style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginTop: 10 },
        children: Object.entries(p.windows).map(([k, w]) =>
          jsxs('div', {
            key: k,
            style: { border, borderRadius: 8, padding: '6px 8px' },
            children: [
              jsx('div', { style: { ...muted, fontSize: 11 }, children: 'за ' + (WIN_LABEL[k] || k) }),
              jsx('div', { style: { fontSize: 14, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }, children: fmtTok(w.tokens) }),
              jsx('div', { style: { ...muted, fontSize: 11 }, children: `${w.calls} запросов` }),
              jsx('div', { style: { marginTop: 4 }, children: jsx(Bar, { total: maxTok, height: 4, parts: [{ label: k, value: w.tokens, color: st.color }] }) })
            ]
          })
        )
      })
    ]
  })
}

function LimitsPage() {
  const now = useNow()
  const q = useQuery({ queryKey: ['ai-usage', 'limits'], queryFn: () => CTX.rest('/limits'), refetchInterval: 5000 })
  const d = q.data
  const blocked = d ? d.providers.filter(p => p.state === 'blocked').length : 0
  const header = jsxs('div', {
    style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
    children: [
      jsxs('div', {
        children: [
          jsxs('h2', {
            style: { fontSize: 18, fontWeight: 600, margin: 0, display: 'flex', alignItems: 'center', gap: 8 },
            children: ['Лимиты AI', jsx('span', { title: 'обновляется каждые 5 с', style: { width: 8, height: 8, borderRadius: 4, background: q.error ? '#ef4444' : '#22c55e', boxShadow: '0 0 6px #22c55e' } })]
          }),
          jsx('div', { style: { ...muted, fontSize: 12 }, children: d ? (blocked ? `${blocked} провайдер(а) упёрлись в лимит` : 'Все провайдеры доступны') + ` · обновлено ${fAgo(d.generated_at)}` : 'Состояние ключей и подписок в реальном времени' })
        ]
      }),
      jsx('button', { type: 'button', onClick: () => host.navigate(ROUTE), style: { padding: '4px 10px', borderRadius: 6, fontSize: 12, border, cursor: 'pointer', background: 'transparent', color: 'var(--ui-text-secondary)' }, children: 'Подробная статистика →' })
    ]
  })
  let body
  if (!d && q.isLoading) body = jsx('div', { style: { ...muted, marginTop: 20 }, children: 'Загрузка…' })
  else if (!d) body = jsx('div', { style: { marginTop: 20, fontSize: 13 }, children: 'Нет данных: ' + String(q.error?.message || q.error || '') })
  else
    body = jsxs('div', {
      children: [
        jsx('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16 }, children: d.providers.map(p => jsx(LimitCard, { key: p.id, p, now, active: p.id === d.active_provider })) }),
        jsx('div', { style: { ...muted, fontSize: 11, marginTop: 16, lineHeight: 1.5 }, children:
          'Статус берётся из пула ключей Hermes: он обновляется, когда провайдер отвечает ошибкой лимита (429) и сообщает время сброса. Остаток квоты подписок Claude/ChatGPT провайдеры не отдают — для них показан расход за скользящие окна 1ч / 5ч / 24ч / 7д.' })
      ]
    })
  return jsx('div', { className: 'h-full', style: { overflowY: 'auto' }, children: jsxs('div', { style: { padding: '20px 24px 40px', maxWidth: 1000 }, children: [header, body] }) })
}

// ── compact left-panel widget ─────────────────────────────────────────────────
const SHORT = { anthropic: 'Claude', gemini: 'Gemini', google: 'Gemini', 'openai-codex': 'GPT', openai: 'GPT API', nvidia: 'NVIDIA' }

const WLABEL = { 'Current session': '5 ч', Session: 'Сессия', 'Current week': 'Неделя', Weekly: 'Неделя', 'Opus week': 'Opus нед.', 'Sonnet week': 'Sonnet нед.' }
function QuotaBar({ w, now }) {
  const pct = Math.max(0, Math.min(100, w.used_percent || 0))
  const col = pct >= 90 ? '#ef4444' : pct >= 70 ? '#f59e0b' : '#22c55e'
  const left = w.reset_at ? w.reset_at - now : 0
  return jsxs('div', {
    style: { marginTop: 4 },
    title: `${w.label}: использовано ${pct.toFixed(0)}%` + (w.reset_at ? `
сброс ${fClock(w.reset_at)}` : ''),
    children: [
      jsxs('div', {
        style: { display: 'flex', fontSize: 10.5, ...muted, fontVariantNumeric: 'tabular-nums' },
        children: [
          jsx('span', { style: { width: 46, flex: 'none' }, children: WLABEL[w.label] || w.label }),
          jsx('span', { style: { color: col, fontWeight: 600 }, children: pct.toFixed(0) + '%' }),
          jsx('span', { style: { marginLeft: 'auto' }, children: left > 0 ? '↻ ' + fDur(left) : '' })
        ]
      }),
      jsxs('div', {
        style: { position: 'relative', height: 5, marginTop: 2, borderRadius: 3, background: 'var(--ui-stroke-secondary)', overflow: 'hidden' },
        children: [
          jsx('div', { style: { width: `${pct}%`, height: '100%', background: col, borderRadius: 3, transition: 'width .6s' } }),
          ...[25, 50, 75].map(t => jsx('span', { key: t, style: { position: 'absolute', left: `${t}%`, top: 0, bottom: 0, width: 1, background: 'var(--ui-text-quaternary)', opacity: 0.35 } }))
        ]
      })
    ]
  })
}

function LimitsMini() {
  const now = useNow()
  const [open, setOpen] = useState(() => CTX?.storage.get('mini-open', true) ?? true)
  const toggle = () => { setOpen(!open); CTX?.storage.set('mini-open', !open) }
  const q = useQuery({ queryKey: ['ai-usage', 'limits'], queryFn: () => CTX.rest('/limits'), refetchInterval: 5000 })
  const qa = useQuery({ queryKey: ['ai-usage', 'account'], queryFn: () => CTX.rest('/account'), refetchInterval: 60000 })
  const acct = qa.data?.providers || {}
  const provs = q.data?.providers || []
  const bad = provs.filter(p => p.state === 'blocked' || p.state === 'partial')
  const head = jsxs('button', {
    type: 'button', onClick: toggle, title: open ? 'Свернуть' : 'Развернуть',
    style: { display: 'flex', alignItems: 'center', gap: 6, width: '100%', background: 'transparent', border: 0, padding: '6px 10px', cursor: 'pointer', color: 'var(--ui-text-secondary)', fontSize: 12, fontWeight: 600, textAlign: 'left' },
    children: [
      jsx('span', { style: { display: 'inline-block', width: 10, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }, children: '›' }),
      'Лимиты AI',
      jsx('span', { style: { marginLeft: 'auto', display: 'flex', gap: 3 }, children: provs.map(p => jsx('span', { key: p.id, title: `${SHORT[p.id] || p.label}: ${stateOf(p.state).text}`, style: { width: 7, height: 7, borderRadius: 4, background: stateOf(p.state).color } })) }),
      bad.length ? jsx('span', { style: { color: '#ef4444', fontSize: 11 }, children: bad.length }) : null
    ]
  })
  const maxTok = Math.max(1, ...provs.map(p => p.windows['5h'].tokens))
  const quotaOf = p => {
    for (const c of p.credentials || []) {
      const m = /limit:\s*(\d+)\s*requests?\s*per\s*(day|hour|minute)/i.exec(c.last_error_message || '')
      if (m) {
        const per = m[2].toLowerCase()
        const used = per === 'day' ? p.windows['24h'].calls : per === 'hour' ? p.windows['1h'].calls : null
        if (used != null) return { used, limit: +m[1], per: per === 'day' ? 'день' : 'час' }
      }
    }
    return null
  }
  const rows = !open ? null : jsx('div', {
    style: { padding: '0 10px 8px', display: 'flex', flexDirection: 'column', gap: 7 },
    children: q.error && !provs.length
      ? jsx('div', { style: { ...muted, fontSize: 11 }, children: 'нет данных' })
      : provs.map(p => {
          const st = stateOf(p.state)
          const c = (p.credentials || []).find(x => x.state === 'blocked') || (p.credentials || [])[0] || {}
          const mc = Object.values(c.active_model_cooldowns || {})[0]
          const until = c.state === 'blocked' ? c.last_error_reset_at : mc
          const left = until ? until - now : 0
          const qt = quotaOf(p)
          const aw = ((acct[p.id] || {}).windows || []).filter(w => w.used_percent != null && w.scope === 'account')
          const tok = p.windows['5h'].tokens
          let pct, label, fill, exact
          if (until && left > 0) {
            pct = 100; fill = st.color; exact = true
            label = '⏳ ' + fDur(left)
          } else if (aw.length) {
            const mx = Math.max(...aw.map(w => w.used_percent))
            pct = mx; exact = true; fill = mx >= 90 ? '#ef4444' : mx >= 70 ? '#f59e0b' : '#22c55e'
            label = (acct[p.id].plan ? acct[p.id].plan + ' · ' : '') + `${fmtTok(tok)} / 5ч`
          } else if (qt) {
            pct = Math.min(100, (100 * qt.used) / qt.limit); exact = true
            fill = pct >= 90 ? '#ef4444' : pct >= 70 ? '#f59e0b' : '#22c55e'
            label = `${qt.used}/${qt.limit} в ${qt.per}`
          } else {
            pct = (100 * tok) / maxTok; exact = false
            fill = st.color
            label = `${fmtTok(tok)} / 5ч`
          }
          return jsxs('div', {
            key: p.id,
            onClick: () => host.navigate(LIMITS_ROUTE),
            title: (c.last_error_message || st.text) + (exact ? '' : '\nШкала: доля от самого активного провайдера за 5 ч (провайдер не сообщает размер квоты)'),
            style: { cursor: 'pointer' },
            children: [
              jsxs('div', {
                style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 },
                children: [
                  jsx('span', { style: { width: 7, height: 7, borderRadius: 4, flex: 'none', background: st.color, boxShadow: p.state === 'blocked' ? `0 0 5px ${st.color}` : 'none' } }),
                  jsx('span', { style: { fontWeight: 500 }, children: SHORT[p.id] || p.label }),
                  jsx('span', { style: { marginLeft: 'auto', fontVariantNumeric: 'tabular-nums', color: until && left > 0 ? st.color : 'var(--ui-text-tertiary)', fontSize: 11 }, children: label })
                ]
              }),
              ...(aw.length ? aw.map(w => jsx(QuotaBar, { key: w.label, w, now })) : [
              jsxs('div', {
                key: 'rel',
                style: { position: 'relative', height: 5, marginTop: 3, borderRadius: 3, background: 'var(--ui-stroke-secondary)', overflow: 'hidden' },
                children: [
                  jsx('div', {
                    style: {
                      width: `${Math.max(pct > 0 ? 2 : 0, pct)}%`, height: '100%', borderRadius: 3, transition: 'width .6s',
                      background: exact ? fill : `repeating-linear-gradient(90deg, ${fill} 0 6px, transparent 6px 8px)`,
                      opacity: exact ? 1 : 0.75
                    }
                  }),
                  ...[25, 50, 75].map(t => jsx('span', { key: t, style: { position: 'absolute', left: `${t}%`, top: 0, bottom: 0, width: 1, background: 'var(--ui-text-quaternary)', opacity: 0.35 } }))
                ]
              })
              ])
            ]
          })
        })
  })
  return jsxs('div', { style: { height: '100%', overflowY: 'auto', borderTop: border }, children: [head, rows] })
}

export default {
  id: 'ai-usage',
  name: 'AI Usage',
  register(ctx) {
    CTX = ctx
    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: ROUTE }, render: () => jsx(UsagePage, {}) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: ROUTE, label: 'AI Usage', codicon: 'graph' } },
      {
        id: 'limits-mini',
        area: PANES_AREA,
        title: 'Лимиты AI',
        data: { placement: 'left', dock: { pane: 'sessions', pos: 'bottom' }, height: '240px' },
        render: () => jsx(LimitsMini, {})
      },
      { id: 'limits-page', area: ROUTES_AREA, data: { path: LIMITS_ROUTE }, render: () => jsx(LimitsPage, {}) },
      { id: 'limits-nav', area: SIDEBAR_NAV_AREA, data: { path: LIMITS_ROUTE, label: 'AI Limits', codicon: 'dashboard' } },
      { id: 'limits-open', area: PALETTE_AREA, data: { id: 'ai-usage.limits', label: 'AI Limits: живой монитор лимитов', keywords: ['limit', 'лимит', 'rate', '429', 'claude', 'gemini', 'gpt'], run: () => host.navigate(LIMITS_ROUTE) } },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: { id: 'ai-usage.open', label: 'AI Usage: открыть дашборд токенов', keywords: ['usage', 'tokens', 'токены', 'claude', 'gemini', 'gpt', 'cost'], run: () => host.navigate(ROUTE) }
      }
    ])
  }
}
