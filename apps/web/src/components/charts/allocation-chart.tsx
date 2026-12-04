"use client";

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";

type AllocationSlice = { name: string; value: number; color: string };

/**
 * Allocation donut via Recharts through shadcn-style tokens (§18.2). Values
 * are normalized decimals converted to display coordinates only.
 */
export function AllocationChart({ data, money }: { data: AllocationSlice[]; money: Intl.NumberFormat }) {
  return (
    <div className="allocation-chart" role="img" aria-label="Reported positive balances by asset class">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={data}
            dataKey="value"
            nameKey="name"
            innerRadius="62%"
            outerRadius="88%"
            paddingAngle={2}
            strokeWidth={0}
          >
            {data.map((slice) => (
              <Cell key={slice.name} fill={slice.color} />
            ))}
          </Pie>
          <Tooltip
            contentStyle={{
              background: "var(--color-card)",
              border: "1px solid var(--color-border)",
              borderRadius: 12,
              fontSize: 12,
              boxShadow: "0 14px 36px rgba(0,0,0,0.28)",
            }}
            formatter={(value) => money.format(Number(value))}
          />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}
