/**
 * Typed domain error hierarchy (§19.4). Each error maps to a stable public
 * code and a safe message; full stack traces stay in journald only.
 */
export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus: number = 500,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class Forbidden extends DomainError {
  constructor(message = "You do not have permission to perform this action") {
    super("forbidden", message, 403);
  }
}

export class ValidationFailed extends DomainError {
  constructor(message = "Request validation failed", details?: Record<string, unknown>) {
    super("validation_failed", message, 400, details);
  }
}

export class RateLimited extends DomainError {
  constructor(
    readonly retryAfterSeconds: number,
    message = "Too many requests; please try again later",
  ) {
    super("rate_limited", message, 429, { retryAfterSeconds });
  }
}

export class PolicyDenied extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("policy_denied", message, 409, details);
  }
}

export class ApprovalRequired extends DomainError {
  constructor(message = "Approval is required before this action") {
    super("approval_required", message, 409);
  }
}

export class ApprovalExpired extends DomainError {
  constructor(message = "The approval preview has expired; create a new preview") {
    super("approval_expired", message, 409);
  }
}

/**
 * §25: the symbol resolved against the canonical registry but no RHJ snapshot
 * has ever been collected (sampler disabled, still initializing, or every
 * upstream attempt has failed). A distinct code keeps this separate from the
 * Blockscout/oracle health model — RHJ quotes never inherit `sequencer_down`,
 * `feed_missing`, or other onchain statuses (§26).
 */
export class RhjPriceInitializing extends DomainError {
  constructor(message = "Robinhood RHJ price data is not currently available") {
    super("rhj_price_initializing", message, 503);
  }
}

export class Conflict extends DomainError {
  constructor(message = "The request conflicts with the current state") {
    super("conflict", message, 409);
  }
}

export class NotFound extends DomainError {
  constructor(message = "The requested resource was not found") {
    super("not_found", message, 404);
  }
}

export function isDomainError(value: unknown): value is DomainError {
  return value instanceof DomainError;
}
