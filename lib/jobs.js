/**
 * Background-job completion notices: one toast per settled job that no caller
 * was awaiting.
 */
import { buildUrl, jobXml } from './toast.js'

/**
 * @param {object} options
 * @param {object} options.ctx Host context (for `ctx.inject(['jobs'])`).
 * @param {object} options.state shared runtime state (`disposed`, `port`, `protocolReady`).
 * @param {()=>object} options.settings live config snapshot.
 * @param {object} options.log logger.
 * @param {object} options.strings copy table.
 * @param {(xml:string,tag:string)=>Promise<boolean>} options.showToast toast deliverer.
 * @param {(tag:string)=>void} options.remember remember a shown tag.
 * @param {(kind:string,durationMs:number)=>void} options.flashFor taskbar pulse.
 */
export function createJobNotifier({ ctx, state, settings, log, strings, showToast, remember, flashFor }) {
  const showJob = async (job) => {
    const focusUrl = buildUrl('focus', { port: state.port, token: state.token, id: 'job' })
    const tag = `job${String(job?.id ?? '').slice(-40)}`
    let shown = false
    try {
      shown = (await showToast(jobXml({ strings, job, focusUrl }), tag)) === true
    } catch (error) {
      log.warn('job toast failed', error)
    }
    if (shown) remember(tag)
    if (shown) flashFor('job', 8_000)
    log.info(`job toast id=${String(job?.id ?? '-').slice(-8)} shown=${shown}`)
  }

  const subscribe = () => {
    // Subscribe even while the switch is off: it is volatile, so the user may
    // turn job notices on later without remounting this plugin.
    try {
      if (typeof ctx.inject !== 'function') {
        log.warn('jobs service is not injectable; job notifications are disabled')
        return
      }
      ctx.inject(['jobs'], (scoped) => {
        try {
          const events = scoped?.jobs?.events
          if (events === null || events === undefined || typeof events.subscribe !== 'function') {
            log.warn('jobs service has no event stream; job notifications are disabled')
            return
          }
          events.subscribe({ owners: 'all' }, (event) => {
            try {
              if (state.disposed || settings().jobs !== true) return
              if (state.protocolReady !== true || state.port === 0) return
              if (event?.type !== 'settled' || event.awaited === true) return
              void showJob(event.job ?? event)
            } catch (error) {
              log.warn('job notification failed', error)
            }
          })
        } catch (error) {
          log.warn('jobs subscription failed', error)
        }
      })
    } catch (error) {
      log.warn('jobs service unavailable', error)
    }
  }

  return { showJob, subscribe }
}
