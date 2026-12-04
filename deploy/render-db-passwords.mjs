#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseEnv } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const inputs = [
  ["deploy/app.env", "robinhood_agent_web"],
  ["deploy/worker.env", "robinhood_agent_worker"],
  ["deploy/migrate.env", "robinhood_agent_maint"],
];

const passwords = new Map();
for (const [relativeFile, expectedUser] of inputs) {
  const env = parseEnv(await readFile(path.join(root, relativeFile), "utf8"));
  const raw = env.DATABASE_URL;
  if (!raw) throw new Error(`${relativeFile} must define DATABASE_URL`);
  const url = new URL(raw);
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new Error(`${relativeFile} DATABASE_URL must use postgresql://`);
  }
  if (url.username !== expectedUser) {
    throw new Error(`${relativeFile} DATABASE_URL must use PostgreSQL role ${expectedUser}`);
  }
  if (!isLoopback(url.hostname) || (url.port && url.port !== "5432") || url.pathname !== "/robinhood_agent") {
    throw new Error(`${relativeFile} DATABASE_URL must target robinhood_agent on local PostgreSQL port 5432`);
  }
  const password = decodeURIComponent(url.password);
  if (password.length < 16 || /[\u0000-\u001f\u007f]/u.test(password) || isPlaceholder(password)) {
    throw new Error(`${relativeFile} DATABASE_URL must contain a real password of at least 16 characters`);
  }
  passwords.set(expectedUser, password);
}

process.stdout.write("\\set ON_ERROR_STOP on\nSET standard_conforming_strings = on;\nSET password_encryption = 'scram-sha-256';\n");
for (const [role, password] of passwords) {
  process.stdout.write(`ALTER ROLE ${role} PASSWORD ${sqlLiteral(password)};\n`);
}

function isPlaceholder(value) {
  const normalized = value.toLowerCase();
  return normalized.includes("change-me") || normalized.includes("replace-with") || normalized === "replace-me";
}

function isLoopback(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}

function sqlLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`;
}
