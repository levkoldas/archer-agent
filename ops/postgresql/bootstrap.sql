\set ON_ERROR_STOP on

-- Idempotent PostgreSQL 18/19 bootstrap for a dedicated cluster.
-- Run as the postgres superuser. Set the login role passwords separately
-- for local use; the deploy script manages production passwords.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'robinhood_agent_owner') THEN
    CREATE ROLE robinhood_agent_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'robinhood_agent_web') THEN
    CREATE ROLE robinhood_agent_web LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'robinhood_agent_worker') THEN
    CREATE ROLE robinhood_agent_worker LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'robinhood_agent_maint') THEN
    CREATE ROLE robinhood_agent_maint LOGIN;
  END IF;
END
$$;

ALTER ROLE robinhood_agent_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
ALTER ROLE robinhood_agent_web LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
ALTER ROLE robinhood_agent_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
ALTER ROLE robinhood_agent_maint LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;

-- Reassert the per-membership options as well as the role-level INHERIT attribute.
GRANT robinhood_agent_owner TO robinhood_agent_maint
  WITH ADMIN FALSE, INHERIT TRUE, SET TRUE;

COMMIT;

-- CREATE DATABASE cannot run in a transaction/DO block. \gexec executes the
-- generated statement only when the database is absent.
SELECT format('CREATE DATABASE %I OWNER %I', 'robinhood_agent', 'robinhood_agent_owner')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'robinhood_agent')
\gexec

\connect robinhood_agent

-- Bootstrap also runs while the current services are online. Never expose
-- transient permission revocations to their connections.
BEGIN;

ALTER DATABASE robinhood_agent OWNER TO robinhood_agent_owner;

REVOKE ALL ON DATABASE robinhood_agent FROM PUBLIC;
REVOKE ALL ON DATABASE robinhood_agent FROM robinhood_agent_web, robinhood_agent_worker;
GRANT CONNECT ON DATABASE robinhood_agent TO robinhood_agent_web, robinhood_agent_worker, robinhood_agent_maint;
-- Drizzle owns its migration objects as robinhood_agent_maint and may need to
-- create its bookkeeping schema. Runtime roles do not receive CREATE/TEMP.
GRANT CREATE ON DATABASE robinhood_agent TO robinhood_agent_maint;

-- pg_trgm supplies the operators used by migration 0000; install both
-- extensions as postgres before running Drizzle as the maintenance role.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM robinhood_agent_web, robinhood_agent_worker;
GRANT USAGE ON SCHEMA public TO robinhood_agent_web, robinhood_agent_worker, robinhood_agent_maint;
GRANT CREATE ON SCHEMA public TO robinhood_agent_maint;

-- Migrations run as robinhood_agent_maint, so defaults must be attached to the
-- maintenance role (not the no-login database owner role).
ALTER DEFAULT PRIVILEGES FOR ROLE robinhood_agent_maint IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO robinhood_agent_web, robinhood_agent_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE robinhood_agent_maint IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO robinhood_agent_web, robinhood_agent_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE robinhood_agent_maint IN SCHEMA public
  GRANT USAGE ON TYPES TO robinhood_agent_web, robinhood_agent_worker;

COMMIT;
