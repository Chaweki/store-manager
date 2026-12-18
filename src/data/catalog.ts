import type { StoreCatalog } from '@/domain/types'

import { categories, collections } from './products'
import { scenes } from './scenes'
import { store } from './store'

/**
 * The catalogue's fixed frame: the fictional store's identity, categories, collections and windows. Pieces, photos and
 * prices always come from the database: the frame holds none.
 */
export const catalog: StoreCatalog = { store, media: [], categories, collections, products: [], scenes }
