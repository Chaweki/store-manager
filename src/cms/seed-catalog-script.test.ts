// The native demo seed (scripts/seed-catalog.ts) against an in-memory model of the six tables it writes.
//
// The model answers each statement of SEED_SQL as PostgreSQL would for these rows (serial ids, the `latest` rule, the
// merge base). The same seed was also run on a fresh PostgreSQL server and compared with a database seeded by Payload.
// Here: the rows equal the recorded fixture (tests/integration/seeded-rows.json), a second run writes nothing,
// timestamps strictly increase, and failures stop the seed.
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { SEED_SQL, seedCatalog, seedClock } from '../../scripts/seed-catalog'
import { refusedStatement } from '../server/db/transaction'
import { CATALOG_WRITE_LOCK_SQL } from '../server/modules/catalog-writes/shared'

type Collection = { id: number; stable: string; status: string; created: string; updated: string }
type Locale = { id: number; parent: number; locale: string; name: string }
type Version = { id: number; parent: number; stable: string; status: string; versionCreated: string; versionUpdated: string; stamp: string; latest: boolean }
type Scene = { id: number; stable: string; key: string; stamp: string }

/** The six tables, as far as the seed's statements read and write them. */
function model() {
  const seq = { c: 0, l: 0, v: 0, vl: 0, s: 0 }
  const db = { collections: [] as Collection[], locales: [] as Locale[], versions: [] as Version[], versionLocales: [] as Locale[], scenes: [] as Scene[] }
  const statements: string[] = []
  const name = (text: string) => {
    const entry = Object.entries(SEED_SQL).find(([, sql]) => sql === text)
    if (!entry) throw new Error(`unexpected statement: ${text}`)
    return entry[0] as keyof typeof SEED_SQL
  }
  const client = {
    async query(text: string, values: unknown[] = []): Promise<{ rows: unknown[] }> {
      const statement = name(text)
      statements.push(statement)
      // The statement's parameters, typed as the seed sends them.
      const text$ = (index: number) => values[index] as string
      const id$ = (index: number) => values[index] as number
      switch (statement) {
        case 'collectionExists': return { rows: [{ present: db.collections.some((row) => row.stable === text$(0)) }] }
        case 'insertCollection': {
          const id = ++seq.c
          db.collections.push({ id, stable: text$(0), status: 'published', created: text$(1), updated: text$(1) })
          return { rows: [{ id }] }
        }
        case 'insertCollectionLocale': db.locales.push({ id: ++seq.l, name: text$(0), locale: text$(1), parent: id$(2) }); return { rows: [] }
        case 'insertVersionFromMain': {
          const main = db.collections.find((row) => row.id === id$(0))
          if (!main) return { rows: [] }
          const id = ++seq.v
          db.versions.push({ id, parent: main.id, stable: main.stable, status: 'published', versionCreated: main.created, versionUpdated: main.updated, stamp: text$(1), latest: true })
          return { rows: [{ id }] }
        }
        case 'insertVersionLocale': db.versionLocales.push({ id: ++seq.vl, name: text$(0), locale: text$(1), parent: id$(2) }); return { rows: [] }
        case 'clearOlderLatest':
          for (const row of db.versions) if (row.parent === id$(0) && row.id !== id$(1) && row.stamp < text$(2) && row.latest !== false) row.latest = false
          return { rows: [] }
        case 'latestVersion': {
          const found = db.versions.filter((row) => row.parent === id$(0) && row.latest).sort((x, y) => (y.stamp < x.stamp ? -1 : y.stamp > x.stamp ? 1 : 0) || y.id - x.id)
          return { rows: found.slice(0, 1).map((row) => ({ id: row.id })) }
        }
        case 'versionNames': return { rows: db.versionLocales.filter((row) => row.parent === id$(0)).sort((x, y) => x.id - y.id).map((row) => ({ locale: row.locale, name: row.name })) }
        case 'publishFromVersion': {
          const main = db.collections.find((row) => row.id === id$(0))
          const base = db.versions.find((row) => row.id === id$(2) && row.parent === id$(0))
          if (!main || !base) return { rows: [] }
          Object.assign(main, { stable: base.stable, created: base.versionCreated, updated: text$(1), status: 'published' })
          return { rows: [{ id: main.id }] }
        }
        case 'deleteCollectionLocales': db.locales = db.locales.filter((row) => row.parent !== id$(0)); return { rows: [] }
        case 'sceneExists': return { rows: [{ present: db.scenes.some((row) => row.key === text$(0)) }] }
        case 'insertScene': db.scenes.push({ id: ++seq.s, stable: text$(0), key: text$(1), stamp: text$(2) }); return { rows: [] }
      }
    },
  }
  /** The rows in the fixture's shape (no timestamps). */
  const tables = () => ({
    jewelry_collections: db.collections.map((row) => ({ _status: row.status, id: row.id, stable_id: row.stable })),
    jewelry_collections_locales: db.locales.map((row) => ({ _locale: row.locale, _parent_id: row.parent, id: row.id, name: row.name })),
    _jewelry_collections_v: db.versions.map((row) => ({ id: row.id, latest: row.latest, parent_id: row.parent, published_locale: null, snapshot: null, version__status: row.status, version_stable_id: row.stable })),
    _jewelry_collections_v_locales: db.versionLocales.map((row) => ({ _locale: row.locale, _parent_id: row.parent, id: row.id, version_name: row.name })),
    jewelry_scenes: db.scenes.map((row) => ({ id: row.id, scene_key: row.key, stable_id: row.stable })),
    jewelry_scenes_rels: [],
  })
  return { client, db, seq, statements, tables }
}

