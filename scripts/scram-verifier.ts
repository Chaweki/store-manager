// A SCRAM-SHA-256 verifier for `ALTER ROLE … PASSWORD '<verifier>'`, so that no clear-text password reaches the server or
// its logs. Shared by scripts/setup.ts (the development administrator and installer logins) and database/v3/local.ts
// (the V3 runtime logins).
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'

export function scramVerifier(password: string): string {
  const salt = randomBytes(16)
  const iterations = 4096
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256')
  const storedKey = createHash('sha256').update(createHmac('sha256', salted).update('Client Key').digest()).digest()
  const serverKey = createHmac('sha256', salted).update('Server Key').digest()
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`
}
