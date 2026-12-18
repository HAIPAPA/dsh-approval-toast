/**
 * Localized toast copy.
 *
 * Every string the user can see lives here, so `index.js` and `toast.js` never
 * hard-code copy in either language. `auto` resolves through the runtime locale
 * (`Intl.DateTimeFormat().resolvedOptions().locale`) and falls back to English
 * when the runtime cannot report one.
 */

/** Join up to three titles for an aggregate toast body. */
function summaryList(titles, suffix) {
  const list = Array.isArray(titles) ? titles.filter((title) => typeof title === 'string' && title.trim() !== '') : []
  if (list.length === 0) return ''
  const head = list.slice(0, 3).join(' · ')
  return list.length > 3 ? `${head}${suffix}` : head
}

const ZH = Object.freeze({
  locale: 'zh',
  attribution: 'DeepSeek Harness',
  toolFallback: '工具',
  approvalTitle: (tool) => `审批请求 · ${tool}`,
  allowOnce: '允许一次',
  deny: '拒绝',
  approvalFallback: '此操作需要你的授权才能继续。',
  questionHeading: '需要你回答',
  questionFallback: 'DeepSeek Harness 需要你回答一个问题。',
  questionOptions: '选项',
  questionMore: (count) => `另有 ${count} 个问题`,
  jobTitle: '后台任务完成',
  jobStatus: Object.freeze({
    completed: '已完成',
    failed: '失败',
    killed: '已取消',
  }),
  turnTitles: Object.freeze({
    completed: '任务已完成',
    aborted: '任务已中止',
    blocked: '任务已阻塞',
    error: '任务出错',
    'max-tokens': '任务达到输出上限',
  }),
  turnFallbackTitle: '任务已结束',
  turnFallback: '本轮工作已结束，点击回到 DeepSeek Harness。',
  turnNumber: (turn) => `第 ${turn} 轮`,
  turnDuration: (duration) => `耗时 ${duration}`,
  subagentTitles: Object.freeze({
    completed: '子智能体已完成',
    aborted: '子智能体已中止',
    blocked: '子智能体已阻塞',
    error: '子智能体出错',
    'max-tokens': '子智能体达到输出上限',
  }),
  subagentFallbackTitle: '子智能体已结束',
  subagentSummaryTitle: (count) => `${count} 个子智能体已完成`,
  subagentSummaryBody: (titles) => summaryList(titles, ' 等'),
})

const EN = Object.freeze({
  locale: 'en',
  attribution: 'DeepSeek Harness',
  toolFallback: 'tool',
  approvalTitle: (tool) => `Approval request · ${tool}`,
  allowOnce: 'Allow once',
  deny: 'Deny',
  approvalFallback: 'This action needs your approval to continue.',
  questionHeading: 'Question for you',
  questionFallback: 'DeepSeek Harness needs an answer from you.',
  questionOptions: 'Options',
  questionMore: (count) => `+${count} more`,
  jobTitle: 'Background job finished',
  jobStatus: Object.freeze({
    completed: 'Completed',
    failed: 'Failed',
    killed: 'Cancelled',
  }),
  turnTitles: Object.freeze({
    completed: 'Turn completed',
    aborted: 'Turn aborted',
    blocked: 'Turn blocked',
    error: 'Turn failed',
    'max-tokens': 'Turn hit the output limit',
  }),
  turnFallbackTitle: 'Turn finished',
  turnFallback: 'This turn has finished. Click to return to DeepSeek Harness.',
  turnNumber: (turn) => `turn ${turn}`,
  turnDuration: (duration) => duration,
  subagentTitles: Object.freeze({
    completed: 'Subagent completed',
    aborted: 'Subagent aborted',
    blocked: 'Subagent blocked',
    error: 'Subagent failed',
    'max-tokens': 'Subagent hit the output limit',
  }),
  subagentFallbackTitle: 'Subagent finished',
  subagentSummaryTitle: (count) => `${count} subagents completed`,
  subagentSummaryBody: (titles) => summaryList(titles, '…'),
})

const STRINGS = Object.freeze({ zh: ZH, en: EN })

/** Supported language codes, exported for tests and future config checks. */
export const SUPPORTED_LOCALES = Object.freeze(['zh', 'en'])

/**
 * Decide which copy table to use.
 * @param preference - `auto`, `zh`, or `en` (anything else is treated as auto).
 * @param intl - injectable `Intl` object, for tests.
 */
export function resolveLocale(preference, intl = globalThis.Intl) {
  const text = typeof preference === 'string' ? preference.trim().toLowerCase() : ''
  if (text === 'zh' || text === 'en') return text
  let tag = ''
  try {
    tag = String(intl?.DateTimeFormat?.()?.resolvedOptions?.()?.locale ?? '').toLowerCase()
  } catch {
    tag = ''
  }
  return tag.startsWith('zh') ? 'zh' : 'en'
}

export function getStrings(locale) {
  return STRINGS[locale] ?? EN
}

