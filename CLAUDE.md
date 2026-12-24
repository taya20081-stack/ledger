# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

「存摺記帳」— a single-user personal finance PWA (Traditional Chinese UI), served by GitHub Pages from `main` at `https://taya20081-stack.github.io/ledger/`. No build step or package.json. Local write regressions can be checked with `node --test tests/local-writes.test.cjs`. The whole app is the inline `<script>` in `index.html` (~5,800 very long lines, minified-style code). The user communicates in 繁體中文; UI strings, comments and commit messages are in 繁體中文.

## 手機 UI／UX 開發

涉及介面或操作流程的變更，以 **iPhone 16 Pro（402 × 874）** 為唯一的手機開發及驗證基準。尺寸、驗證項目和設計指南以 [AGENTS.md](AGENTS.md) 為準。

## Commands

There is no build/lint/test tooling. Useful checks:

```bash
# Syntax-check the inline app script (extract <script> blocks without src, then node --check)
python3 -c "import re;s=open('index.html',encoding='utf-8').read();open('/tmp/app.js','w').write('\n;\n'.join(re.findall(r'<script(?![^>]*src)[^>]*>(.*?)</script>',s,re.S)))" && node --check /tmp/app.js
```

- Smoke test in a browser: Playwright can open `file:///…/index.html` directly (Firebase CDN may be blocked in sandboxes; that's expected). Use the iPhone 16 Pro viewport specified in [手機 UI／UX 開發規範](AGENTS.md).
- Lines are extremely long — `grep -n` output gets truncated; use Python `s.find(...)` / slicing to inspect context instead of trusting an empty grep.

## Release convention (every app change)

1. Bump the version in **both** `index.html` (`window.APP_VER='v4.0.N'`, ~line 830) and `sw.js` (`const CACHE='passbook-ledger-v4.0.N'`). The SW cache name is what forces clients to pick up the new `index.html`; forgetting it leaves users on the old version.
2. Commit message format: `v4.0.N: <繁中描述>` (v3.0.x and v2.0.x are historical).
3. GitHub Actions bots commit `prices.json`, `rates.json`, `push-sent.json` to `main` several times a day — fetch/merge before pushing to avoid rejected pushes.

## Architecture (index.html)

Code is organized by `/* ================= section ================= */` banners (utilities, constants, storage, state, recurring & installments, record building, pages, render, editor, actions, events, boot, cloud sync, …). Key pieces:

- **State**: `S` = persisted state (`recs`, `byId`, `accts`, `cats`, `budgets`, `rules`, `tpls`, `rates`, `settings`, `sellers`) plus UI state (`view`, `stack`, `month`…). `D` = derived data rebuilt by `recompute()` (`D.live` = non-deleted records, `D.acct`, `D.bal`, …).
- **Writes**: records go through `mutate(add=[], del=[])` (stamps `r.u`, persists to IndexedDB, queues cloud push). Everything else is a whole-value KV saved with `saveKV(key)`. After changes call `scheduleRender()` / `render(true)`.
- **Record shape** (short keys): `id a(account id) t('支出'|'收入'|transfer types…) c s(category/subcategory) m(amount, signed) f(fee, negative) d n(name) sh(shop) dt(YYYY-MM-DD) tm(HH:MM) p(project) ds(desc) tg(source tag: 'claude'|'ap'…) g(group/rule id) cu xr(foreign currency/rate) u(updated ms) x(deleted flag)`. Recurring-rule generated records have ids `<ruleId>_<n>_<k>`.
- **UI**: `PAGES[name]()` returns `{head, body, …}`; `render()` draws the top of `S.stack` or `S.view`. All clicks dispatch via `data-act="…"` to handlers in the `ACT` object.
- **Local storage**: IndexedDB `ledger-pwa` (stores `rec`, `kv`); falls back to in-memory.
- **Recent activity log**: `mutate` calls `actLogAdd` to keep the latest 30 changes (source/action/amount, one entry per `g` group) in the local-only KV `actlog` (not in `SYNC_KEYS`); `processInbox` sets `actSource` while executing a command. The notification sheet shows the newest five via `recentActivityHTML()`.
- **Cloud sync** (`Cloud` object, Firebase compat SDK 10.12.2, project `money-app-54e0d`; config in `window.FIREBASE_CONFIG`): `users/{uid}/mon/{YYYY-MM}` holds records (per-record last-writer-wins by `u`), `users/{uid}/kv/{key}` holds `{j: JSON, u}` for each key in `SYNC_KV`. `kv/botinfo` (written by the app) and `kv/notify` (push subscriptions + scheduled reminders) are read by GitHub Actions. Cloud is disabled when `window.__ARTIFACT__` is set.

### Claude inbox (how Claude edits the user's data)

PR #49 also provides a read-only CLI for Claude Code environments that already have the ledger bot identity configured. Use `node scripts/claude-ledger-search.cjs` and send the query as JSON over standard input. A date, month, or both range boundaries are required. For example, use `{"date":"2026-12-01","merchant":"商家名稱"}`. Interpret dates in Taiwan time and ask for the missing period before running the query. Reads need no app grant but are limited to Taiwan-time month M-1 to M+3 (5 months, enforced by `firebase/firestore.rules` too); outside it the script returns `date_out_of_window` — tell the user instead of retrying. Limit one task to at most three searches. Display at most five matches. Use the existing bot identity from managed environment variables and keep credentials out of the prompt, query JSON and tool output. A denied read means the search could not be completed.

Claude writes directly with `node scripts/claude-ledger-write.cjs` (README「Claude 直寫帳本」; `operation:"app"` runs the App's own inbox logic in headless Chrome, so changes to `executeInbox` affect it — run `node --test tests/claude-app-write.test.cjs`). The inbox remains the fallback: Claude can submit write commands through Firestore `users/{uid}/inbox/{id}`. The app processes them in `processInbox()` (comment block above it documents the protocol), waits for cloud confirmation, then tries to delete the doc. Supported `kind`s: `exp`/`inc` (new record; `rep` makes a recurring rule; `sp` = splits), `edit`/`del` (match by `dt` + `n` [+ `tm`, `a`, `oamt`] — must match exactly 1 record), `inst`, `transfer` (paired 轉出/轉入 between two accounts; `a`/`a2` are account **ids** from `kv/botinfo`; Claude and ChatGPT both may send it), `bal` (adjust an account to a target balance — App computes the diff via `balAt(acctId, dt, tm)` since Claude can't read balances; `amt` is always the target, never the diff), `updrule`, `delrule`, `rensub`, `clrshop`, `mvproj`, `renproj`, `hold`, `gold`, `osshop`, `px` (US prices from the Action), and `src:'ap'` (Apple Pay shortcut). The Firestore transaction sets the owner-only `_ledgerInbox` marker before local effects. Only the claimant starts execution. The app marks the document `completed` after cloud acknowledgement so any updated device can retry deletion. An interrupted or uncertain command remains reserved for review. Use deterministic ids derived from `ib_<docId>` (e.g. installments use `ib_<docId>_i<n>`). Apply the rules and mixed-version rollout procedure in `README.md` before enabling the release. Full field reference for every `kind`: `README.md`; cross-AI write rules (multi-category purchases must merge into one `g` group via `sp` or a shared `gid`): `ai-rules.md`. When adding a new command, update three places: the protocol comment above `processInbox()`, `README.md`'s table, and the user's own 記帳 Claude skill (not in this repo).

## GitHub Actions (`.github/workflows/`)

Workflows use inline Python and validation/publishing helpers in `scripts/`; secrets `OWNER_UID`, `BOT_EMAIL`, `BOT_PASSWORD`, `VAPID_PRIVATE` sign in a bot Firebase account.

- `prices.yml` — TWSE/TPEx closing prices → `prices.json` (`{d, u, p:{code:[name, close, cur?, date?]}}`, public). US stocks (tickers from `kv/botinfo`) are fetched from Yahoo/Stooq and written **only** to the private inbox as `kind:'px'`, never to the repo. Gold → `p.GOLD` (Taiwan Bank 黃金存摺本行買進 per gram). The parser tries HTTP, then bounded Playwright. It retains the last official quote and its source timestamp when unavailable. TWSE and TPEx quotes update independently using each source’s reported trading date. Taiwan quotes run at 14:10 and 17:40 Taipei time on weekdays, and a manual dispatch refreshes them only with the refresh_taiwan input enabled. `rates.yml` is also invoked through `workflow_call`.
- `rates.yml` — Taiwan Bank cash-buy FX rates → `rates.json` (`{d:{date:{CUR:rate}}, updated, source}`). The Taiwan Bank CSV is usually blocked by the same challenge; data in practice comes from the FinMind fallback (same Taiwan Bank `cash_buy` figures).
- `push.yml` — reads `kv/notify`, sends due Web Push reminders, logs sent hashes to `push-sent.json`.

The app fetches `prices.json` / `rates.json` from `raw.githubusercontent.com/.../main/`, so they take effect without an app release.
