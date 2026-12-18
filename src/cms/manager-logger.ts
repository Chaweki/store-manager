import { destination, type Logger } from 'pino'

import { createSafeLogger } from './safe-logger'

// The Manager routes' logger, without Payload.
//
// The routes used to log through `payload.logger`, which the removed Payload configuration built with
// `createSafeLogger`: the mandatory log sanitization boundary (src/cms/safe-logger.ts). This is the same boundary on a
// plain destination: JSON lines on standard output, synchronously, where Payload's logger wrote pretty-printed lines
// (its default stream, a Payload dependency that is gone). The routes log static event names only; the boundary stays
// in front of them all the same. One logger per bundle, created on first use.

let logger: Logger | undefined

/** The Manager's sanitizing logger. */
export function managerLogger(): Logger {
  logger ??= createSafeLogger(destination({ dest: 1, sync: true }))
  return logger
}
