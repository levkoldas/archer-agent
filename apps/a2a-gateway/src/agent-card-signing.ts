export function activeAgentCardSigningKids(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((kid) => kid.trim())
    .filter(Boolean);
}

export function agentCardSigningKeyEnvironmentName(kid: string): string {
  return `A2A_AGENT_CARD_SIGNING_KEY_${kid.replaceAll("-", "_")}`;
}

export function agentCardSigningKeyMaterial(kid: string): string | undefined {
  return process.env[agentCardSigningKeyEnvironmentName(kid)];
}
