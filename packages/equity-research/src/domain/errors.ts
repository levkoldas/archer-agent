import { DomainError } from "@robinhood-agent/shared";

type EquityResearchErrorCode =
  | "security_not_found"
  | "identity_unresolved"
  | "invalid_citation"
  | "invalid_note"
  | "coverage_unsupported"
  | "data_not_ingested"
  | "document_processing"
  | "document_too_large"
  | "metric_unavailable"
  | "stale_source"
  | "rate_limited"
  | "provider_unavailable"
  | "provider_response_invalid"
  | "provider_policy_blocked";

const STATUS: Readonly<Record<EquityResearchErrorCode, number>> = {
  security_not_found: 404,
  identity_unresolved: 409,
  invalid_citation: 422,
  invalid_note: 422,
  coverage_unsupported: 422,
  data_not_ingested: 404,
  document_processing: 202,
  document_too_large: 413,
  metric_unavailable: 422,
  stale_source: 409,
  rate_limited: 429,
  provider_unavailable: 503,
  provider_response_invalid: 502,
  provider_policy_blocked: 503,
};

export class EquityResearchError extends DomainError {
  constructor(code: EquityResearchErrorCode, message: string, details?: Record<string, unknown>) {
    super(code, message, STATUS[code], details);
  }
}
