
import { describe, expect, it } from 'vitest'

import { store } from '@/data/store'

import {
  assertLiveData,
  assertStoreModeEnvironment,
  FICTIONAL_STORE_NAMES,
  isDemonstrationMediaPath,
  isDemonstrationReference,
  isLiveReference,
  liveDataProblems,
  liveEnvironmentProblems,
  publicOrigin,
  storeMode,
} from './store-mode'

// The deployment's store mode and its fail-closed checks.

/** The one environment the checks allow live mode in: a production storefront build with the CMS catalogue open. */
const LIVE = { DJS_STORE_MODE: 'live', DJS_RUNTIME_IDENTITY: 'storefront', NODE_ENV: 'production', DJS_PUBLIC_ORIGIN: 'https://boutique.example', DJS_PUBLIC_CATALOG_ENABLED: 'true', DJS_CATALOG_SOURCE: 'cms' }

describe('storeMode', () => {
  it('is the demonstration unless the deployment says live, and refuses anything else', () => {
    expect(storeMode({})).toBe('demonstration')
    expect(storeMode({ DJS_STORE_MODE: '' })).toBe('demonstration')
    expect(storeMode({ DJS_STORE_MODE: 'demonstration' })).toBe('demonstration')
    expect(storeMode({ DJS_STORE_MODE: 'live' })).toBe('live')
    for (const value of ['Live', 'LIVE', ' live', 'live ', 'production', 'demo', 'true', '1'])
      expect(() => storeMode({ DJS_STORE_MODE: value })).toThrow('Invalid DJS_STORE_MODE: demonstration or live')
  })

  it('never repeats the unknown value', () => {
    expect(() => storeMode({ DJS_STORE_MODE: 'secret-value' })).toThrow(expect.objectContaining({ message: expect.not.stringContaining('secret-value') }))
  })
})

describe('publicOrigin', () => {
  it('accepts only a normalized public https origin', () => {
    expect(publicOrigin({ DJS_PUBLIC_ORIGIN: 'https://boutique.example' })).toBe('https://boutique.example')
    expect(publicOrigin({ DJS_PUBLIC_ORIGIN: 'https://boutique.example/' })).toBe('https://boutique.example')
    expect(publicOrigin({ DJS_PUBLIC_ORIGIN: 'https://www.xn--bijou-9ta.example' })).toBe('https://www.xn--bijou-9ta.example')
    for (const value of [
      undefined, '', 'boutique.example', 'http://boutique.example', 'https://boutique.example:8443', 'https://user:pw@boutique.example',
      'https://boutique.example/fr', 'https://boutique.example/?a=1', 'https://boutique.example/#x', 'https://localhost', 'https://shop.localhost',
      'https://shop.local', 'https://shop.internal', 'https://shop.invalid', 'https://127.0.0.1', 'https://[::1]', 'https://Boutique.Example',
      'https://boutique.example//', ' https://boutique.example', 'https://boutique', 'ftp://boutique.example',
    ]) expect(publicOrigin({ DJS_PUBLIC_ORIGIN: value }), String(value)).toBeNull()
  })
})

