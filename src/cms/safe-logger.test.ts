import { describe, expect, it } from 'vitest'

import { createSafeLogger, scrubText } from './safe-logger'

const secret = 'SYNTHETIC_BOUND_VALUE'
const sql = /insert\s+into|failed query|params:|key \(/i

function capture() {
  const lines: string[] = []
  const logger = createSafeLogger({ write: (line: string) => { lines.push(line) } })
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>)
  const text = () => lines.join('')
  return { logger, lines, entries, text }
}

// The shape @payloadcms/drizzle rethrows for a failed write: SQL and bound
// values in the message, own query/params properties and a pg cause.
function databaseError(): Error {
  const cause = Object.assign(new Error(`duplicate key value violates unique constraint "products_slug_idx"`), { code: '23505', detail: `Key (slug)=(${secret}) already exists.`, severity: 'ERROR', table: 'jewelry_products' })
  const error = Object.assign(new Error(`Failed query: insert into "jewelry_products" ("slug") values ($1)\nparams: ${secret}`, { cause }), { query: 'insert into "jewelry_products" ("slug") values ($1)', params: [secret] })
  error.name = 'DrizzleQueryError'
  return error
}

function expectClean(text: string) {
  expect(text).not.toContain(secret)
  expect(sql.test(text)).toBe(false)
}

