CREATE TYPE "public"."a2a_binding" AS ENUM('http_json', 'jsonrpc', 'grpc');--> statement-breakpoint
CREATE TYPE "public"."a2a_connection_auth_type" AS ENUM('none', 'bearer', 'api_key_header', 'oauth2');--> statement-breakpoint
CREATE TYPE "public"."a2a_connection_source" AS ENUM('catalog', 'custom');--> statement-breakpoint
CREATE TYPE "public"."a2a_connection_status" AS ENUM('pending', 'verifying', 'connected', 'auth_required', 'needs_review', 'unhealthy', 'revoked', 'error');--> statement-breakpoint
CREATE TYPE "public"."a2a_principal_kind" AS ENUM('oidc_subject', 'service_token', 'internal_user');--> statement-breakpoint
CREATE TYPE "public"."a2a_principal_status" AS ENUM('active', 'disabled', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."a2a_push_config_status" AS ENUM('pending_verification', 'active', 'disabled', 'deleted');--> statement-breakpoint
CREATE TYPE "public"."a2a_push_delivery_status" AS ENUM('pending', 'delivering', 'delivered', 'retrying', 'failed', 'dead_lettered');--> statement-breakpoint
CREATE TYPE "public"."a2a_rotation_status" AS ENUM('pending', 'activated', 'failed', 'expired', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."a2a_skill_drift_status" AS ENUM('unreviewed', 'approved', 'changed', 'removed');--> statement-breakpoint
CREATE TYPE "public"."a2a_skill_permission" AS ENUM('blocked', 'allow_delegate');--> statement-breakpoint
CREATE TYPE "public"."a2a_skill_risk" AS ENUM('public_read_context', 'private_read_context', 'external_action_possible', 'blocked');--> statement-breakpoint
CREATE TYPE "public"."a2a_task_direction" AS ENUM('inbound', 'outbound');--> statement-breakpoint
CREATE TYPE "public"."a2a_task_event_type" AS ENUM('task_created', 'status_update', 'artifact_update', 'message', 'cancel_requested', 'push_config_changed');--> statement-breakpoint
CREATE TYPE "public"."a2a_task_state" AS ENUM('submitted', 'working', 'completed', 'failed', 'canceled', 'input_required', 'rejected', 'auth_required');--> statement-breakpoint
CREATE TYPE "public"."a2a_trust_status" AS ENUM('unsigned', 'verified', 'verification_failed', 'key_unavailable', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."oauth_client_identity_protocol" AS ENUM('mcp', 'a2a');--> statement-breakpoint
CREATE TYPE "public"."oauth_client_identity_status" AS ENUM('configured', 'registered', 'rejected', 'retired');--> statement-breakpoint
CREATE TABLE "a2a_agent_card_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"connection_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"revision" bigint NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"etag" text,
	"last_modified" text,
	"canonical_card_json" jsonb NOT NULL,
	"canonical_fingerprint" text NOT NULL,
	"identity_fingerprint" text NOT NULL,
	"interface_set_fingerprint" text NOT NULL,
	"selected_interface_fingerprint" text,
	"capability_fingerprint" text NOT NULL,
	"security_fingerprint" text NOT NULL,
	"skill_fingerprints" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"signature_set_fingerprint" text NOT NULL,
	"signature_result" text,
	"verified_signer_kids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"key_source_identity" text,
	"superseded_at" timestamp with time zone,
	"fetch_correlation_id" text,
	"redacted_diagnostics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_agent_connections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid,
	"source" "a2a_connection_source" NOT NULL,
	"catalog_key" text,
	"label" text NOT NULL,
	"card_url" text NOT NULL,
	"card_url_hash" text NOT NULL,
	"card_origin" text NOT NULL,
	"card_path_hash" text NOT NULL,
	"selected_binding" "a2a_binding",
	"selected_interface_url" text,
	"selected_interface_origin" text,
	"selected_interface_path_hash" text,
	"selected_protocol_version" text,
	"selected_tenant" text,
	"auth_type" "a2a_connection_auth_type" DEFAULT 'none' NOT NULL,
	"auth_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"encrypted_credential_envelope" text,
	"credential_kid" text,
	"auth_fingerprint" text NOT NULL,
	"configuration_revision" bigint DEFAULT 1 NOT NULL,
	"card_revision" bigint DEFAULT 1 NOT NULL,
	"auth_revision" bigint DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"status" "a2a_connection_status" DEFAULT 'pending' NOT NULL,
	"public_card_fingerprint" text,
	"extended_card_fingerprint" text,
	"trust_status" "a2a_trust_status" DEFAULT 'unsigned' NOT NULL,
	"signature_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"capability_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"security_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"discovered_at" timestamp with time zone,
	"last_tested_at" timestamp with time zone,
	"last_healthy_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"last_error_at" timestamp with time zone,
	"connected_at" timestamp with time zone,
	"credential_expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_agent_interfaces" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"connection_id" uuid NOT NULL,
	"card_revision" bigint NOT NULL,
	"ordinal" integer NOT NULL,
	"binding" "a2a_binding" NOT NULL,
	"url" text NOT NULL,
	"origin" text NOT NULL,
	"path_hash" text NOT NULL,
	"protocol_version" text NOT NULL,
	"tenant" text,
	"extension_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"interface_fingerprint" text NOT NULL,
	"supported_by_archer" boolean DEFAULT false NOT NULL,
	"selected" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_agent_skills" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"connection_id" uuid NOT NULL,
	"card_revision" bigint NOT NULL,
	"skill_id" text NOT NULL,
	"model_tool_name" text NOT NULL,
	"manifest_json" jsonb NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"examples" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input_modes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"output_modes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"security_requirements" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"extension_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"identity_fingerprint" text NOT NULL,
	"manifest_fingerprint" text NOT NULL,
	"mode_fingerprint" text NOT NULL,
	"security_fingerprint" text NOT NULL,
	"extension_fingerprint" text NOT NULL,
	"aggregate_fingerprint" text NOT NULL,
	"approved_fingerprint" text,
	"approval_revision" bigint,
	"reviewer_user_id" uuid,
	"reviewed_at" timestamp with time zone,
	"permission" "a2a_skill_permission" DEFAULT 'blocked' NOT NULL,
	"risk" "a2a_skill_risk" DEFAULT 'blocked' NOT NULL,
	"allowed_data_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"policy_reason" text,
	"policy_revision" text NOT NULL,
	"drift_status" "a2a_skill_drift_status" DEFAULT 'unreviewed' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_failure_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid NOT NULL,
	"artifact_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"ordinal" bigint NOT NULL,
	"parts_json" jsonb NOT NULL,
	"append" boolean DEFAULT false NOT NULL,
	"last_chunk" boolean DEFAULT false NOT NULL,
	"content_hash" text NOT NULL,
	"byte_count" integer NOT NULL,
	"provenance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_principals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"kind" "a2a_principal_kind" NOT NULL,
	"issuer" text,
	"subject" text NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" uuid,
	"status" "a2a_principal_status" DEFAULT 'active' NOT NULL,
	"scope_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"revision" bigint DEFAULT 1 NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_push_configs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid NOT NULL,
	"principal_id" uuid,
	"tenant_id" text NOT NULL,
	"config_id" text NOT NULL,
	"callback_url" text NOT NULL,
	"callback_url_hash" text NOT NULL,
	"callback_origin_hash" text NOT NULL,
	"status" "a2a_push_config_status" DEFAULT 'pending_verification' NOT NULL,
	"auth_type" text DEFAULT 'none' NOT NULL,
	"encrypted_callback_envelope" text,
	"auth_fingerprint" text,
	"verification_challenge_hash" text,
	"verification_challenge_expires_at" timestamp with time zone,
	"configuration_revision" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verified_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "a2a_push_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"push_config_id" uuid NOT NULL,
	"task_event_sequence" bigint NOT NULL,
	"payload_hash" text NOT NULL,
	"attempt" integer NOT NULL,
	"status" "a2a_push_delivery_status" DEFAULT 'pending' NOT NULL,
	"idempotency_key" text NOT NULL,
	"scheduled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"response_status" integer,
	"response_fingerprint" text,
	"retryable" boolean DEFAULT true NOT NULL,
	"terminal_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_service_tokens" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"public_id" text NOT NULL,
	"principal_id" uuid NOT NULL,
	"token_prefix" text NOT NULL,
	"secret_digest" text NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"description" text NOT NULL,
	"revision" bigint DEFAULT 1 NOT NULL,
	"created_by_user_id" uuid,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_tasks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"direction" "a2a_task_direction" NOT NULL,
	"principal_id" uuid,
	"tenant_id" text NOT NULL,
	"user_id" uuid,
	"connection_id" uuid,
	"local_task_id" text NOT NULL,
	"remote_task_id" text,
	"context_id" text NOT NULL,
	"initial_message_id" text NOT NULL,
	"idempotency_key_hash" text,
	"skill_id" text,
	"state" "a2a_task_state" DEFAULT 'submitted' NOT NULL,
	"state_revision" bigint DEFAULT 1 NOT NULL,
	"event_sequence" bigint DEFAULT 0 NOT NULL,
	"cancel_requested_at" timestamp with time zone,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"conversation_id" uuid,
	"agent_run_id" uuid,
	"accepted_output_modes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"history_length" integer,
	"request_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"delegation_depth" integer DEFAULT 0 NOT NULL,
	"failure_code" text,
	"failure_detail" text,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"interrupted_at" timestamp with time zone,
	"terminal_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retention_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_task_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"event_type" "a2a_task_event_type" NOT NULL,
	"payload" jsonb NOT NULL,
	"state_after" "a2a_task_state",
	"payload_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "a2a_task_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	"context_id" text NOT NULL,
	"role" text NOT NULL,
	"direction" "a2a_task_direction" NOT NULL,
	"ordinal" bigint NOT NULL,
	"parts_json" jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"canonical_hash" text NOT NULL,
	"byte_count" integer NOT NULL,
	"provenance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_run_a2a_connections" (
	"run_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"source" text NOT NULL,
	"catalog_identity" text,
	"configuration_revision_snapshot" bigint NOT NULL,
	"card_revision_snapshot" bigint NOT NULL,
	"auth_revision_snapshot" bigint NOT NULL,
	"card_fingerprint_snapshot" text NOT NULL,
	"interface_fingerprint_snapshot" text NOT NULL,
	"selected_binding_snapshot" text NOT NULL,
	"selected_protocol_version_snapshot" text NOT NULL,
	"approved_skill_ids_snapshot" jsonb NOT NULL,
	"approved_skill_fingerprints_snapshot" jsonb NOT NULL,
	"allowed_data_scope_policy_snapshot" jsonb NOT NULL,
	"delegation_depth_budget_snapshot" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_a2a_connections_run_id_connection_id_pk" PRIMARY KEY("run_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE "oauth_client_identities" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"protocol" "oauth_client_identity_protocol" NOT NULL,
	"issuer" text NOT NULL,
	"resource" text NOT NULL,
	"archer_origin" text NOT NULL,
	"token_endpoint_auth_method" text NOT NULL,
	"status" "oauth_client_identity_status" DEFAULT 'configured' NOT NULL,
	"client_id" text NOT NULL,
	"encrypted_client_secret" text,
	"encrypted_registration_access_token" text,
	"registration_endpoint" text,
	"registration_identity_revision" bigint DEFAULT 1 NOT NULL,
	"metadata_document_url" text,
	"source" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remote_credential_rotations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"protocol" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"user_id" uuid,
	"expected_configuration_revision" bigint NOT NULL,
	"expected_auth_revision" bigint,
	"issuer" text,
	"resource" text,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"client_identity" text,
	"state_hash" text,
	"encrypted_temporary_state" text,
	"status" "a2a_rotation_status" DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"activated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"failure_code" text,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD COLUMN "credential_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD COLUMN "credential_last_rotated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD COLUMN "credential_rotation_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD COLUMN "credential_source" text;--> statement-breakpoint
ALTER TABLE "mcp_connection_tools" ADD COLUMN "manifest_json" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_connection_tools" ADD COLUMN "manifest_fingerprint" text NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_connection_tools" ADD COLUMN "input_schema_fingerprint" text NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_connection_tools" ADD COLUMN "output_schema_fingerprint" text;--> statement-breakpoint
ALTER TABLE "mcp_connection_tools" ADD COLUMN "annotation_fingerprint" text;--> statement-breakpoint
ALTER TABLE "mcp_connection_tools" ADD COLUMN "extension_fingerprint" text;--> statement-breakpoint
ALTER TABLE "a2a_agent_card_versions" ADD CONSTRAINT "a2a_agent_card_versions_connection_id_a2a_agent_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."a2a_agent_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_agent_connections" ADD CONSTRAINT "a2a_agent_connections_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_agent_interfaces" ADD CONSTRAINT "a2a_agent_interfaces_connection_id_a2a_agent_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."a2a_agent_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_agent_skills" ADD CONSTRAINT "a2a_agent_skills_connection_id_a2a_agent_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."a2a_agent_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_agent_skills" ADD CONSTRAINT "a2a_agent_skills_reviewer_user_id_user_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_artifacts" ADD CONSTRAINT "a2a_artifacts_task_id_a2a_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."a2a_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_principals" ADD CONSTRAINT "a2a_principals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_push_configs" ADD CONSTRAINT "a2a_push_configs_task_id_a2a_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."a2a_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_push_configs" ADD CONSTRAINT "a2a_push_configs_principal_id_a2a_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."a2a_principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_push_deliveries" ADD CONSTRAINT "a2a_push_deliveries_push_config_id_a2a_push_configs_id_fk" FOREIGN KEY ("push_config_id") REFERENCES "public"."a2a_push_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_service_tokens" ADD CONSTRAINT "a2a_service_tokens_principal_id_a2a_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."a2a_principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_service_tokens" ADD CONSTRAINT "a2a_service_tokens_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_tasks" ADD CONSTRAINT "a2a_tasks_principal_id_a2a_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."a2a_principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_tasks" ADD CONSTRAINT "a2a_tasks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_tasks" ADD CONSTRAINT "a2a_tasks_connection_id_a2a_agent_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."a2a_agent_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_task_events" ADD CONSTRAINT "a2a_task_events_task_id_a2a_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."a2a_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_task_messages" ADD CONSTRAINT "a2a_task_messages_task_id_a2a_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."a2a_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_a2a_connections" ADD CONSTRAINT "agent_run_a2a_connections_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_credential_rotations" ADD CONSTRAINT "remote_credential_rotations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_credential_rotations" ADD CONSTRAINT "remote_credential_rotations_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_agent_card_revision_unique" ON "a2a_agent_card_versions" USING btree ("connection_id","kind","revision");--> statement-breakpoint
CREATE INDEX "a2a_agent_card_connection_idx" ON "a2a_agent_card_versions" USING btree ("connection_id","superseded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_connection_user_catalog_unique" ON "a2a_agent_connections" USING btree ("user_id","catalog_key");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_connection_user_card_unique" ON "a2a_agent_connections" USING btree ("user_id","card_url_hash") WHERE "a2a_agent_connections"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "a2a_connection_status_idx" ON "a2a_agent_connections" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_agent_interface_ordinal_unique" ON "a2a_agent_interfaces" USING btree ("connection_id","card_revision","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_agent_interface_fingerprint_unique" ON "a2a_agent_interfaces" USING btree ("connection_id","card_revision","interface_fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_agent_skill_id_unique" ON "a2a_agent_skills" USING btree ("connection_id","skill_id");--> statement-breakpoint
CREATE INDEX "a2a_agent_skill_runtime_idx" ON "a2a_agent_skills" USING btree ("connection_id","permission","drift_status","enabled");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_artifact_id_unique" ON "a2a_artifacts" USING btree ("task_id","artifact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_principal_identity_unique" ON "a2a_principals" USING btree ("kind","issuer","subject","tenant_id");--> statement-breakpoint
CREATE INDEX "a2a_principal_tenant_status_idx" ON "a2a_principals" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_push_config_id_unique" ON "a2a_push_configs" USING btree ("task_id","config_id");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_push_config_active_callback_unique" ON "a2a_push_configs" USING btree ("task_id","callback_url_hash") WHERE "a2a_push_configs"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "a2a_push_config_status_idx" ON "a2a_push_configs" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_push_delivery_logical_unique" ON "a2a_push_deliveries" USING btree ("push_config_id","task_event_sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_push_delivery_attempt_unique" ON "a2a_push_deliveries" USING btree ("push_config_id","task_event_sequence","attempt");--> statement-breakpoint
CREATE INDEX "a2a_push_delivery_due_idx" ON "a2a_push_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_service_token_public_id_unique" ON "a2a_service_tokens" USING btree ("public_id");--> statement-breakpoint
CREATE INDEX "a2a_service_token_principal_idx" ON "a2a_service_tokens" USING btree ("principal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_task_inbound_message_unique" ON "a2a_tasks" USING btree ("principal_id","tenant_id","initial_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_task_idempotency_unique" ON "a2a_tasks" USING btree ("principal_id","tenant_id","idempotency_key_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_task_outbound_remote_unique" ON "a2a_tasks" USING btree ("connection_id","remote_task_id");--> statement-breakpoint
CREATE INDEX "a2a_task_principal_updated_idx" ON "a2a_tasks" USING btree ("principal_id","tenant_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "a2a_task_connection_state_idx" ON "a2a_tasks" USING btree ("connection_id","state","updated_at");--> statement-breakpoint
CREATE INDEX "a2a_task_lease_idx" ON "a2a_tasks" USING btree ("state","lease_expires_at");--> statement-breakpoint
CREATE INDEX "a2a_task_retention_idx" ON "a2a_tasks" USING btree ("retention_expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_task_event_sequence_unique" ON "a2a_task_events" USING btree ("task_id","sequence");--> statement-breakpoint
CREATE INDEX "a2a_task_event_created_idx" ON "a2a_task_events" USING btree ("task_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_task_message_id_unique" ON "a2a_task_messages" USING btree ("task_id","message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "a2a_task_message_ordinal_unique" ON "a2a_task_messages" USING btree ("task_id","ordinal");--> statement-breakpoint
CREATE INDEX "agent_run_a2a_connection_source_idx" ON "agent_run_a2a_connections" USING btree ("connection_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_client_identity_unique" ON "oauth_client_identities" USING btree ("protocol","issuer","resource","archer_origin","token_endpoint_auth_method");--> statement-breakpoint
CREATE INDEX "oauth_client_identity_issuer_idx" ON "oauth_client_identities" USING btree ("protocol","issuer");--> statement-breakpoint
CREATE INDEX "a2a_rotation_connection_idx" ON "remote_credential_rotations" USING btree ("connection_id","status","expires_at");