/** Compact duration such as `8s` / `1m 23s` (en) or `8 秒` / `1 分 23 秒` (zh). */
export function formatDuration(milliseconds, locale = 'en') {
  const total = typeof milliseconds === 'number' && Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 0
  const seconds = Math.max(1, Math.round(total / 1000))
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (getStrings(locale).locale === 'zh') {
    if (minutes === 0) return `${seconds} 秒`
    return rest === 0 ? `${minutes} 分` : `${minutes} 分 ${rest} 秒`
  }
  if (minutes === 0) return `${seconds}s`
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`
}

/**
 * Text for an approval request: the Host's localized display reason first, then
 * the raw reason, then a generic sentence.
 */
export function describeApproval(request, locale) {
  const strings = getStrings(locale)
  const display = request?.displayReason
  if (typeof display === 'string' && display.trim() !== '') return display.trim()
  if (display !== null && typeof display === 'object') {
    const order = strings.locale === 'zh'
      ? ['zh', 'zh-CN', 'zh-TW', 'zh-Hans', 'en']
      : ['en', 'en-US', 'en-GB', 'zh', 'zh-CN', 'zh-TW']
    for (const key of order) {
      const value = display[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
  }
  if (typeof request?.reason === 'string' && request.reason.trim() !== '') return request.reason.trim()
  return strings.approvalFallback
}

/**
 * Title for a question prompt, with the session name when the Host exposes it.
 * @param sessionTitle - display name of the asking session (may be empty).
 * @param locale - copy language.
 */
export function buildQuestionTitle(sessionTitle, locale = 'en') {
  const heading = getStrings(locale).questionHeading
  const title = typeof sessionTitle === 'string' ? sessionTitle.trim() : ''
  return title === '' ? heading : `${heading} · ${title}`
}

/**
 * Body for a question prompt: the first question, its options and how many
 * further questions share the batch. Only the first question is shown so the
 * toast stays within the Windows text budget; the in-app card has them all.
 * @param questions - `AskUserQuestionItem[]` from the request.
 * @param locale - copy language.
 */
export function buildQuestionBody(questions, locale = 'en') {
  const strings = getStrings(locale)
  const list = Array.isArray(questions) ? questions : []
  if (list.length === 0) return strings.questionFallback
  const first = list[0] !== null && typeof list[0] === 'object' ? list[0] : {}
  const parts = []
  const header = typeof first.header === 'string' ? first.header.trim() : ''
  if (header !== '') parts.push(header)
  const question = typeof first.question === 'string' ? first.question.trim() : ''
  parts.push(question !== '' ? question : strings.questionFallback)
  const labels = Array.isArray(first.options)
    ? first.options
      .map((option) => (option !== null && typeof option === 'object' && typeof option.label === 'string'
        ? option.label.trim()
        : ''))
      .filter((label) => label !== '')
    : []
  if (labels.length > 0) parts.push(`${strings.questionOptions}: ${labels.join(' / ')}`)
  if (list.length > 1) parts.push(strings.questionMore(list.length - 1))
  return parts.join(' ')
}

/**
 * Localized title for one turn-end reason.
 * @param kind - turn-end reason kind.
 * @param locale - copy language.
 * @param subagent - true for a delegated subagent turn, which has its own titles.
 */
export function turnTitle(kind, locale, subagent = false) {
  const strings = getStrings(locale)
  if (subagent) return strings.subagentTitles[kind] ?? strings.subagentFallbackTitle
  return strings.turnTitles[kind] ?? strings.turnFallbackTitle
}

/** Title for an aggregated subagent completion toast. */
export function subagentSummaryTitle(count, locale) {
  return getStrings(locale).subagentSummaryTitle(count)
}

/** Body line listing the titles of the subagents in an aggregate toast. */
export function subagentSummaryBody(titles, locale) {
  return getStrings(locale).subagentSummaryBody(titles)
}

/** Localized label for one background-job status. */
export function jobStatusLabel(status, locale) {
  const strings = getStrings(locale)
  const label = strings.jobStatus[status]
  if (typeof label === 'string') return label
  return typeof status === 'string' ? status : ''
}

/**
 * `标题 · 第 N 轮 · 耗时 X · 工作区` (order: title, turn, duration, workspace).
 * Missing pieces are omitted, so an unknown session title or a sub-second turn
 * simply yields a shorter line.
 */
export function buildTurnMeta(locale, { title, turn, durationMs, workspace } = {}) {
  const strings = getStrings(locale)
  const parts = []
  if (typeof title === 'string' && title.trim() !== '') parts.push(title.trim())
  if (typeof turn === 'number' && Number.isFinite(turn)) parts.push(strings.turnNumber(turn))
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 1000) {
    parts.push(strings.turnDuration(formatDuration(durationMs, locale)))
  }
  if (typeof workspace === 'string' && workspace.trim() !== '') parts.push(workspace.trim())
  return parts.join(' · ')
}