# AI Usage & Limits — плагин для Hermes Desktop

Показывает, сколько токенов ушло на каждого AI-провайдера (Claude, Gemini, GPT/Codex, NVIDIA и др.), и в реальном времени — не упёрся ли провайдер в лимит.

## Что добавляет

| Где | Что |
|---|---|
| Левое меню → **AI Usage** | Токены, запросы и оценка стоимости по провайдерам, моделям, профилям; график по дням; периоды 24ч / 7 / 30 / 90 дней / всё время |
| Левое меню → **AI Limits** | Статус каждого ключа/подписки, таймер до сброса лимита, модели на паузе, расход за 1ч / 5ч / 24ч / 7д |
| Под списком чатов → **Лимиты AI** | Сворачиваемый мини-виджет: цветные точки, шкалы, обратный отсчёт; **реальные квоты подписок** Claude (5 ч и неделя) и ChatGPT (сессия/неделя) в % с таймером сброса |
| Ctrl+K | `AI Usage`, `AI Limits` |

Шкалы: **сплошная** — точное значение (лимит исчерпан или провайдер сообщил размер квоты, напр. Gemini free tier), **штриховая** — расход относительно самого активного провайдера (Claude/ChatGPT не отдают размер квоты подписки).

## Установка

В Hermes Desktop откройте ссылку:

```
hermes://plugin/install?repo=alibapro/hermes-ai-usage&enable=1
```

или в терминале:

```bash
hermes plugins install alibapro/hermes-ai-usage
hermes plugins enable ai-usage
```

## Приватность

Статистика токенов считается локально: плагин читает (read-only) `state.db` каждого профиля и статус пула ключей из `auth.json`, токены и ключи сам не читает и не выводит.

Квоты подписок (Claude 5 ч / неделя, ChatGPT) запрашиваются через встроенный в Hermes API `agent.account_usage.fetch_account_usage` — тот же, что у Settings → Usage. Hermes сам обращается к `api.anthropic.com/api/oauth/usage` и `chatgpt.com` со своим OAuth-токеном, не чаще раза в минуту; плагин получает только проценты и время сброса.

## Устройство

```
plugin.yaml              манифест пакета
__init__.py              пустой register() (агентской части нет)
dashboard/manifest.json  backend: /api/plugins/ai-usage/
dashboard/plugin_api.py  GET /summary?days=N, GET /limits, GET /account
dashboard/usage_core.py  агрегация (stdlib, можно запускать отдельно: python usage_core.py 30)
desktop/plugin.js        UI: страницы, пункты меню, панель-виджет
```

Важно: не закрывайте виджет «Лимиты AI» крестиком — Hermes выключит весь плагин. Сворачивайте кликом по заголовку.

## Лицензия

MIT
