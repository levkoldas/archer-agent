CREATE TABLE "external_read_mutations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"connection_id" uuid NOT NULL,
	"operation_reference" text NOT NULL,
	"operation_type" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_read_mutation_state" CHECK ("external_read_mutations"."state" in ('open', 'ambiguous', 'settled'))
);
--> statement-breakpoint
CREATE TABLE "external_read_revisions" (
	"scope_kind" text NOT NULL,
	"scope_id" text NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_read_revisions_scope_kind_scope_id_pk" PRIMARY KEY("scope_kind","scope_id"),
	CONSTRAINT "external_read_revision_nonnegative" CHECK ("external_read_revisions"."revision" >= 0),
	CONSTRAINT "external_read_revision_scope" CHECK ("external_read_revisions"."scope_kind" in ('broker_connection', 'chain_registry', 'dex_projection'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "external_read_mutation_operation" ON "external_read_mutations" USING btree ("operation_reference");--> statement-breakpoint
CREATE INDEX "external_read_mutation_unresolved" ON "external_read_mutations" USING btree ("connection_id","created_at") WHERE "external_read_mutations"."state" <> 'settled';
--> statement-breakpoint
-- Statement-local domain revisions commit atomically with every writer,
-- including operator updates. At most one increment per scope per transaction.
CREATE FUNCTION bump_external_read_scope(scope_kind_value text, scope_id_value text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE flag_name text := 'rha.read_' || scope_kind_value || '_' || md5(scope_id_value);
BEGIN
  IF current_setting(flag_name, true) = '1' THEN RETURN; END IF;
  INSERT INTO external_read_revisions(scope_kind, scope_id, revision)
  VALUES(scope_kind_value, scope_id_value, 1)
  ON CONFLICT(scope_kind, scope_id) DO UPDATE SET revision = external_read_revisions.revision + 1, updated_at = now();
  PERFORM set_config(flag_name, '1', true);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION external_broker_connection_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(OLD.status, OLD.enabled, OLD.auth_fingerprint, OLD.configuration_revision, OLD.endpoint_origin, OLD.endpoint_path_hash, OLD.connected_at, OLD.catalog_revision, OLD.discovery_fingerprint)
    IS DISTINCT FROM ROW(NEW.status, NEW.enabled, NEW.auth_fingerprint, NEW.configuration_revision, NEW.endpoint_origin, NEW.endpoint_path_hash, NEW.connected_at, NEW.catalog_revision, NEW.discovery_fingerprint) THEN
    PERFORM bump_external_read_scope('broker_connection', NEW.id::text);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER external_broker_connection_changed AFTER UPDATE ON robinhood_connections FOR EACH ROW EXECUTE FUNCTION external_broker_connection_changed();
--> statement-breakpoint
CREATE FUNCTION external_chain_projection_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE chain integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    FOR chain IN SELECT DISTINCT chain_id FROM old_rows LOOP
      PERFORM bump_external_read_scope(TG_ARGV[0], 'chain:' || chain::text);
    END LOOP;
  ELSIF TG_OP = 'UPDATE' THEN
    FOR chain IN SELECT DISTINCT chain_id FROM (
      SELECT (item->>'chain_id')::integer AS chain_id FROM (
        (SELECT to_jsonb(n) - ARRAY['updated_at','verified_at','last_verified_at'] AS item FROM new_rows n
         EXCEPT SELECT to_jsonb(o) - ARRAY['updated_at','verified_at','last_verified_at'] FROM old_rows o)
        UNION
        (SELECT to_jsonb(o) - ARRAY['updated_at','verified_at','last_verified_at'] FROM old_rows o
         EXCEPT SELECT to_jsonb(n) - ARRAY['updated_at','verified_at','last_verified_at'] FROM new_rows n)
      ) delta
    ) changed LOOP
      PERFORM bump_external_read_scope(TG_ARGV[0], 'chain:' || chain::text);
    END LOOP;
  ELSE
    FOR chain IN SELECT DISTINCT chain_id FROM new_rows LOOP
      PERFORM bump_external_read_scope(TG_ARGV[0], 'chain:' || chain::text);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER external_revision_insert AFTER INSERT ON chain_token_registry REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('chain_registry');
--> statement-breakpoint
CREATE TRIGGER external_revision_update AFTER UPDATE ON chain_token_registry REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('chain_registry');
--> statement-breakpoint
CREATE TRIGGER external_revision_delete AFTER DELETE ON chain_token_registry REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('chain_registry');
--> statement-breakpoint
CREATE TRIGGER external_revision_insert AFTER INSERT ON chain_contract_registry REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('chain_registry');
--> statement-breakpoint
CREATE TRIGGER external_revision_update AFTER UPDATE ON chain_contract_registry REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('chain_registry');
--> statement-breakpoint
CREATE TRIGGER external_revision_delete AFTER DELETE ON chain_contract_registry REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('chain_registry');
--> statement-breakpoint
CREATE TRIGGER external_revision_insert AFTER INSERT ON stock_token_dex_pair REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('dex_projection');
--> statement-breakpoint
CREATE TRIGGER external_revision_update AFTER UPDATE ON stock_token_dex_pair REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('dex_projection');
--> statement-breakpoint
CREATE TRIGGER external_revision_delete AFTER DELETE ON stock_token_dex_pair REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('dex_projection');
--> statement-breakpoint
CREATE TRIGGER external_revision_insert AFTER INSERT ON stock_token_dex_market_state REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('dex_projection');
--> statement-breakpoint
CREATE TRIGGER external_revision_update AFTER UPDATE ON stock_token_dex_market_state REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('dex_projection');
--> statement-breakpoint
CREATE TRIGGER external_revision_delete AFTER DELETE ON stock_token_dex_market_state REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('dex_projection');
--> statement-breakpoint
CREATE TRIGGER external_revision_insert AFTER INSERT ON stock_token_dex_price_candle REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('dex_projection');
--> statement-breakpoint
CREATE TRIGGER external_revision_update AFTER UPDATE ON stock_token_dex_price_candle REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('dex_projection');
--> statement-breakpoint
CREATE TRIGGER external_revision_delete AFTER DELETE ON stock_token_dex_price_candle REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION external_chain_projection_changed('dex_projection');
