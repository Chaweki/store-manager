// Password-refusal wording where the error is specifically identifiable.
//
// The approval and activation dialogs re-authenticate through POST /manager/api/auth/reauth before they write. That
// route (src/cms/native-auth.ts, reauthenticateResponse and failureResponse) refuses with:
//   - 401 « Invalid credentials »: the password was refused (a wrong password, or an account locked after 5 attempts:
//     the route does not tell them apart, and neither does this reader);
//   - 401 « Sign in as the owner »: the session itself has ended; no password can help;
//   - 403: the request was refused before any password check (origin, content type: credentialsOf).
// Only the first two are identifiable; anything else keeps the login form's general words.
// The account-change form reads the same « Invalid credentials » text (account-requests.ts), and the reference pages
// the same two 401 texts (reference/reference-write.ts).
//
// Plain constants on purpose: these are the server's texts, never shown and never translated.

const INVALID_CREDENTIALS = 'Invalid credentials'
const SIGN_IN_AS_OWNER = 'Sign in as the owner'

export type ReauthRefusal = 'password' | 'session_ended' | 'other'

/** What a refused re-authentication answer (401 or 403) says, from its status and its JSON `error`. Never throws. */
export async function reauthRefusalOf(response: Response): Promise<ReauthRefusal> {
  if (response.status !== 401) return 'other'
  let body: unknown = null
  try { body = await response.json() } catch { body = null }
  const error = typeof body === 'object' && body !== null && !Array.isArray(body) && typeof (body as { error?: unknown }).error === 'string'
    ? (body as { error: string }).error
    : null
  if (error === INVALID_CREDENTIALS) return 'password'
  if (error === SIGN_IN_AS_OWNER) return 'session_ended'
  return 'other'
}
