import type { EquityScreen, EquityUniversePage } from "@robinhood-agent/shared";
import type { EquityResearchReadRepository } from "../ports/repositories.js";

export class EquityScreeningService {
  constructor(private readonly repository: EquityResearchReadRepository) {}

  screen(input: EquityScreen): Promise<EquityUniversePage> {
    return this.repository.screen(input);
  }
}
