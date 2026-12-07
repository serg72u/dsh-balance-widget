/**
 * Остаток средств аккаунта DeepSeek для левой панели DSH.
 *
 * Источник — тот же, что у экрана «Настройки → Аккаунт»: Platform Web API
 * `GET https://platform.deepseek.com/api/v0/users/get_user_summary` с заголовком
 * `x-dsh-auth-token`. Токен аккаунта берётся из записи хранилища credentials
 * `deepseek-account-platform/default` — той же, что использует dsh-deepseek-account.
 *
 * Наружу отдаются только суммы: токен не логируется и не покидает сервер.
 *
 * @module dsh-balance-widget
 */

export const name = 'balance-widget'
export const inject = ['webServer', 'credentials']

/** Единственный путь, который обслуживает плагин: только чтение. */
export const BALANCE_PATH = '/onec/balance'

/** Запись аккаунта DeepSeek в хранилище credentials. */
const ACCOUNT_RECORD = 'deepseek-account-platform/default'
/** Адрес сводки аккаунта Platform Web. */
const SUMMARY_URL = 'https://platform.deepseek.com/api/v0/users/get_user_summary'

/** Таймаут запроса к Platform. */
const REQUEST_TIMEOUT_MS = 15_000
/** Кэш: сводка аккаунта не меняется чаще, чем раз в минуту. */
const CACHE_TTL_MS = 60_000

/** Токен аккаунта из записи credentials; undefined, если вход не выполнен. */
async function readAccountToken(credentials) {
  try {
    const record = await credentials.readRecord(ACCOUNT_RECORD)
    const token = typeof record?.payload?.token === 'string' ? record.payload.token.trim() : ''
    return token === '' ? undefined : token
  } catch {
    return undefined
  }
}

/** Кошельки из ответа Platform: сумма приводится к числу, строка сохраняется как есть. */
function wallets(list) {
  if (!Array.isArray(list)) return []
  return list
    .map(row => ({
      currency: typeof row?.currency === 'string' ? row.currency : '',
      balance: Number(row?.balance),
    }))
    .filter(row => row.currency !== '' && Number.isFinite(row.balance))
}

/** Сводка аккаунта: основная и бонусная части. Значение может лежать в data.biz_data. */
function parseSummary(body) {
  const payload = body?.data?.biz_data ?? body?.data ?? body
  return {
    normal: wallets(payload?.normal_wallets),
    bonus: wallets(payload?.bonus_wallets),
  }
}

/** Один запрос сводки аккаунта. Ошибки не содержат токена. */
async function fetchSummary(token, fetchImpl) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  timeout.unref?.()
  try {
    const response = await fetchImpl(SUMMARY_URL, {
      headers: { 'x-dsh-auth-token': token, accept: 'application/json' },
      redirect: 'manual',
      signal: controller.signal,
    })
    if (response.status === 401) return { status: 'expired' }
    if (!response.ok) return { status: 'error', reason: 'HTTP_' + response.status }
    const body = await response.json()
    const parsed = parseSummary(body)
    if (!parsed.normal.length && !parsed.bonus.length) return { status: 'error', reason: 'NO_WALLETS' }
    return { status: 'ready', ...parsed }
  } catch (error) {
    return { status: 'error', reason: error?.name === 'AbortError' ? 'TIMEOUT' : 'UNREACHABLE' }
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Установить эндпоинт остатка средств.
 * @param {object} ctx - контекст Cordis профиля.
 * @returns {Function} остановка.
 */
export function installBalanceWidget(ctx) {
  let cache

  /** Снимок с минутным кэшем. */
  const snapshot = async () => {
    const now = Date.now()
    if (cache && now - cache.at < CACHE_TTL_MS) return cache.value
    const token = await readAccountToken(ctx.credentials)
    const deepseek = token === undefined
      ? { status: 'signed-out' }
      : await fetchSummary(token, globalThis.fetch)
    const value = { ok: true, observedAt: now, deepseek }
    cache = { at: now, value }
    return value
  }

  /**
   * Только свои страницы: чужой Origin не должен читать сводку через браузер.
   * Запрос без Origin (curl, тесты) допускается — он не несёт чужой cookie.
   */
  const sameOrigin = request => {
    const origin = request.headers?.origin
    if (typeof origin !== 'string' || origin === '') return true
    try {
      const host = request.headers?.host
      return typeof host === 'string' && new URL(origin).host === host
    } catch {
      return false
    }
  }

  const handler = async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(JSON.stringify(body))
    }
    if (request.method !== 'GET') return send(405, { ok: false })
    if (!sameOrigin(request)) return send(403, { ok: false })
    try {
      return send(200, await snapshot())
    } catch {
      return send(500, { ok: false })
    }
  }

  return ctx.inject(['webServer'], scope => scope.effect(() => scope.webServer.register({
    kind: 'exact',
    path: BALANCE_PATH,
    handler,
  })))
}

export function apply(ctx) {
  ctx.effect(() => installBalanceWidget(ctx), 'balance-widget: эндпоинт остатка средств')
}
