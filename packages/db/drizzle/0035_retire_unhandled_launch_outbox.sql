-- Launch confirmation is retained in the launch state and audit log. This
-- duplicate outbox topic has no dispatcher and cannot be delivered.
DELETE FROM "outbox_events" WHERE "topic" = 'token_launch.confirmed';
