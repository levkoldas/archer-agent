"use client";
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";
import type { AnalysisSeries } from "@robinhood-agent/shared";
export function AnalysisChart({ series }: { series: AnalysisSeries }) {
  const candles = [...series.candles].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const points = candles.flatMap((c, index) => {
    const previous = candles[index - 1],
      time = Date.parse(c.timestamp);
    const point = { time, close: Number.isFinite(Number(c.close)) ? Number(c.close) : null, exact: c.close };
    return previous && time - Date.parse(previous.timestamp) > series.intervalSeconds * 1500
      ? [{ time: Date.parse(previous.timestamp) + series.intervalSeconds * 1000, close: null, exact: "gap" }, point]
      : [point];
  });
  return (
    <div
      role="img"
      aria-label={`${series.provider} closing prices in ${series.currency}; exact values available below`}
    >
      <ResponsiveContainer width="100%" height={280}>
        <LineChart data={points}>
          <CartesianGrid stroke="currentColor" opacity={0.1} />
          <XAxis
            dataKey="time"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={(value: number) => new Date(value).toLocaleDateString()}
            minTickGap={40}
          />
          <YAxis width={70} domain={["auto", "auto"]} />
          <Tooltip labelFormatter={(value) => new Date(Number(value)).toISOString()} />
          <Line type="linear" dataKey="close" dot={false} stroke="var(--color-primary)" connectNulls={false} />
        </LineChart>
      </ResponsiveContainer>
      <details>
        <summary className="cursor-pointer text-xs">Exact values</summary>
        <table className="w-full text-left text-xs">
          <thead>
            <tr>
              <th>Date</th>
              <th>Close ({series.currency})</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.time}>
                <td>{new Date(p.time).toISOString()}</td>
                <td>{p.exact}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
