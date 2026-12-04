-- Data migration: the Stock Token market-data pipeline now reads oracle state
-- through the free Blockscout instance instead of the paid Chainlink Data
-- Streams/feed integration. Rename the persisted oracle integration type so
-- every reader (`blockscout_stock_token`) agrees with the new pipeline.
UPDATE "chain_oracle_registry"
SET "oracle_type" = 'blockscout_stock_token'
WHERE "oracle_type" = 'chainlink_stock_token'
  AND NOT EXISTS (
    SELECT 1
    FROM "chain_oracle_registry" AS existing
    WHERE existing."chain_id" = "chain_oracle_registry"."chain_id"
      AND existing."asset_address" = "chain_oracle_registry"."asset_address"
      AND existing."oracle_type" = 'blockscout_stock_token'
  );
