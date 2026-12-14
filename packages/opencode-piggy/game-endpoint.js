// @ts-check
/** 通用游戏协议的本机客户端；不加载游戏模块、不读写游戏存档。 */
import { join } from 'node:path'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { Agent, request } from 'node:http'
import { gameDirectories } from './paths.js'
import { verifyPrivateWorkFileAsync } from './work-files.js'

const JSON_LIMIT = 1024
const BATCH_RESPONSE_LIMIT = 262144
const REQUEST_MS = 10000
const HEALTH_MS = 5000
const CLIENT_MAX_BATCH = 256

/** @typedef {{port:number, token:string, identity:string}} EndpointInfo */
/** @typedef {{ok:true, status:'applied'|'duplicate'|'ignored', disposition:'applied'|'ignored', id?:string}} EventSuccess */
/** @typedef {{ok:false, status:number, reason:string, id?:string, retryAfterMs?:number}} EventFailure */
/** @typedef {EventSuccess | EventFailure} BatchItemResult */

/** @param {string | string[] | undefined} headerValue */
function parseRetryAfterMs(headerValue) {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue
  const parsed = Number.parseInt(String(raw ?? '').trim(), 10)
  const seconds = Number.isFinite(parsed) && parsed > 0 ? Math.min(3600, parsed) : 60
  return seconds * 1000
}

/** @param {string} message @param {number} status @param {Record<string, any>} [extra] */
function statusError(message, status, extra = {}) {
  return Object.assign(new Error(message), { status }, extra)
}

