import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const uuidv7 = (name: string) => uuid(name).default(sql`uuidv7()`);
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const user = pgTable(
  "user",
  {
    id: uuidv7("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
    ...timestamps,
  },
  (table) => [uniqueIndex("user_email_unique").on(table.email)],
);

export const session = pgTable(
  "session",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    stepUpVerifiedAt: timestamp("step_up_verified_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("session_token_unique").on(table.token),
    index("session_user_idx").on(table.userId),
    index("session_expiry_idx").on(table.expiresAt),
  ],
);

export const account = pgTable(
  "account",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("account_provider_account_unique").on(table.providerId, table.accountId),
    index("account_user_idx").on(table.userId),
  ],
);

/** Better Auth SIWE wallet association. One address may have one row per chain. */
export const walletAddress = pgTable(
  "wallet_address",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    address: text("address").notNull(),
    chainId: integer("chain_id").notNull(),
    isPrimary: boolean("is_primary").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("wallet_address_chain_unique").on(sql`lower(${table.address})`, table.chainId),
    uniqueIndex("wallet_address_one_primary_per_user")
      .on(table.userId)
      .where(sql`${table.isPrimary} = true`),
    index("wallet_address_user_idx").on(table.userId),
    index("wallet_address_address_idx").on(sql`lower(${table.address})`),
    check("wallet_address_format_check", sql`${table.address} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("wallet_address_chain_check", sql`${table.chainId} > 0`),
  ],
);

/**
 * One-time server-issued SIWE challenges for linking another wallet to an
 * already authenticated account. Sign-in nonces remain owned by Better Auth.
 */
export const walletLinkChallenge = pgTable(
  "wallet_link_challenges",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    nonce: text("nonce").notNull(),
    address: text("address").notNull(),
    chainId: integer("chain_id").notNull(),
    message: text("message").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("wallet_link_challenge_nonce_unique").on(table.nonce),
    index("wallet_link_challenge_user_idx").on(table.userId, table.createdAt),
    index("wallet_link_challenge_expiry_idx").on(table.expiresAt),
    check("wallet_link_challenge_address_check", sql`${table.address} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("wallet_link_challenge_chain_check", sql`${table.chainId} > 0`),
  ],
);

export const verification = pgTable(
  "verification",
  {
    id: uuidv7("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (table) => [
    index("verification_identifier_idx").on(table.identifier),
    index("verification_expiry_idx").on(table.expiresAt),
  ],
);

export const passkey = pgTable(
  "passkey",
  {
    id: uuidv7("id").primaryKey(),
    name: text("name"),
    publicKey: text("public_key").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    credentialID: text("credential_id").notNull(),
    counter: integer("counter").notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: boolean("backed_up").notNull(),
    transports: text("transports"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    aaguid: text("aaguid"),
  },
  (table) => [
    uniqueIndex("passkey_credential_unique").on(table.credentialID),
    index("passkey_user_idx").on(table.userId),
  ],
);

export const twoFactor = pgTable(
  "two_factor",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    verified: boolean("verified").notNull().default(false),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (table) => [uniqueIndex("two_factor_user_unique").on(table.userId)],
);

export const authSchema = {
  user,
  session,
  account,
  walletAddress,
  verification,
  passkey,
  twoFactor,
};
