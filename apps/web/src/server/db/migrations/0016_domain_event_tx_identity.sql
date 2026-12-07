DROP INDEX "engine_v2_domain_events_identity_uidx";--> statement-breakpoint
ALTER TABLE "engine_v2_domain_events" ADD COLUMN "tx_event_index" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- The old identity included the wallet-wide sequence index, which shifts when
-- history grows, so a re-analysis could store a second event for the same
-- transaction. Every stored transaction has produced exactly one event, so
-- keep the most recently written one per transaction. Events are derived data
-- that a full re-analysis rebuilds; links cascade and other references are
-- set null by their foreign keys.
DELETE FROM "engine_v2_domain_events" AS stale
USING (
  SELECT "id", row_number() OVER (
    PARTITION BY "chain_id", "wallet_address", "tx_hash"
    ORDER BY "created_at" DESC, "sequence_index" DESC, "id" DESC
  ) AS rank
  FROM "engine_v2_domain_events"
) AS ranked
WHERE stale."id" = ranked."id" AND ranked.rank > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "engine_v2_domain_events_tx_identity_uidx" ON "engine_v2_domain_events" USING btree ("chain_id","wallet_address","tx_hash","tx_event_index");