describe('liveEnvironmentProblems and assertStoreModeEnvironment', () => {
  it('allows the demonstration in every environment, as before', () => {
    for (const env of [{}, { DJS_RUNTIME_IDENTITY: 'manager' }, { DJS_CATALOG_SOURCE: 'fixture', DJS_HOMEPAGE_FIXTURE: 'motion', NODE_ENV: 'development' }])
      expect(assertStoreModeEnvironment(env)).toBe('demonstration')
  })

  it('allows live mode only in a production storefront with a public origin and the CMS catalogue open', () => {
    expect(liveEnvironmentProblems(LIVE)).toEqual([])
    expect(assertStoreModeEnvironment(LIVE)).toBe('live')
    // The catalogue source defaults to the CMS.
    expect(assertStoreModeEnvironment({ ...LIVE, DJS_CATALOG_SOURCE: undefined })).toBe('live')
  })

  it.each([
    ['identity', { DJS_RUNTIME_IDENTITY: 'manager' }],
    ['identity', { DJS_RUNTIME_IDENTITY: undefined }],
    ['node-env', { NODE_ENV: 'development' }],
    ['node-env', { NODE_ENV: 'test' }],
    ['origin', { DJS_PUBLIC_ORIGIN: undefined }],
    ['origin', { DJS_PUBLIC_ORIGIN: 'http://boutique.example' }],
    ['catalog-source', { DJS_CATALOG_SOURCE: 'fixture' }],
    ['public-catalog', { DJS_PUBLIC_CATALOG_ENABLED: undefined }],
    ['public-catalog', { DJS_PUBLIC_CATALOG_ENABLED: '1' }],
    ['homepage-fixture', { DJS_HOMEPAGE_FIXTURE: 'default' }],
    ['fixture-gallery', { DJS_FIXTURE_GALLERY: '1' }],
    ['test-database', { DJS_DATABASE_MODE: 'test' }],
    ['test-database', { DJS_TEST_DATABASE_MARKER: 'marker' }],
    ['dev-routes', { DJS_E2E_KEEP_DEV_ROUTES: '1' }],
  ] as const)('refuses live mode with %s (%j), naming the code only', (code, change) => {
    const env = { ...LIVE, ...change }
    expect(liveEnvironmentProblems(env)).toEqual([code])
    expect(() => assertStoreModeEnvironment(env)).toThrow(`Live store mode refused: ${code}`)
  })

  it('names every problem at once and never a configured value', () => {
    const env = { DJS_STORE_MODE: 'live', DJS_PUBLIC_ORIGIN: 'http://private-host.example', DJS_TEST_DATABASE_MARKER: 'secret-marker', DJS_CATALOG_SOURCE: 'fixture' }
    let message = ''
    try {
      assertStoreModeEnvironment(env)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toBe('Live store mode refused: identity, node-env, origin, catalog-source, public-catalog, test-database')
    expect(message).not.toMatch(/private-host|secret-marker|fixture/)
  })
})

describe('references', () => {
  it('marks every demonstration reference, the DEMO- prefix rule', () => {
    for (const value of ['DEMO-CMS-1', 'demo-cms-1', 'XY-DEMO-RING-01', ' DEMO-1', 'DEMO-'])
      expect(isDemonstrationReference(value), value).toBe(true)
    for (const value of ['RING-001', 'DEMOS-1', 'XDEMO-1', '', null, undefined, 42])
      expect(isDemonstrationReference(value), String(value)).toBe(false)
  })

  it('takes a live reference of 1 to 64 safe characters, never a demonstration one', () => {
    for (const value of ['R', 'RING-001', 'bague.or_18k-2', 'A'.repeat(64)]) expect(isLiveReference(value), value).toBe(true)
    for (const value of ['DEMO-CMS-1', 'XY-DEMO-1', '', '-RING', 'RING-', 'RING 1', 'RING/1', 'A'.repeat(65), 'BAGUE-É', null, 7])
      expect(isLiveReference(value), String(value)).toBe(false)
  })
})

describe('liveDataProblems and assertLiveData', () => {
  const real = { nameFr: 'Atelier Lune', nameAr: 'أتيليه لون', products: [{ reference: 'RING-001', slug: 'bague-lune' }] }

  it('allows a store whose saved names and published pieces are not the demonstration\'s', () => {
    expect(liveDataProblems(real)).toEqual([])
    expect(() => assertLiveData(real)).not.toThrow()
    expect(liveDataProblems({ ...real, nameAr: null, products: [] })).toEqual([])
    // A word that only contains a demonstration word is not one.
    expect(liveDataProblems({ ...real, nameFr: 'Démonia Bijoux', nameAr: 'Fictivia' })).toEqual([])
  })

  it('refuses the fictional store\'s names, including the frame\'s', () => {
    expect(FICTIONAL_STORE_NAMES).toContain(store.name)
    for (const name of [...FICTIONAL_STORE_NAMES, ' maison ondaine ', 'MAISON ONDAINE', 'Ondaine Joaillerie', 'Bijoux (démonstration)', 'Bijoux démo', 'Boutique demo', 'Fictional Jewels', 'Maison fictive', 'دار · عرض تجريبي'])
      expect(liveDataProblems({ ...real, nameFr: name }), name).toEqual(['store-name'])
    expect(liveDataProblems({ ...real, nameAr: 'ميزون أوندين · عرض تجريبي' })).toEqual(['store-name'])
    // The fictional brand and the demonstration's words in Arabic, with an article, a feminine ending,
    // without the hamza, or split by an invisible bidi mark (the storefront writes « دار‏أوندين »).
    // Its scoped re-check: a tatweel or vowel marks inside the word, and the brand joined or accented in Latin script.
    for (const name of ['ميزون أوندين', 'ميزون اوندين', 'دار\u200Fأوندين', 'أونـــدين', 'أُونْدِين', 'تَجْرِيبِي', 'متجر تجريبي', 'المتجر التجريبي', 'مجوهرات وهمية', 'متجر افتراضي'])
      expect(liveDataProblems({ ...real, nameAr: name }), name).toEqual(['store-name'])
    for (const name of ['On\u200Bdaine', 'MaisonOndaine', 'Maison Ondaïne', 'Bijoux Démo'])
      expect(liveDataProblems({ ...real, nameFr: name }), name).toEqual(['store-name'])
    // A name with none of them is a store's (« تجربة », a trial, is not the demonstration's word).
    for (const name of ['أتيليه لون', 'متجر تجربة الشمال', 'دار المجوهرات', 'مجوهرات فهمي', 'الهاشمي', 'ذهب وهمسات', 'روندين', 'الوهيبي', 'دار الماس'])
      expect(liveDataProblems({ ...real, nameAr: name }), name).toEqual([])
    for (const name of ['Bijouterie Démontée', 'Boutique essai Nord', 'La Fontaine']) expect(liveDataProblems({ ...real, nameFr: name }), name).toEqual([])
  })

  it('finds the demonstration photos\' path under every spelling Next serves it by', () => {
    for (const path of ['/demo-media/a.jpg', '/demo-media', '/%64emo-media/a.jpg', '/demo-media%2Fa.jpg', '/DEMO-MEDIA/a.jpg', '/Demo-Media/a.jpg', '//demo-media/a.jpg', '/%2Fdemo-media/a.jpg', '/%5Cdemo-media/a.jpg', '/%E0%A4%A'])
      expect(isDemonstrationMediaPath(path), path).toBe(true)
    for (const path of ['/', '/fr', '/demo-mediathèque', '/demo-media-x/a.jpg', '/jewelry-media/9', '/fr/demo-media/a.jpg', '/%2564emo-media/a.jpg'])
      expect(isDemonstrationMediaPath(path), path).toBe(false)
  })

  it('refuses any published piece with a demonstration reference or slug, and names the codes only', () => {
    expect(liveDataProblems({ ...real, products: [...real.products, { reference: 'DEMO-CMS-9f1', slug: 'bague' }] })).toEqual(['demo-reference'])
    for (const slug of ['demo-bague-lune', 'xy-demo-bague-1', 'DEMO-x'])
      expect(liveDataProblems({ ...real, products: [...real.products, { reference: 'RING-2', slug }] }), slug).toEqual(['demo-slug'])
    expect(liveDataProblems({ ...real, products: [{ reference: 'RING-2', slug: 'bague-demo-lune' }] })).toEqual([])
    const facts = { nameFr: 'Maison Ondaine · démo', nameAr: null, products: [{ reference: 'DEMO-CMS-1', slug: 'demo-ring' }] }
    expect(() => assertLiveData(facts)).toThrow(/^Live store mode refused: store-name, demo-reference, demo-slug$/)
  })
})
