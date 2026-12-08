ALTER TABLE "engine_v2_price_points" ADD COLUMN "confidence" varchar(16);--> statement-breakpoint
DROP INDEX "engine_v2_price_points_uidx";--> statement-breakpoint
-- The old index included block_number, always null, so it never deduplicated.
CREATE TEMPORARY TABLE "price_point_duplicates" ON COMMIT DROP AS
SELECT "id", "kept_id" FROM (
  SELECT "id", first_value("id") OVER (
    PARTITION BY "chain_id", "token_address", "priced_at", "source_provider", "resolution"
    ORDER BY ("status" = 'resolved' AND "price_usd" IS NOT NULL) DESC, "created_at" DESC, "id"
  ) AS "kept_id"
  FROM "engine_v2_price_points"
  WHERE "priced_at" IS NOT NULL
) AS "ranked" WHERE "id" <> "kept_id";--> statement-breakpoint
UPDATE "engine_v2_valuations" AS "v" SET "price_point_id" = "d"."kept_id"
FROM "price_point_duplicates" AS "d" WHERE "v"."price_point_id" = "d"."id";--> statement-breakpoint
DELETE FROM "engine_v2_price_points" WHERE "id" IN (SELECT "id" FROM "price_point_duplicates");--> statement-breakpoint
CREATE UNIQUE INDEX "engine_v2_price_points_identity_uidx" ON "engine_v2_price_points" USING btree ("chain_id","token_address","priced_at","source_provider","resolution");--> statement-breakpoint
-- Copy the other price history before 0019 drops it.
INSERT INTO "engine_v2_price_points" ("id", "chain_id", "token_address", "priced_at", "price_usd", "source_provider", "resolution", "status", "confidence", "metadata_json", "created_at")
SELECT "id", "chain_id", lower("token_address"), "priced_at", "price_usd", "source",
  CASE "resolution" WHEN '1d' THEN 'daily' WHEN '1h' THEN 'hourly' ELSE "resolution" END,
  'resolved', "confidence", "metadata_json", "created_at"
FROM "price_points"
ON CONFLICT DO NOTHING;
