import { describe, expect, it } from 'vitest'

import { databaseProfile } from './database-profile'
import { UNSUPPORTED_DATABASE_SETTINGS } from './storefront-pool'

const local = { DJS_DATABASE_MODE: 'local', DJS_DATABASE_URI: 'postgresql://djs_local:secret@127.0.0.1:55432/djs_local' }
const test = { ...local, DJS_DATABASE_MODE: 'test', DJS_DATABASE_URI: 'postgresql://djs_test:secret@127.0.0.1:55432/djs_test' }
const v3 = { DJS_DATABASE_MODE: 'local', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_URI: 'postgresql://djs_v3_manager:secret@127.0.0.1:54650/djs_v3_dev' }

describe('database profiles', () => {
  it('keeps local and test databases isolated', () => {
    expect(databaseProfile(local).mode).toBe('local')
    expect(databaseProfile(test).mode).toBe('test')
    expect(() => databaseProfile({ ...local, DJS_DATABASE_URI: test.DJS_DATABASE_URI })).toThrow()
    // djs_local, never the former djs_dev name, which the native authority's installer refuses.
    expect(() => databaseProfile({ ...local, DJS_DATABASE_URI: 'postgresql://djs_local:secret@127.0.0.1:55432/djs_dev' })).toThrow('local requires its dedicated loopback database')
    expect(() => databaseProfile({ ...local, DJS_DATABASE_URI: 'postgresql://djs_local:secret@db.example.com:55432/djs_local' })).toThrow('local requires its dedicated loopback database')
  })

  it('connects over plain TCP to loopback only, with a bounded pool', () => {
    for (const env of [local, test, v3]) expect(databaseProfile(env).pool).toEqual({ connectionString: env.DJS_DATABASE_URI, ssl: false, max: 5, connectionTimeoutMillis: 5000 })
  })

  it('refuses every other database mode, hosted included, and no mode at all', () => {
    for (const mode of ['hosted', 'production', 'staging', 'LOCAL', '', undefined]) {
      expect(() => databaseProfile({ ...local, DJS_DATABASE_MODE: mode }), String(mode)).toThrow('DJS_DATABASE_MODE must be local or test (this showcase runs locally only)')
      expect(() => databaseProfile({ ...v3, DJS_DATABASE_MODE: mode }), `V3 ${String(mode)}`).toThrow('DJS_DATABASE_MODE must be local or test (this showcase runs locally only)')
    }
  })

  it('refuses every setting of the retired hosted profiles in every mode, even empty', () => {
    expect(UNSUPPORTED_DATABASE_SETTINGS).toEqual(expect.arrayContaining(['DJS_DATABASE_TLS', 'DJS_DATABASE_CA_CERT', 'DJS_DATABASE_ID', 'DJS_SUPABASE_PROJECT_REF', 'DJS_DATABASE_PROVIDER', 'DJS_DATABASE_CONNECTION_ROLE', 'DJS_HOSTED_REHEARSAL']))
    for (const name of UNSUPPORTED_DATABASE_SETTINGS) {
      for (const value of ['1', '']) {
        for (const env of [local, test, v3]) {
          expect(() => databaseProfile({ ...env, [name]: value }), `${name}=${value} ${env.DJS_DATABASE_URI}`).toThrow('Hosted database settings cannot be used in local or test mode')
        }
      }
    }
  })

  it('requires an explicit loopback URI without URL options', () => {
    for (const uri of [undefined, '', 'not a uri', 'http://djs_local:secret@127.0.0.1:55432/djs_local', 'postgresql://djs_local@127.0.0.1:55432/djs_local',
      'postgresql://djs_local:secret@127.0.0.1/djs_local', 'postgresql://djs_local:secret@127.0.0.1:55432/', `${local.DJS_DATABASE_URI}?sslmode=disable`, `${local.DJS_DATABASE_URI}#x`]) {
      expect(() => databaseProfile({ ...local, DJS_DATABASE_URI: uri }), String(uri)).toThrow()
    }
  })

  describe('the V3 authority', () => {
    it('accepts exactly djs_v3_manager on a loopback djs_v3_* database in local mode', () => {
      expect(databaseProfile(v3).mode).toBe('local')
      expect(databaseProfile({ ...v3, DJS_DATABASE_URI: v3.DJS_DATABASE_URI.replace('127.0.0.1', 'localhost') }).mode).toBe('local')
    })

    it.each([
      ['an unknown authority', { DJS_DATABASE_AUTHORITY: 'v2' }, 'DJS_DATABASE_AUTHORITY must be v3 when set'],
      ['test mode', { DJS_DATABASE_MODE: 'test' }, 'The V3 authority runs in local development only (DJS_DATABASE_MODE=local)'],
      ['a remote host', { DJS_DATABASE_URI: v3.DJS_DATABASE_URI.replace('127.0.0.1', 'db.example.invalid') }, 'The V3 authority requires a loopback djs_v3_* database'],
      ['a V2 database', { DJS_DATABASE_URI: v3.DJS_DATABASE_URI.replace('/djs_v3_dev', '/djs_local') }, 'The V3 authority requires a loopback djs_v3_* database'],
      ['the storefront login', { DJS_DATABASE_URI: v3.DJS_DATABASE_URI.replace('djs_v3_manager', 'djs_v3_storefront') }, 'The V3 authority requires the djs_v3_manager login'],
      ['the installer login', { DJS_DATABASE_URI: v3.DJS_DATABASE_URI.replace('djs_v3_manager', 'djs_v3_installer') }, 'The V3 authority requires the djs_v3_manager login'],
      ['the server superuser', { DJS_DATABASE_URI: v3.DJS_DATABASE_URI.replace('djs_v3_manager', 'postgres') }, 'The V3 authority requires the djs_v3_manager login'],
    ])('refuses %s', (_label, change, message) => {
      expect(() => databaseProfile({ ...v3, ...change })).toThrow(message)
    })
  })
})
