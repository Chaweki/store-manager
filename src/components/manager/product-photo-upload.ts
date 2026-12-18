import { saveFailure } from './product-editor-errors'
import { safeUploadName } from './product-photo'

export type UploadOutcome = { ok: true; id: number; name: string } | { ok: false; message: string; aborted?: boolean }

const interrupted = 'Envoi interrompu. Vérifiez la connexion, puis réessayez.'

/**
 * Sends one file. XMLHttpRequest, because `fetch` does not report bytes sent: the percentage
 * the owner reads is real. Only the server's answer makes the photo count as received.
 */
export function uploadPhoto(file: File, onProgress: (percent: number) => void): { result: Promise<UploadOutcome>; abort: () => void } {
  const request = new XMLHttpRequest()
  const result = new Promise<UploadOutcome>((resolve) => {
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100))) }
    request.onerror = () => resolve({ ok: false, message: interrupted })
    request.ontimeout = () => resolve({ ok: false, message: interrupted })
    request.onabort = () => resolve({ ok: false, message: interrupted, aborted: true })
    request.onload = () => {
      let body: { id?: unknown; name?: unknown; error?: unknown } | null = null
      try { body = JSON.parse(request.responseText) } catch { /* An unreadable answer is handled below. */ }
      if (request.status === 201 && typeof body?.id === 'number') resolve({ ok: true, id: body.id, name: typeof body.name === 'string' ? body.name : file.name })
      else if (!body) resolve({ ok: false, message: interrupted })
      else resolve({ ok: false, message: saveFailure(request.status, body.error).message })
    }
  })
  const body = new FormData()
  body.set('photo', new File([file], safeUploadName(file.name, file.type), { type: file.type }))
  request.open('POST', '/manager/api/photos')
  request.send(body)
  return { result, abort: () => request.abort() }
}
