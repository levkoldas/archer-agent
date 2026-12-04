"use client";

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { EquityFinancialObservation } from "@robinhood-agent/shared";
import { formatResearchValue } from "@/lib/equity-research-format";

const metricColors: Record<string, string> = {
  revenue: "#45e884",
  operating_income: "#f0c96a",
  net_income: "#64b5f6",
  free_cash_flow: "#ce93d8",
  eps_diluted: "#ff8a80",
};

export function ResearchTrendChart({ observations }: { observations: EquityFinancialObservation[] }) {
  const keys = ["revenue", "operating_income", "net_income", "free_cash_flow", "eps_diluted"];
  const periods = [...new Set(observations.map((item) => item.periodEnd))].sort();
  const data = periods.map((periodEnd) => ({
    periodEnd,
    ...Object.fromEntries(
      keys.map((key) => {
        const observation = observations.find((item) => item.periodEnd === periodEnd && item.metricKey === key);
        return [key, observation ? Number(observation.value) : null];
      }),
    ),
  }));
  const availableKeys = keys.filter((key) => observations.some((item) => item.metricKey === key));
  if (data.length === 0 || availableKeys.length === 0) {
    return (
      <p className="text-muted-foreground py-10 text-center text-sm">No comparable quarterly trend is indexed yet.</p>
    );
  }
  const latest = observations.filter((item) => item.periodEnd === periods.at(-1));
  return (
    <div>
      <div
        className="h-72 w-full"
        role="img"
        aria-label={`Financial trend across ${periods.length} periods for ${availableKeys.join(", ")}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 8, left: 4, bottom: 4 }}>
            <CartesianGrid stroke="rgba(255,255,255,.08)" vertical={false} />
            <XAxis dataKey="periodEnd" tick={{ fill: "#96a09b", fontSize: 11 }} tickLine={false} axisLine={false} />
            <YAxis
              yAxisId="money"
              tick={{ fill: "#96a09b", fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              width={56}
              tickFormatter={(value: number) => formatResearchValue(String(value), { compact: true })}
            />
            {availableKeys.includes("eps_diluted") ? (
              <YAxis
                yAxisId="eps"
                orientation="right"
                tick={{ fill: "#96a09b", fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                width={42}
                tickFormatter={(value: number) => formatResearchValue(String(value))}
              />
            ) : null}
            <Tooltip
              contentStyle={{ background: "#17201d", border: "1px solid #34413c", borderRadius: 10 }}
              formatter={(value) => formatResearchValue(String(value), { compact: true })}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            {availableKeys.map((key) => (
              <Line
                key={key}
                yAxisId={key === "eps_diluted" ? "eps" : "money"}
                dataKey={key}
                name={key.replaceAll("_", " ")}
                stroke={metricColors[key] ?? "#96a09b"}
                strokeWidth={2}
                dot={false}
                connectNulls={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="sr-only">
        Latest period {periods.at(-1)}:{" "}
        {latest.map((item) => `${item.metricKey} ${item.value} ${item.unit}`).join("; ")}.
      </p>
    </div>
  );
}
