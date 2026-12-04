"use client";

import {
  CandlestickSeries,
  ColorType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef } from "react";
import { formatTime } from "@/lib/datetime";
import type { StockTokenDexCandle } from "@/lib/stocks";

/**
 * Local sampled DEX candle fallback (§30). Rendered only when the DEX
 * Screener iframe cannot load. The bars are Archer's sampled observations of
 * the selected pair's execution price (`sampled_dexscreener_execution_price`)
 * — explicitly NOT exact trade OHLC, and never the RHJ reference series.
 */
export function StockTokenDexLocalChart({
  symbol,
  candles,
  observedAt,
}: {
  symbol: string;
  candles: StockTokenDexCandle[];
  observedAt: string | null;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;
    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#9aa9a2",
        fontFamily: "var(--font-sans), sans-serif",
      },
      grid: { vertLines: { color: "rgba(255,255,255,0.032)" }, horzLines: { color: "rgba(255,255,255,0.032)" } },
      timeScale: { borderColor: "rgba(255,255,255,0.075)" },
      rightPriceScale: { borderColor: "rgba(255,255,255,0.075)" },
      crosshair: { mode: 0 },
      autoSize: false,
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#45e884",
      downColor: "#f36c78",
      borderVisible: false,
      wickUpColor: "#45e884",
      wickDownColor: "#f36c78",
    });
    chartRef.current = chart;
    seriesRef.current = series;

    const resizeObserver = new ResizeObserver(() => {
      if (chartRef.current && container.clientWidth > 0) {
        chartRef.current.applyOptions({
          width: container.clientWidth,
          height: Math.max(300, container.clientHeight || 340),
        });
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!seriesRef.current || !chartRef.current) return;
    const visibleRange = chartRef.current.timeScale().getVisibleLogicalRange();
    const data = candles.map((candle) => ({
      time: candle.time as UTCTimestamp,
      open: Number.parseFloat(candle.open),
      high: Number.parseFloat(candle.high),
      low: Number.parseFloat(candle.low),
      close: Number.parseFloat(candle.close),
    }));
    seriesRef.current.setData(data);
    if (data.length > 0) {
      chartRef.current.timeScale().fitContent();
      if (visibleRange) chartRef.current.timeScale().setVisibleLogicalRange(visibleRange);
    }
  }, [candles]);

  if (candles.length === 0) {
    return (
      <div className="text-muted-foreground flex h-[220px] items-center justify-center text-sm">
        Historical DEX data is still accumulating.
      </div>
    );
  }

  return (
    <div className="chart-frame">
      <div className="panel-heading">
        <span>{symbol} · sampled DEX execution price</span>
        {observedAt ? <span className="chart-legend">as of {formatTime(observedAt)}</span> : null}
      </div>
      <div
        ref={containerRef}
        className="market-chart-canvas"
        role="img"
        aria-label={`${symbol} sampled DEX execution-price chart (fallback)`}
      />
      <div className="chart-attribution">
        Charts by TradingView{" "}
        <a href="https://www.tradingview.com" target="_blank" rel="noopener noreferrer">
          TradingView Lightweight Charts
        </a>{" "}
        · Archer-sampled DEX Screener pair prices (not exact trade OHLC)
      </div>
    </div>
  );
}
