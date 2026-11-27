/**
 * Toast XML builders and the WinRT delivery client.
 *
 * The XML is pure data, which keeps it unit-testable without a desktop: tests
 * capture the generated markup through the injected toast executor. Delivery
 * writes the markup to a temp file and runs `show.ps1`, because Windows
 * PowerShell 5.1 projects the WinRT toast API; there is no native Node binding
 * for it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DISMISS_SCRIPT, SHOW_SCRIPT } from './paths.js'
import { runPowerShellFile } from './ps.js'
import { describeApproval, formatDuration, getStrings, jobStatusLabel } from './strings.js'
import { FALLBACK_AUMID } from './aumid.js'

/** Custom URL scheme that toast buttons activate. */
export const SCHEME = 'dsh-approval'
export const TITLE_LIMIT = 100
export const BODY_LIMIT = 220
/** Windows caps toast tags at 64 characters. */
const TAG_LIMIT = 60

const XML_ESCAPES = { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }

/** Escape text for the toast XML (text and attribute values). */
export function escapeXml(text) {
  return String(text ?? '').replace(/[<>&"']/g, (character) => XML_ESCAPES[character])
}

/** Collapse whitespace and cut to the Windows toast limits. */
export function clip(text, limit = BODY_LIMIT) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}

/** Tags travel through the WinRT API; keep them to the documented charset. */
export function normalizeTag(tag) {
  const value = String(tag ?? '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, TAG_LIMIT)
  return value === '' ? 'dsh' : value
}

/**
 * Loopback URL embedded in a toast. The random per-run token is required here:
 * it is what stops another process from forging a decision.
 */
export function buildUrl(kind, { port, token, id }) {
  return `${SCHEME}://${kind}?p=${encodeURIComponent(String(port))}&t=${encodeURIComponent(String(token ?? ''))}&i=${encodeURIComponent(String(id ?? ''))}`
}

function toastDocument({ launch, lines, attribution, actions = [] }) {
  return [
    `<toast activationType="protocol" launch="${escapeXml(launch)}">`,
    '<visual><binding template="ToastGeneric">',
    ...lines.map((line) => `<text>${escapeXml(line)}</text>`),
    `<text placement="attribution">${escapeXml(attribution)}</text>`,
    '</binding></visual>',
    ...(actions.length === 0 ? [] : ['<actions>', ...actions, '</actions>']),
    '</toast>',
  ].join('')
}

/**
 * Actionable approval toast.
 * @param options.strings - copy table (also selects the display reason language).
 * @param options.request - the Host approval request.
 * @param options.urls - `{ focus, allow, deny }` loopback URLs.
 */
export function approvalXml({ strings = getStrings('en'), request, urls }) {
  const tool = typeof request?.toolName === 'string' && request.toolName.trim() !== ''
    ? request.toolName.trim()
    : strings.toolFallback
  return toastDocument({
    launch: urls.focus,
    lines: [
      clip(strings.approvalTitle(tool), TITLE_LIMIT),
      clip(describeApproval(request, strings.locale), BODY_LIMIT),
    ],
    attribution: strings.attribution,
    actions: [
      `<action content="${escapeXml(strings.allowOnce)}" activationType="protocol" arguments="${escapeXml(urls.allow)}"/>`,
      `<action content="${escapeXml(strings.deny)}" activationType="protocol" arguments="${escapeXml(urls.deny)}"/>`,
    ],
  })
}

function toMillis(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function formatJobDuration(startedAt, finishedAt, locale) {
  const start = toMillis(startedAt)
  const finish = toMillis(finishedAt)
  if (start === null || finish === null || finish < start) return ''
  return formatDuration(finish - start, locale)
}

/** Informational completion toast for a settled background job. */
export function jobXml({ strings = getStrings('en'), job, focusUrl }) {
  const label = typeof job?.label === 'string' && job.label.trim() !== ''
    ? job.label.trim()
    : (typeof job?.kind === 'string' ? job.kind.trim() : '')
  const status = jobStatusLabel(job?.status, strings.locale)
  const duration = formatJobDuration(job?.startedAt, job?.finishedAt, strings.locale)
  const detail = typeof job?.detail === 'string' ? job.detail.trim() : ''
  const head = [label, status, duration].filter((part) => part !== '').join(' · ')
  const body = clip([head, detail].filter((part) => part !== '').join('\n'), BODY_LIMIT)
  return toastDocument({
    launch: focusUrl,
    lines: [clip(strings.jobTitle, TITLE_LIMIT), body],
    attribution: strings.attribution,
  })
}

/** Informational completion toast for one finished agent turn. */
export function turnXml({ strings = getStrings('en'), title, body, focusUrl }) {
  return toastDocument({
    launch: focusUrl,
    lines: [clip(title, TITLE_LIMIT), clip(body, BODY_LIMIT)],
    attribution: strings.attribution,
  })
}

/**
 * Real delivery client. `show` returns false when the toast could not be shown;
 * callers must then fall back to the in-app card.
 */
export function createToaster({ log, getAumid } = {}) {
  const aumid = () => {
    const value = typeof getAumid === 'function' ? getAumid() : ''
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : FALLBACK_AUMID
  }
  return {
    async show(toastXml, tag) {
      let directory
      try {
        directory = mkdtempSync(join(tmpdir(), 'dsh-toast-'))
        const file = join(directory, 'toast.xml')
        writeFileSync(file, toastXml, 'utf8')
        const result = await runPowerShellFile(SHOW_SCRIPT, [
          '-XmlPath', file,
          '-Tag', normalizeTag(tag),
          '-Aumid', aumid(),
        ], 25_000)
        if (!result.ok) {
          log?.warn?.('toast could not be shown', result.error)
          return false
        }
        return true
      } catch (error) {
        log?.warn?.('toast could not be shown', error)
        return false
      } finally {
        if (directory !== undefined) {
          try {
            rmSync(directory, { recursive: true, force: true })
          } catch {
            // ignore cleanup failures
          }
        }
      }
    },
    async dismiss(tag) {
      try {
        const result = await runPowerShellFile(DISMISS_SCRIPT, [
          '-Tag', normalizeTag(tag),
          '-Aumid', aumid(),
        ], 15_000)
        if (!result.ok) log?.debug?.('toast dismiss failed', result.error)
      } catch (error) {
        log?.debug?.('toast dismiss failed', error)
      }
    },
    aumid,
  }
}