/**
 * The loopback HTTP endpoint the toast buttons and the fallback foreground
 * watcher call back into.
 *
 * It binds to an ephemeral port on 127.0.0.1 and requires the per-run token in
 * every URL, so another local process cannot forge an approval decision.
 */
import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'

/**
 * @param {object} options
 * @param {object} options.state shared runtime state (`token`, `port`, `server`, `disposed`).
 * @param {object} options.log logger.
 * @param {(focused:boolean)=>void} options.onState foreground report from the watcher.
 * @param {(decision:string, id:string)=>void} options.onDecision a toast button outcome.
 * @param {(port:number)=>void} [options.onListening] called once the port is bound.
 */
export function createLoopbackServer({ state, log, onState, onDecision, onListening }) {
  const tokenMatches = (candidate) => {
    if (typeof candidate !== 'string' || candidate === '') return false
    const expected = Buffer.from(state.token, 'utf8')
    const actual = Buffer.from(candidate, 'utf8')
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  }

  const respond = (response, status, body = '') => {
    try {
      response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
      response.end(body)
    } catch {
      // The client is gone; nothing to do.
    }
  }

  const handleRequest = (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (!tokenMatches(url.searchParams.get('t') ?? '')) {
        respond(response, 403)
        return
      }
      const kind = url.pathname.replace(/^\/+/, '')
      if (kind === 'state') {
        onState(url.searchParams.get('f') === '1')
        respond(response, 200, 'ok')
        return
      }
      if (kind === 'allow' || kind === 'deny' || kind === 'focus') {
        const id = url.searchParams.get('i') ?? ''
        onDecision(kind === 'allow' ? 'allow' : kind === 'deny' ? 'deny' : 'focus', id)
        respond(response, 200, 'ok')
        return
      }
      respond(response, 404)
    } catch (error) {
      log.debug('malformed loopback request', error)
      respond(response, 400)
    }
  }

  const start = () => {
    try {
      const server = createServer((request, response) => handleRequest(request, response))
      server.on('error', (error) => log.warn('loopback endpoint failed', error))
      server.listen(0, '127.0.0.1', () => {
        if (state.disposed) {
          try {
            server.close()
          } catch {
            // ignore
          }
          return
        }
        const address = server.address()
        if (address !== null && address !== undefined && typeof address === 'object') state.port = address.port
        log.info(`loopback listening port=${state.port}`)
        if (typeof onListening === 'function') {
          try {
            onListening(state.port)
          } catch {
            // ignore a failing listener hook
          }
        }
      })
      state.server = server
      // Never keep the process alive just for the loopback endpoint.
      if (typeof server.unref === 'function') server.unref()
    } catch (error) {
      log.error('loopback endpoint could not start', error)
    }
  }

  const close = () => {
    if (state.server !== undefined) {
      try {
        state.server.close()
      } catch {
        // ignore
      }
      state.server = undefined
    }
    state.port = 0
  }

  return { start, close }
}
