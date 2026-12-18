/**
 * Aggregator so the documented command `node --test test/` finds every suite.
 *
 * Node 24 treats a positional path as a single test entry instead of expanding a
 * directory, so the directory resolves to this file and the imports below
 * register all tests.
 */
import './config.test.js'
import './strings.test.js'
import './log.test.js'
import './aumid.test.js'
import './approval.test.js'
import './questions.test.js'
import './turn.test.js'
import './jobs.test.js'
import './attention.test.js'
import './plans.test.js'
import './smoke.test.js'