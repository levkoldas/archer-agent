/**
 * Chain-layer domain errors (§45.6). Messages never include secrets or raw
 * private keys; calldata blobs are intentionally excluded from error text.
 */
export class ChainError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ChainError";
  }
}

export class ChainReadError extends ChainError {
  constructor(
    message: string,
    readonly target?: string,
    readonly fn?: string,
    details?: Record<string, unknown>,
  ) {
    super(message, "chain_read_failed", details);
    this.name = "ChainReadError";
  }

  static from(error: unknown, target: string, fn: string): ChainReadError {
    const message = error instanceof Error ? error.message : String(error);
    return new ChainReadError(message.slice(0, 500), target, fn, {
      target,
      function: fn,
    });
  }
}

export class ChainSimulationError extends ChainError {
  constructor(
    message: string,
    readonly revertData?: string,
    details?: Record<string, unknown>,
  ) {
    super(message, "chain_simulation_failed", details);
    this.name = "ChainSimulationError";
  }
}

export class ChainGasEstimationError extends ChainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, "chain_gas_estimation_failed", details);
    this.name = "ChainGasEstimationError";
  }
}

export class ChainSubmissionError extends ChainError {
  constructor(
    message: string,
    readonly ambiguous: boolean,
    details?: Record<string, unknown>,
  ) {
    super(message, "chain_submission_failed", details);
    this.name = "ChainSubmissionError";
  }
}

export class ChainPolicyError extends ChainError {
  constructor(
    message: string,
    readonly reason: string,
    details?: Record<string, unknown>,
  ) {
    super(message, "chain_policy_denied", details);
    this.name = "ChainPolicyError";
  }
}

export class ChainEligibilityError extends ChainError {
  constructor(
    message: string,
    readonly capability: string,
    details?: Record<string, unknown>,
  ) {
    super(message, "chain_eligibility_required", details);
    this.name = "ChainEligibilityError";
  }
}

export class ChainApprovalExpiredError extends ChainError {
  constructor(message = "The chain action approval has expired; regenerate and re-approve.") {
    super(message, "chain_approval_expired");
    this.name = "ChainApprovalExpiredError";
  }
}

export class ChainApprovalMismatchError extends ChainError {
  constructor(message = "The chain action changed after approval; a new approval is required.") {
    super(message, "chain_approval_mismatch");
    this.name = "ChainApprovalMismatchError";
  }
}

export class ChainQuarantineError extends ChainError {
  constructor(
    message: string,
    readonly protocol: string,
    details?: Record<string, unknown>,
  ) {
    super(message, "chain_protocol_quarantined", details);
    this.name = "ChainQuarantineError";
  }
}

export class ChainProposalNotFoundError extends ChainError {
  constructor(message = "The proposal was not found or no longer exists.") {
    super(message, "chain_proposal_not_found");
    this.name = "ChainProposalNotFoundError";
  }
}

export class ChainProposalExpiredError extends ChainError {
  constructor(message = "The proposal has expired; request a fresh quote.") {
    super(message, "chain_proposal_expired");
    this.name = "ChainProposalExpiredError";
  }
}

export class ChainProposalWalletMismatchError extends ChainError {
  constructor(message = "The proposal was built for a different execution wallet; create a fresh proposal.") {
    super(message, "chain_proposal_wallet_mismatch");
    this.name = "ChainProposalWalletMismatchError";
  }
}
