"use client";

import { useId } from "react";

interface SparklinePoint {
  time: number;
  priceUsd: string;
}

/**
 * Tiny SVG sparkline for table rows (§19). A small SVG path is substantially
 * cheaper than instantiating Lightweight Charts for every row — only the
 * selected Stock Token mounts a full chart.
 */
export function StockTokenSparkline({
  points,
  width = 72,
  height = 24,
  className,
}: {
  points: SparklinePoint[];
  width?: number;
  height?: number;
  className?: string;
}) {
  const gradientId = useId();

  if (points.length < 2) {
    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="No sparkline data"
        className={className}
      >
        <line
          x1={2}
          y1={height / 2}
          x2={width - 2}
          y2={height / 2}
          stroke="currentColor"
          strokeOpacity={0.18}
          strokeWidth={1.5}
          strokeDasharray="3 3"
        />
      </svg>
    );
  }

  const values = points.map((point) => Number.parseFloat(point.priceUsd));
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) {
    min -= 0.0001 * Math.abs(min || 1);
    max += 0.0001 * Math.abs(max || 1);
  }
  const range = max - min;
  const pad = 2;
  const stepX = (width - pad * 2) / (points.length - 1);
  const stepY = (value: number) => pad + ((max - value) / range) * (height - pad * 2);

  const path = points
    .map((point, index) => {
      const x = pad + index * stepX;
      const y = stepY(Number.parseFloat(point.priceUsd));
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");

  const first = values[0]!;
  const last = values[values.length - 1]!;
  const rising = last >= first;
  const stroke = rising ? "#45e884" : "#f36c78";
  const areaPath = `${path} L${(pad + (points.length - 1) * stepX).toFixed(2)},${height - pad} L${pad},${height - pad} Z`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`${rising ? "Upward" : "Downward"} sparkline`}
      className={className}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity={0.28} />
          <stop offset="100%" stopColor={stroke} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradientId})`} stroke="none" />
      <path d={path} fill="none" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
