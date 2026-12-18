import * as migration_20261025_102944_initial_jewelry_slice from './20261025_102944_initial_jewelry_slice';
import * as migration_20261025_225840_media_storage from './20261025_225840_media_storage';
import * as migration_20261030_195121_product_photos from './20261030_195121_product_photos';
import * as migration_20261031_121919_v207_store_currency from './20261031_121919_v207_store_currency';
import * as migration_20261101_020000_v208b_custom_pricing from './20261101_020000_v208b_custom_pricing';
import * as migration_20261105_181902_v209_gold_quotes from './20261105_181902_v209_gold_quotes';
import * as migration_20261105_200903_v209_calculated_price_drafts from './20261105_200903_v209_calculated_price_drafts';
import * as migration_20261106_102459_v209_calculated_price_reviews from './20261106_102459_v209_calculated_price_reviews';
import * as migration_20261106_162615_v209_calculated_price_approvals from './20261106_162615_v209_calculated_price_approvals';
import * as migration_20261106_193035_v209_calculated_price_activation from './20261106_193035_v209_calculated_price_activation';
import * as migration_20261113_180000_napi09c_revisions_receipts from './20261113_180000_napi09c_revisions_receipts';
import * as migration_20261115_190000_v200_pricing_guard_locks from './20261115_190000_v200_pricing_guard_locks';
import * as migration_20261120_120000_m8_store_settings from './20261120_120000_m8_store_settings';
import * as migration_20261129_210000_r29_s3a_exchange_rate_profiles from './20261129_210000_r29_s3a_exchange_rate_profiles';
import * as migration_20261129_210100_r29_s3a_store_pricing_rules from './20261129_210100_r29_s3a_store_pricing_rules';
import * as migration_20261130_120000_r29_s3b_pricing_chain from './20261130_120000_r29_s3b_pricing_chain';

export const migrations = [
  {
    up: migration_20261025_102944_initial_jewelry_slice.up,
    down: migration_20261025_102944_initial_jewelry_slice.down,
    name: '20261025_102944_initial_jewelry_slice',
  },
  {
    up: migration_20261025_225840_media_storage.up,
    down: migration_20261025_225840_media_storage.down,
    name: '20261025_225840_media_storage',
  },
  {
    up: migration_20261030_195121_product_photos.up,
    down: migration_20261030_195121_product_photos.down,
    name: '20261030_195121_product_photos',
  },
  {
    up: migration_20261031_121919_v207_store_currency.up,
    down: migration_20261031_121919_v207_store_currency.down,
    name: '20261031_121919_v207_store_currency',
  },
  {
    up: migration_20261101_020000_v208b_custom_pricing.up,
    down: migration_20261101_020000_v208b_custom_pricing.down,
    name: '20261101_020000_v208b_custom_pricing',
  },
  {
    up: migration_20261105_181902_v209_gold_quotes.up,
    down: migration_20261105_181902_v209_gold_quotes.down,
    name: '20261105_181902_v209_gold_quotes',
  },
  {
    up: migration_20261105_200903_v209_calculated_price_drafts.up,
    down: migration_20261105_200903_v209_calculated_price_drafts.down,
    name: '20261105_200903_v209_calculated_price_drafts',
  },
  {
    up: migration_20261106_102459_v209_calculated_price_reviews.up,
    down: migration_20261106_102459_v209_calculated_price_reviews.down,
    name: '20261106_102459_v209_calculated_price_reviews',
  },
  {
    up: migration_20261106_162615_v209_calculated_price_approvals.up,
    down: migration_20261106_162615_v209_calculated_price_approvals.down,
    name: '20261106_162615_v209_calculated_price_approvals',
  },
  {
    up: migration_20261106_193035_v209_calculated_price_activation.up,
    down: migration_20261106_193035_v209_calculated_price_activation.down,
    name: '20261106_193035_v209_calculated_price_activation'
  },
  {
    up: migration_20261113_180000_napi09c_revisions_receipts.up,
    down: migration_20261113_180000_napi09c_revisions_receipts.down,
    name: '20261113_180000_napi09c_revisions_receipts',
  },
  {
    up: migration_20261115_190000_v200_pricing_guard_locks.up,
    down: migration_20261115_190000_v200_pricing_guard_locks.down,
    name: '20261115_190000_v200_pricing_guard_locks',
  },
  {
    up: migration_20261120_120000_m8_store_settings.up,
    down: migration_20261120_120000_m8_store_settings.down,
    name: '20261120_120000_m8_store_settings',
  },
  {
    up: migration_20261129_210000_r29_s3a_exchange_rate_profiles.up,
    down: migration_20261129_210000_r29_s3a_exchange_rate_profiles.down,
    name: '20261129_210000_r29_s3a_exchange_rate_profiles',
  },
  {
    up: migration_20261129_210100_r29_s3a_store_pricing_rules.up,
    down: migration_20261129_210100_r29_s3a_store_pricing_rules.down,
    name: '20261129_210100_r29_s3a_store_pricing_rules',
  },
  {
    up: migration_20261130_120000_r29_s3b_pricing_chain.up,
    down: migration_20261130_120000_r29_s3b_pricing_chain.down,
    name: '20261130_120000_r29_s3b_pricing_chain',
  },
];
