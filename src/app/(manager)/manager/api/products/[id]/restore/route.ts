import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'

import { checkedOwnerSession } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { isTrustedOrigin } from '@/cms/origin'
import { readProductRevisions } from '@/cms/product-revisions'
import { RESTORE_TEXTS, answerError, restoreAnswer } from '@/cms/product-write-answers'
import { forwardProductOperation, isOperationId, managerWriterSettings } from '@/writer/manager-forward'

const MAX_ROW_ID = 2_147_483_647

// A version is restored as a draft only through the native writer (src/writer, run inside the Manager process in local mode); without one, 503 and
// nothing is written. The database checks the version, its product and the newest version the history showed, and
// refuses a restore that would change the photos.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isTrustedOrigin(request)) return answerError(403, RESTORE_TEXTS.refused)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return answerError(503, RESTORE_TEXTS.unavailable)
  if (!session) return answerError(401, RESTORE_TEXTS.signIn)
  const id = Number((await params).id)
  const body: unknown = await request.json().catch(() => null)
  const values = body && typeof body === 'object' ? body as Record<string, unknown> : {}
  const versionId = values.versionId, expectedLatestId = values.expectedLatestId
  if (!Number.isSafeInteger(id) || id <= 0 || typeof versionId !== 'string' || !/^[1-9]\d*$/.test(versionId) || typeof expectedLatestId !== 'string' || !/^[1-9]\d*$/.test(expectedLatestId)) {
    return answerError(400, RESTORE_TEXTS.invalid)
  }
  const operationId = values.operationId === undefined ? randomUUID() : values.operationId
  if (!isOperationId(operationId)) return answerError(400, RESTORE_TEXTS.invalid)
  const writer = managerWriterSettings()
  if (!writer) return answerError(503, RESTORE_TEXTS.unavailable)
  // No version or product id beyond the integer columns exists; a newest version id beyond them is not the newest.
  if (id > MAX_ROW_ID || Number(versionId) > MAX_ROW_ID) return answerError(404, RESTORE_TEXTS.missing)
  if (Number(expectedLatestId) > MAX_ROW_ID) return answerError(409, RESTORE_TEXTS.changed)
  try {
    const expectedRevision = (await readProductRevisions(session.db, session.user, [id])).get(id)
    if (!expectedRevision) return answerError(404, RESTORE_TEXTS.missing)
    const answer = await forwardProductOperation(request, writer, String(session.user.id), 'product.restoreVersion', operationId, {
      productId: id, expectedRevision, versionId: Number(versionId), expectedLatestId: Number(expectedLatestId),
    })
    return restoreAnswer(answer, id, Number(versionId))
  } catch {
    managerLogger().error('Manager version restore failed')
    return answerError(500, RESTORE_TEXTS.failed)
  }
}
