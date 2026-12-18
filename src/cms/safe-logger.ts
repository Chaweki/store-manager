import { types } from 'node:util'

import { pino, type ChildLoggerOptions, type DestinationStream, type Logger } from 'pino'

// Mandatory log sanitization for the Payload logger.
//
// Database errors carry SQL and bound values in their message, `query`,
// `params`, `detail` and `cause`, and Payload logs them before a route can
// handle them. Every log call therefore passes through `logMethod`, which
// replaces each error with a summary of reviewed fields (type, validated code,
// HTTP status, stack frames, cause chain) and scrubs strings. Child bindings
// and setBindings are sanitized the same way, and a final streamWrite check
// withholds any serialized line that still looks like database text. Values
// are read only from data properties, so getters never run, and proxies are
// not inspected. Children inherit the hooks; their options cannot remove them.

const maxDepth = 6
const maxEntries = 50
const maxString = 2000
const maxFrames = 12
const withheld = '[withheld]'
const withheldEntry = 'Log entry withheld: it may contain database detail'

// SQL statements and PostgreSQL error texts that embed submitted values.
const databaseDetail = /failed query|(?:^|\n)\s*params?:\s|\bkey \([^)]*\)=\(|\binvalid input (?:syntax|value)\b|\bvalue too long\b|\bis out of range\b|\b(?:insert\s+into|delete\s+from|update\s+"?[\w.]+"?\s+set|select\s[\s\S]{0,400}?\sfrom|alter\s+table|create\s+(?:table|unique|index|type|function|trigger)|drop\s+(?:table|index|type|function|trigger))\b/i
// Keys whose values are SQL, bound values, request credentials or secrets.
const blockedKey = /^(?:query|sql|params|parameters|detail|hint|where|internalquery|cookie|cookies|authorization|password|token|secret)$/i
const nativeStackGetter = Object.getOwnPropertyDescriptor(new Error(), 'stack')?.get

export type SafeErrorSummary = { type: string; code?: string | number; status?: number; message?: string; stack?: string; cause?: SafeErrorSummary }

export function scrubText(text: string): string {
  const bounded = text.length > maxString ? `${text.slice(0, maxString)}…` : text
  const match = databaseDetail.exec(bounded)
  if (!match) return bounded
  const prefix = bounded.slice(0, match.index).trimEnd()
  return prefix ? `${prefix} [database detail withheld]` : '[database detail withheld]'
}

function dataValue(target: object, key: PropertyKey): unknown {
  let current: object | null = target
  for (let depth = 0; current && depth < 10; depth++) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key)
    if (descriptor) return 'value' in descriptor ? descriptor.value : undefined
    current = Object.getPrototypeOf(current)
  }
  return undefined
}

function isError(value: object): boolean {
  return types.isNativeError(value) || value instanceof Error
}

function stackFrames(error: object): string | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(error, 'stack')
  let stack: unknown
  if (descriptor && 'value' in descriptor) stack = descriptor.value
  // V8's own stack accessor is shared by every error; any other getter is skipped.
  else if (descriptor?.get && descriptor.get === nativeStackGetter) stack = Reflect.apply(descriptor.get, error, [])
  if (typeof stack !== 'string') return undefined
  const frames = stack.split('\n').filter((line) => /^\s+at\s/.test(line)).slice(0, maxFrames).map((line) => scrubText(line.slice(0, 300)))
  return frames.length ? frames.join('\n') : undefined
}

function errorType(error: object): string {
  const valid = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z][\w$]{0,63}$/.test(value)
  const name = dataValue(error, 'name')
  if (valid(name) && name !== 'Error') return name
  // Subclasses such as DrizzleQueryError often inherit name "Error"; a class name
  // is a data property. A minified production name ("i") says nothing, so skip it.
  const constructor = dataValue(error, 'constructor')
  const className = typeof constructor === 'function' ? dataValue(constructor, 'name') : undefined
  return valid(className) && className.length > 2 ? className : valid(name) ? name : 'Error'
}

export function summarizeError(error: object, depth = 0): SafeErrorSummary {
  try {
    const summary: SafeErrorSummary = { type: errorType(error) }
    const code = dataValue(error, 'code')
    if ((typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code)) || (typeof code === 'number' && Number.isSafeInteger(code))) summary.code = code
    const status = dataValue(error, 'status')
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status < 600) summary.status = status
    // Payload marks client-safe errors public (4xx); their text is already sent to API callers.
    const message = dataValue(error, 'message')
    if (dataValue(error, 'isPublic') === true && summary.status !== undefined && summary.status < 500 && typeof message === 'string') summary.message = scrubText(message)
    const frames = stackFrames(error)
    if (frames) summary.stack = `${summary.type}${summary.code === undefined ? '' : ` (${summary.code})`}: ${summary.message ?? 'message withheld'}\n${frames}`
    const cause = dataValue(error, 'cause')
    if (depth < 3 && cause && typeof cause === 'object' && !types.isProxy(cause) && isError(cause)) summary.cause = summarizeError(cause, depth + 1)
    return summary
  } catch {
    return { type: 'Error' }
  }
}

