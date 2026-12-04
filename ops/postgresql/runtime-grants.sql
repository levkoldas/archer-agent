\set ON_ERROR_STOP on
\connect robinhood_agent

-- Re-apply runtime grants after every migration so newly-created objects are
-- immediately usable by the least-privilege service roles.
BEGIN;

REVOKE ALL ON DATABASE robinhood_agent FROM PUBLIC;
REVOKE ALL ON DATABASE robinhood_agent FROM robinhood_agent_web, robinhood_agent_worker;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM robinhood_agent_web, robinhood_agent_worker;

-- Reset object privileges before granting the intended runtime surface. This
-- also repairs a host that previously granted broader privileges manually.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM robinhood_agent_web, robinhood_agent_worker;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM robinhood_agent_web, robinhood_agent_worker;
GRANT CONNECT ON DATABASE robinhood_agent TO robinhood_agent_web, robinhood_agent_worker;
GRANT USAGE ON SCHEMA public TO robinhood_agent_web, robinhood_agent_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO robinhood_agent_web, robinhood_agent_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO robinhood_agent_web, robinhood_agent_worker;

-- PostgreSQL has no `ALL TYPES IN SCHEMA` GRANT/REVOKE syntax. Execute the
-- revoke and grant for each independent type. Array and multirange types
-- inherit privileges from their element/range type and reject ACL changes.
SELECT
  format('REVOKE ALL PRIVILEGES ON TYPE %I.%I FROM robinhood_agent_web, robinhood_agent_worker', n.nspname, t.typname),
  format('GRANT USAGE ON TYPE %I.%I TO robinhood_agent_web, robinhood_agent_worker', n.nspname, t.typname)
FROM pg_catalog.pg_type AS t
JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace
LEFT JOIN pg_catalog.pg_class AS c ON c.oid = t.typrelid
WHERE n.nspname = 'public'
  AND t.typisdefined
  AND t.typtype <> 'p'
  AND t.typtype <> 'm'
  AND NOT (
    t.typelem <> 0
    AND t.typsubscript = 'pg_catalog.array_subscript_handler'::regproc
  )
  AND (t.typrelid = 0 OR c.relkind = 'c')
ORDER BY t.typname
\gexec

-- Audit rows are append-only for application processes. The maintenance role
-- remains able to administer the table during reviewed migrations/retention.
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_events FROM robinhood_agent_web, robinhood_agent_worker;
GRANT SELECT, INSERT ON TABLE public.audit_events TO robinhood_agent_web, robinhood_agent_worker;

COMMIT;
