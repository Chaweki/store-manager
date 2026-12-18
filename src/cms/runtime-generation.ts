// The Manager's external generation.
//
// The Manager reads the restore generation from a file outside the database (DJS_V205_GENERATION_FILE) for every
// in-process write and passes it to the runtime authority hold (src/server/auth/authority-hold.ts). With the V2 definer
// of file 040, that hold requires the database's fence to be open at exactly that generation: a restored database
// carries an older generation, so its sessions write nothing until the operator has sealed, reconciled and reopened it.
// The V3 profile's hold takes no generation (its write gate replaces the fence).
//
// The format: one positive integer of at most 15 digits, optionally followed by one newline. Absent, unreadable or
// malformed: null, and every write where the V2 hold is installed answers 503.
import { readFile } from 'node:fs/promises'


const GENERATION = /^[1-9]\d{0,14}$/

type Environment = Record<string, string | undefined>

/** The generation in `text`, or null. */
export function parseRuntimeGeneration(text: unknown): number | null {
  if (typeof text !== 'string') return null
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text
  return GENERATION.test(trimmed) ? Number(trimmed) : null
}

/** Reads the external generation for one write. Never throws: null fails closed. */
export async function managerGeneration(env: Environment = process.env): Promise<number | null> {
  const path = env.DJS_V205_GENERATION_FILE
  if (typeof path !== 'string' || path.length === 0) return null
  try {
    return parseRuntimeGeneration(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}