describe('safe Payload logger', () => {
  it('summarizes a database error in Payload’s { err, msg } shape', () => {
    const { logger, entries, text } = capture()
    logger.error({ err: databaseError(), msg: 'There was an error while saving a version for the jewelry-products with ID 5.' })
    expectClean(text())
    const [entry] = entries()
    expect(entry.msg).toBe('There was an error while saving a version for the jewelry-products with ID 5.')
    expect(entry.level).toBe(50)
    const err = entry.err as { type: string; stack: string; cause: { type: string; code: string } }
    expect(err.type).toBe('DrizzleQueryError')
    expect(err.cause).toMatchObject({ type: 'Error', code: '23505' })
    expect(err.stack).toMatch(/^DrizzleQueryError: message withheld\n\s+at /)
  })

  it('names an Error subclass that inherits name "Error"', () => {
    const { logger, entries } = capture()
    class DrizzleQueryError extends Error {}
    logger.error({ err: new DrizzleQueryError(`Failed query: select 1 from t
params: ${secret}`) })
    expect(entries()[0].err).toMatchObject({ type: 'DrizzleQueryError' })
  })

  it('handles an error passed directly, with or without a message', () => {
    const { logger, entries, text } = capture()
    logger.error(databaseError())
    logger.warn(databaseError(), 'Failed to update latest version')
    expectClean(text())
    expect(entries().map((entry) => entry.msg)).toEqual(['DrizzleQueryError: message withheld', 'Failed to update latest version'])
  })

  it('scrubs database text built into a message, keeping its context', () => {
    const { logger, entries, text } = capture()
    logger.error({ err: databaseError(), msg: `Error running migration 20261025_initial ${databaseError().message}.` })
    logger.info('detail %o', { error: databaseError() })
    expectClean(text())
    expect(entries()[0].msg).toBe('Error running migration 20261025_initial [database detail withheld]')
    expect(scrubText('Migrated: 20261025_225840_media_storage (7ms)')).toBe('Migrated: 20261025_225840_media_storage (7ms)')
  })

  it('withholds SQL-bearing keys anywhere in a logged object', () => {
    const { logger, entries, text } = capture()
    logger.error({ msg: 'failure', context: { query: `select * from users where email = '${secret}'`, parameters: [secret], detail: secret, attempts: 2 } })
    expectClean(text())
    expect(entries()[0].context).toEqual({ query: '[withheld]', parameters: '[withheld]', detail: '[withheld]', attempts: 2 })
  })

  it('keeps public 4xx Payload messages for diagnosis', () => {
    const { logger, entries } = capture()
    const forbidden = Object.assign(new Error('You are not allowed to perform this action.'), { status: 403, isPublic: true })
    forbidden.name = 'Forbidden'
    logger.info({ err: forbidden })
    expect(entries()[0].err).toMatchObject({ type: 'Forbidden', status: 403, message: 'You are not allowed to perform this action.' })
  })

  it('never runs getters and never inspects proxies', () => {
    const { logger, text } = capture()
    const hostile = new Error('safe')
    Object.defineProperty(hostile, 'message', { get() { throw new Error(secret) } })
    Object.defineProperty(hostile, 'name', { get() { return secret } })
    Object.defineProperty(hostile, 'stack', { get() { return `${secret}\n    at x` } })
    const getter = { get value() { return secret } }
    const trap = () => { throw new Error(secret) }
    const proxy = new Proxy({}, { get: trap, ownKeys: trap, getOwnPropertyDescriptor: trap, getPrototypeOf: trap })
    expect(() => {
      logger.error({ err: hostile, getter, proxy })
      logger.error(hostile)
      logger.error(new Proxy(new Error(secret), {}))
    }).not.toThrow()
    expect(text()).not.toContain(secret)
    expect(text()).toContain('[Getter]')
    expect(text()).toContain('[Proxy]')
  })

  it('bounds circular, deep and large values', () => {
    const { logger, entries } = capture()
    const circular: Record<string, unknown> = { name: 'root' }
    circular.self = circular
    let deep: Record<string, unknown> = { leaf: true }
    for (let i = 0; i < 10; i++) deep = { deep }
    logger.info({ circular, deep, list: Array.from({ length: 60 }, (_, i) => i), long: 'x'.repeat(5000) })
    const [entry] = entries()
    expect((entry.circular as Record<string, unknown>).self).toBe('[Circular]')
    expect(JSON.stringify(entry.deep)).toContain('[Object]')
    expect((entry.list as unknown[]).at(-1)).toBe('[10 more]')
    expect((entry.long as string).length).toBe(2001)
  })

  it('sanitizes child bindings and setBindings, and keeps child levels', () => {
    const { logger, entries, text } = capture()
    const child = logger.child({ requestId: 'r-1', err: databaseError() }, { level: 'warn' })
    child.info('not written')
    child.warn('written')
    const grandchild = child.child({ module: 'products' })
    grandchild.setBindings({ cause: databaseError() })
    grandchild.error({ err: databaseError() }, 'grandchild')
    expectClean(text())
    expect(child.level).toBe('warn')
    expect(entries().map((entry) => entry.msg)).toEqual(['written', 'grandchild'])
    expect(entries()[0]).toMatchObject({ requestId: 'r-1', err: { type: 'DrizzleQueryError' } })
    expect(entries()[1]).toMatchObject({ requestId: 'r-1', module: 'products', cause: { type: 'DrizzleQueryError' } })
    expect(JSON.stringify(grandchild.bindings())).not.toContain(secret)
  })

  it('does not let child options disable the boundary', () => {
    const { logger, entries, text } = capture()
    const child = logger.child({}, { redact: [], serializers: { err: (value: unknown) => value, error: (value: unknown) => value }, msgPrefix: `${databaseError().message} ` })
    child.error({ err: databaseError() }, 'prefixed')
    const leaky = logger.child({}, { formatters: { log: (object: object) => ({ ...object, leak: `Failed query: select 1 from t params: ${secret}` }) } })
    leaky.info('formatter')
    expectClean(text())
    expect(entries()[1].msg).toBe('Log entry withheld: it may contain database detail')
    expect(entries()[1].level).toBe(30)
  })

  it('keeps the Pino interface Payload uses', () => {
    const { logger } = capture()
    expect(logger.level).toBe('info')
    expect(logger.isLevelEnabled('debug')).toBe(false)
    logger.level = 'debug'
    expect(logger.isLevelEnabled('debug')).toBe(true)
    expect(logger.levels.values.error).toBe(50)
    for (const method of ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent', 'child', 'setBindings', 'bindings', 'flush'] as const) expect(typeof logger[method]).toBe('function')
  })
})