/** @param {import('./paths.js').GameDiscovery} discovery */
export function createGameEndpoint(discovery) {
  const agent = new Agent({ keepAlive: true, maxSockets: 2, keepAliveMsecs: 5000 })
  let verifiedIdentity = ''
  /** @type {EndpointInfo | null} */
  let cachedEndpoint = null
  /** @type {number | null} */
  let cachedBatchLimit = null

  function invalidate() {
    cachedEndpoint = null
    cachedBatchLimit = null
  }

  async function readDiscovery(directory) {
    const path = join(directory, 'endpoint.json')
    const stat = await lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > JSON_LIMIT) throw new Error('invalid game endpoint discovery')
    const nextIdentity = `${path}:${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`
    if (cachedEndpoint && cachedEndpoint.identity === nextIdentity) return cachedEndpoint
    if (verifiedIdentity !== nextIdentity) {
      await verifyPrivateWorkFileAsync(path)
      verifiedIdentity = nextIdentity
    }
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    let value
    try {
      const data = Buffer.alloc(JSON_LIMIT + 1)
      const { bytesRead } = await file.read(data, 0, data.length, 0)
      if (bytesRead > JSON_LIMIT) throw new Error('invalid game endpoint discovery')
      value = JSON.parse(data.subarray(0, bytesRead).toString('utf8'))
    } finally { await file.close() }
    if (!value || value.version !== 1 || value.role !== 'piggy-work-events' || !Number.isInteger(value.port) ||
        value.port < 1 || value.port > 65535 || typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token)) {
      throw new Error('invalid game endpoint discovery')
    }
    cachedEndpoint = { port: value.port, token: value.token, identity: nextIdentity }
    cachedBatchLimit = null
    return cachedEndpoint
  }

  async function discover() {
    if (cachedEndpoint) return cachedEndpoint
    for await (const directory of gameDirectories(discovery)) {
      try { return await readDiscovery(directory) } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
      }
    }
    throw Object.assign(new Error('game endpoint not found'), { code: 'ENOENT' })
  }

  /**
   * @param {EndpointInfo} endpoint
   * @param {'GET'|'POST'} method
   * @param {string} path
   * @param {string | null} payload
   * @param {number} responseLimit
   * @param {number} timeoutMs
   */
  function sendJson(endpoint, method, path, payload, responseLimit, timeoutMs) {
    /** @type {Record<string, string | number>} */
    const headers = { authorization: `Bearer ${endpoint.token}` }
    if (payload !== null) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = Buffer.byteLength(payload)
    }
    let deadline
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1',
        port: endpoint.port,
        path,
        method,
        agent,
        maxHeaderSize: 4096,
        headers,
      }, response => {
        const chunks = []
        let size = 0
        response.on('data', chunk => {
          size += chunk.length
          if (size > responseLimit) { req.destroy(new Error('invalid game response')); return }
          chunks.push(chunk)
        })
        response.on('error', reject)
        response.on('end', () => {
          const status = response.statusCode ?? 0
          if (status === 429) {
            return reject(statusError('game status 429', 429, { retryAfterMs: parseRetryAfterMs(response.headers['retry-after']) }))
          }
          if (status !== 200) return reject(statusError(`game status ${status}`, status))
          try {
            const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers['content-type'] ?? '') || !value) {
              throw new Error('invalid game response')
            }
            resolve(value)
          } catch {
            reject(new Error('invalid game response'))
          }
        })
      })
      deadline = setTimeout(() => req.destroy(new Error('game timeout')), timeoutMs)
      req.once('close', () => clearTimeout(deadline))
      req.on('error', reject)
      if (payload !== null) req.end(payload)
      else req.end()
    }).finally(() => clearTimeout(deadline))
  }

  /** @param {EndpointInfo} endpoint @returns {Promise<number>} */
  async function resolveBatchLimit(endpoint) {
    if (cachedBatchLimit !== null) return cachedBatchLimit
    try {
      const health = await sendJson(endpoint, 'GET', '/health', null, JSON_LIMIT, HEALTH_MS)
      if (health && health.ok === true && health.role === 'piggy-work-events' &&
          Number.isInteger(health.batchLimit) && health.batchLimit >= 2) {
        cachedBatchLimit = Math.min(CLIENT_MAX_BATCH, health.batchLimit)
      } else {
        cachedBatchLimit = 1
      }
    } catch (error) {
      if (error?.status === 401 || error?.status === 403 || ['ECONNREFUSED', 'ECONNRESET'].includes(error?.code)) {
        invalidate()
        throw error
      }
      cachedBatchLimit = 1
    }
    return cachedBatchLimit
  }

  /** 兼容旧版 dsh-piggy（status 字段）与新版 Rust piggy（accepted/duplicate 字段）。
   * @param {any} value
   * @returns {EventSuccess}
   */
  function normalizeSuccess(value) {
    if (!value || value.ok !== true) throw new Error('invalid game response')
    if (['applied', 'duplicate', 'ignored'].includes(value.status)) {
      return {
        ...value,
        disposition: value.disposition === 'ignored' ? 'ignored' : 'applied',
      }
    }
    if (typeof value.accepted === 'boolean' && typeof value.duplicate === 'boolean') {
      return {
        ...value,
        status: value.duplicate ? 'duplicate' : 'applied',
        disposition: 'applied',
      }
    }
    throw new Error('invalid game response')
  }

  /** @param {EndpointInfo} endpoint @param {import('./protocol.js').WorkEvent} event */
  async function postSingle(endpoint, event) {
    const payload = JSON.stringify({ version: 1, source: 'opencode', id: event.id, type: event.type, at: event.at })
    const value = await sendJson(endpoint, 'POST', '/events', payload, JSON_LIMIT, REQUEST_MS)
    return normalizeSuccess(value)
  }

  /** @param {EndpointInfo} endpoint @param {import('./protocol.js').WorkEvent[]} events @returns {Promise<BatchItemResult[]>} */
  async function postBatch(endpoint, events) {
    const payload = JSON.stringify({
      version: 1,
      events: events.map(event => ({ version: 1, source: 'opencode', id: event.id, type: event.type, at: event.at })),
    })
    const value = await sendJson(endpoint, 'POST', '/events/batch', payload, BATCH_RESPONSE_LIMIT, REQUEST_MS)
    if (value.ok !== true || !Array.isArray(value.results) || value.results.length !== events.length) {
      throw new Error('invalid game response')
    }
    return value.results.map(item => (item && item.ok === true ? normalizeSuccess(item) : item))
  }

  /** @param {unknown} error */
  function shouldInvalidate(error) {
    const code = /** @type {any} */ (error)?.code
    const status = /** @type {any} */ (error)?.status
    return ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(code) || status === 401 || status === 403
  }

  return {
    /** 单条投递接口，保持兼容；超时覆盖响应正文，只有游戏提交确认才算成功。
     * @param {import('./protocol.js').WorkEvent} event
     */
    async receive(event) {
      const endpoint = await discover()
      try {
        return await postSingle(endpoint, event)
      } catch (error) {
        if (shouldInvalidate(error)) invalidate()
        throw error
      }
    },

    /** 批量投递：游戏支持 /events/batch 时一次事务提交整批，旧版自动回退单条。
     * @param {import('./protocol.js').WorkEvent[]} events
     * @returns {Promise<{mode: 'batch'|'single', results: BatchItemResult[]}>}
     */
    async receiveBatch(events) {
      if (events.length === 0) return { mode: 'batch', results: [] }
      const endpoint = await discover()
      const limit = await resolveBatchLimit(endpoint)
      if (limit >= 2 && events.length >= 2) {
        try {
          return { mode: 'batch', results: await postBatch(endpoint, events) }
        } catch (error) {
          if (error?.status === 404) {
            cachedBatchLimit = 1
          } else {
            if (shouldInvalidate(error)) invalidate()
            throw error
          }
        }
      }
      if (events.length === 1) {
        try {
          const single = await postSingle(endpoint, events[0])
          return { mode: limit >= 2 ? 'batch' : 'single', results: [{ ...single, id: events[0].id }] }
        } catch (error) {
          if (shouldInvalidate(error)) invalidate()
          throw error
        }
      }
      /** @type {BatchItemResult[]} */
      const results = []
      for (const event of events) {
        try {
          const single = await postSingle(endpoint, event)
          results.push({ ...single, id: event.id })
        } catch (error) {
          if (error?.status === 422 || error?.status === 409) {
            results.push({ ok: false, id: event.id, status: error.status, reason: error.message })
            continue
          }
          if (shouldInvalidate(error)) invalidate()
          throw error
        }
      }
      return { mode: 'single', results }
    },

    /** 探测当前批量上限；未连接时不抛错，默认返回 256 供收集。 */
    batchSize() {
      return cachedBatchLimit !== null && cachedBatchLimit >= 2 ? cachedBatchLimit : CLIENT_MAX_BATCH
    },

    close() {
      invalidate()
      agent.destroy()
    },
  }
}
