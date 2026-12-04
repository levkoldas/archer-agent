CREATE INDEX "equity_filing_content_state_idx" ON "equity_filings" ("content_state");
CREATE INDEX "equity_filing_document_extraction_status_idx" ON "equity_filing_documents" ("filing_id", "extraction_status");
CREATE INDEX "chain_token_registry_status_idx" ON "chain_token_registry" ("chain_id", "source_type", "asset_status");