export function sanitizeLogValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') return scrubText(value)
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value === 'symbol') return value.toString()
  if (typeof value === 'function') return '[Function]'
  try {
    if (types.isProxy(value)) return '[Proxy]'
    if (isError(value)) return summarizeError(value)
    if (seen.has(value)) return '[Circular]'
    if (depth >= maxDepth) return '[Object]'
    if (types.isDate(value)) return Number.isNaN(Date.prototype.getTime.call(value)) ? 'Invalid Date' : Date.prototype.toISOString.call(value)
    if (ArrayBuffer.isView(value) || types.isAnyArrayBuffer(value)) return '[Binary data]'
    if (types.isMap(value) || types.isSet(value) || types.isWeakMap(value) || types.isWeakSet(value) || types.isPromise(value)) return `[${types.isMap(value) ? 'Map' : types.isSet(value) ? 'Set' : 'Object'}]`
    seen.add(value)
    const keys = Object.keys(value)
    const entry = (key: string): unknown => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !('value' in descriptor)) return '[Getter]'
      return blockedKey.test(key) ? withheld : sanitizeLogValue(descriptor.value, depth + 1, seen)
    }
    if (Array.isArray(value)) {
      const items = keys.filter((key) => /^\d+$/.test(key)).slice(0, maxEntries).map(entry)
      return keys.length > maxEntries ? [...items, `[${keys.length - maxEntries} more]`] : items
    }
    const result: Record<string, unknown> = {}
    for (const key of keys.slice(0, maxEntries)) result[key] = entry(key)
    if (keys.length > maxEntries) result['…'] = `${keys.length - maxEntries} more keys`
    return result
  } catch {
    return '[Unreadable]'
  }
}

const mandatorySerializers = {
  err: (value: unknown) => sanitizeLogValue(value),
  error: (value: unknown) => sanitizeLogValue(value),
}

function logMethod(this: Logger, args: unknown[], method: (...args: unknown[]) => void): void {
  const [first, ...rest] = args
  if (first && typeof first === 'object' && !types.isProxy(first) && isError(first)) {
    const err = summarizeError(first)
    const [message, ...params] = rest
    method.apply(this, [{ err }, typeof message === 'string' ? scrubText(message) : `${err.type}: message withheld`, ...params.map((param) => sanitizeLogValue(param))])
    return
  }
  method.apply(this, args.map((arg) => sanitizeLogValue(arg)))
}

// Last line of defence: a serialized entry that still looks like database text is replaced.
function streamWrite(line: string): string {
  if (!databaseDetail.test(line)) return line
  try {
    const parsed = JSON.parse(line) as Record<string, unknown>
    const kept = Object.fromEntries(['level', 'time', 'pid', 'hostname', 'name'].filter((key) => key in parsed).map((key) => [key, parsed[key]]))
    return `${JSON.stringify({ ...kept, msg: withheldEntry })}\n`
  } catch {
    return `${JSON.stringify({ level: 50, time: Date.now(), msg: withheldEntry })}\n`
  }
}

function safeChildOptions(options: ChildLoggerOptions | undefined): ChildLoggerOptions | undefined {
  if (!options || typeof options !== 'object') return options
  // Levels, formatters, custom levels and redaction are honoured: they act on
  // values the hook has already sanitized. The mandatory serializers always win.
  const { msgPrefix, serializers, ...rest } = options
  return {
    ...rest,
    ...(typeof msgPrefix === 'string' && { msgPrefix: scrubText(msgPrefix) }),
    ...(serializers && { serializers: { ...serializers, ...mandatorySerializers } }),
  }
}

function sanitizeBindings<T>(bindings: T): T {
  return bindings && typeof bindings === 'object' ? sanitizeLogValue(bindings) as T : bindings
}

export function createSafeLogger(destination: DestinationStream): Logger {
  const logger = pino({ hooks: { logMethod, streamWrite }, serializers: mandatorySerializers }, destination)
  const child = logger.child
  const setBindings = logger.setBindings
  // Children are created with Object.create(parent), so these wrappers are inherited.
  Object.defineProperty(logger, 'child', {
    value: function safeChild(this: Logger, bindings: Record<string, unknown>, options?: ChildLoggerOptions) { return Reflect.apply(child, this, [sanitizeBindings(bindings), safeChildOptions(options)]) as Logger },
  })
  Object.defineProperty(logger, 'setBindings', {
    value: function safeSetBindings(this: Logger, bindings: Record<string, unknown>) { Reflect.apply(setBindings, this, [sanitizeBindings(bindings)]) },
  })
  return logger
}
