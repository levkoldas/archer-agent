-- Retire outbound gRPC without switching credentials to a different interface.
WITH retired AS (
  UPDATE a2a_agent_connections
  SET enabled = false,
      status = CASE WHEN revoked_at IS NULL AND deleted_at IS NULL
                    THEN 'needs_review'::a2a_connection_status ELSE status END,
      selected_binding = NULL,
      selected_interface_url = NULL,
      selected_interface_origin = NULL,
      selected_interface_path_hash = NULL,
      selected_protocol_version = NULL,
      selected_tenant = NULL,
      configuration_revision = configuration_revision + 1,
      updated_at = now()
  WHERE selected_binding = 'grpc'
  RETURNING id
)
UPDATE a2a_agent_skills AS skill
SET permission = 'blocked', enabled = false, approved_fingerprint = NULL,
    approval_revision = NULL, allowed_data_scopes = '[]'::jsonb,
    drift_status = CASE WHEN skill.removed_at IS NULL THEN 'changed'::a2a_skill_drift_status ELSE skill.drift_status END,
    reviewed_at = NULL, reviewer_user_id = NULL, updated_at = now()
FROM retired
WHERE skill.connection_id = retired.id;
--> statement-breakpoint
-- Discovery used to write live child records one revision behind the connection.
UPDATE a2a_agent_interfaces AS iface
SET card_revision = conn.card_revision,
    supported_by_archer = CASE WHEN iface.binding = 'grpc' THEN false ELSE iface.supported_by_archer END,
    selected = CASE WHEN iface.binding = 'grpc' THEN false ELSE iface.selected END
FROM a2a_agent_connections AS conn
WHERE iface.connection_id = conn.id
  AND (iface.card_revision <> conn.card_revision OR iface.binding = 'grpc');
--> statement-breakpoint
UPDATE a2a_agent_skills AS skill
SET card_revision = conn.card_revision
FROM a2a_agent_connections AS conn
WHERE skill.connection_id = conn.id AND skill.removed_at IS NULL AND skill.card_revision <> conn.card_revision;
--> statement-breakpoint
-- The former Alchemy integration did not attest grants or confirm revocation.
UPDATE chain_sessions
SET status = 'revocation_failed', revoked_at = NULL
WHERE status IN ('active', 'revocation_pending')
   OR (status = 'revoked' AND provider_session_id IS NOT NULL);