const fixture = JSON.parse(readFileSync(new URL('../../tests/integration/seeded-rows.json', import.meta.url), 'utf8')) as {
  tables: Record<string, unknown[]>
  sequences: Record<string, string | null>
}

describe('native demo seed (in-memory model)', () => {
  it('writes the recorded rows on an empty database, in the order Payload\'s calls wrote them', async () => {
    const { client, seq, statements, tables } = model()
    expect(await seedCatalog(client)).toEqual({ collections: ['signature', 'mariage'], scenes: ['new-arrivals', 'rings', 'necklaces', 'bracelets'] })
    expect(tables()).toEqual(fixture.tables)
    // Every serial value used is still a row id or was deleted, as the fixture's sequences say.
    expect([seq.c, seq.l, seq.v, seq.vl, seq.s].map(String)).toEqual([
      fixture.sequences.jewelry_collections, fixture.sequences.jewelry_collections_locales, fixture.sequences._jewelry_collections_v,
      fixture.sequences._jewelry_collections_v_locales, fixture.sequences.jewelry_scenes,
    ])
    const collection = [
      'collectionExists', 'insertCollection', 'insertCollectionLocale', 'insertVersionFromMain', 'insertVersionLocale', 'clearOlderLatest',
      'latestVersion', 'versionNames', 'publishFromVersion', 'deleteCollectionLocales', 'insertCollectionLocale', 'insertCollectionLocale',
      'insertVersionFromMain', 'insertVersionLocale', 'insertVersionLocale', 'clearOlderLatest',
    ]
    expect(statements).toEqual([...collection, ...collection, ...Array.from({ length: 4 }, () => ['sceneExists', 'insertScene']).flat()])
  })

  it('stamps each collection like Payload: the versions copy the main row\'s dates, and timestamps strictly increase', async () => {
    const { client, db } = model()
    await seedCatalog(client)
    for (const main of db.collections) {
      const [first, latest] = db.versions.filter((row) => row.parent === main.id)
      expect(first.versionCreated).toBe(main.created)
      expect(latest.versionCreated).toBe(main.created)
      expect(latest.versionUpdated).toBe(main.updated)
      expect(first.versionUpdated < first.stamp && first.stamp < main.updated && main.updated < latest.stamp).toBe(true)
    }
    const stamps = [...db.collections.map((row) => row.created), ...db.versions.map((row) => row.stamp), ...db.scenes.map((row) => row.stamp)]
    for (const stamp of stamps) expect(new Date(stamp).toISOString()).toBe(stamp)
  })

  it('writes nothing on a second run, and skips what exists one by one', async () => {
    const { client, statements, tables } = model()
    await seedCatalog(client)
    const before = JSON.stringify(tables())
    statements.length = 0
    expect(await seedCatalog(client)).toEqual({ collections: [], scenes: [] })
    expect(statements).toEqual(['collectionExists', 'collectionExists', 'sceneExists', 'sceneExists', 'sceneExists', 'sceneExists'])
    expect(JSON.stringify(tables())).toBe(before)
  })

  it('never seeds the promotions scene (campaigns are outside this seed)', async () => {
    const { client, db } = model()
    await seedCatalog(client)
    expect(db.scenes.map((row) => row.key)).not.toContain('promotions')
  })

  it('stops at a failed statement or an unexpected answer (the caller then rolls its transaction back)', async () => {
    const failing = model()
    const query = failing.client.query.bind(failing.client)
    failing.client.query = async (text, values) => {
      if (text === SEED_SQL.insertScene) throw Object.assign(new Error('duplicate key'), { code: '23505' })
      return query(text, values)
    }
    await expect(seedCatalog(failing.client)).rejects.toMatchObject({ code: '23505' })

    const unpublished = model()
    const answer = unpublished.client.query.bind(unpublished.client)
    unpublished.client.query = async (text, values) => text === SEED_SQL.publishFromVersion ? { rows: [] } : answer(text, values)
    await expect(seedCatalog(unpublished.client)).rejects.toThrow('The seed could not publish a collection')

    const unreadable = model()
    const read = unreadable.client.query.bind(unreadable.client)
    unreadable.client.query = async (text, values) => text === SEED_SQL.insertCollection ? { rows: [{ id: '1' }] } : read(text, values)
    await expect(seedCatalog(unreadable.client)).rejects.toThrow('The seed read an unexpected id')
  })

  it('sends only statements the transaction handle accepts (scripts/seed.ts runs them through withTransaction)', () => {
    for (const text of [CATALOG_WRITE_LOCK_SQL, ...Object.values(SEED_SQL)]) expect(refusedStatement(text), text).toBe(false)
  })

  it('sends single, schema-qualified statements', () => {
    for (const [key, text] of Object.entries(SEED_SQL)) {
      expect(text, key).not.toContain(';')
      expect(text, key).toMatch(/\bpublic\.(?:_?jewelry_)/)
      expect(text, key).not.toMatch(/\b(?:FROM|INTO|UPDATE)\s+(?!public\.)(?:"?_?jewelry)/i)
    }
  })

  it('the clock never repeats or goes back, even within one millisecond', () => {
    const now = seedClock()
    const stamps = Array.from({ length: 50 }, () => now())
    for (let index = 1; index < stamps.length; index++) expect(stamps[index] > stamps[index - 1]).toBe(true)
  })
})
