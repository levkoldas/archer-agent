import { tool, type Tool } from "ai";
import { z } from "zod";
import type { RobinhoodDataAvailability } from "./context.js";

const messageByStatus: Record<RobinhoodDataAvailability, string> = {
  available: "Authenticated Robinhood brokerage data is available for this request.",
  temporarily_unavailable:
    "Robinhood brokerage is connected, but authenticated brokerage data is temporarily unavailable for this request.",
  not_connected:
    "Robinhood brokerage is not connected. Brokerless market data may still be available through the Robinhood Chain and Stock Token tools.",
};

type BrokerageConnectionStatus = {
  status: RobinhoodDataAvailability;
  message: string;
};

const statusInput = z.strictObject({});

/** Shared by new and resumed chat runs. This status covers only the authenticated brokerage plane. */
export function brokerageConnectionStatusTool(
  availability: RobinhoodDataAvailability,
): Tool<z.infer<typeof statusInput>, BrokerageConnectionStatus> {
  return tool({
    description:
      "Return whether authenticated Robinhood brokerage data is available, temporarily_unavailable, or not_connected. Use this before making current-state brokerage claims about accounts, positions, tradability, orders, or brokerage quotes. Robinhood Chain and Stock Token market data use independent tools.",
    inputSchema: statusInput,
    execute: () => Promise.resolve({ status: availability, message: messageByStatus[availability] }),
  });
}
