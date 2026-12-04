"use client";

import type { OhlcvPoint } from "@robinhood-agent/robinhood";
import {
  createChart,
  ColorType,
  CandlestickSeries,
  HistogramSeries,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
  type CandlestickData,
  type HistogramData,
} from "lightweight-charts";
import { useEffect, useRef } from "react";
import { formatDateTime } from "@/lib/datetime";

/**
 * Market chart (§18.1). Client-only component loaded through a dynamic import
 * at the call site (keeps `lightweight-charts` out of the initial portfolio
 * graph); one chart per mounted component, ResizeObserver for dimensions,
 * cleanup with chart.remove(), and state-driven series updates.
 */
export function MarketChart({ points, asOf, notice }: { points: OhlcvPoint[]; asOf: string | null; notice: string | null }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const displayedPoints = useRef<OhlcvPoint[]>([]);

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
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: "#45e884",
      downColor: "#f36c78",
      borderUpColor: "#45e884",
      borderDownColor: "#f36c78",
      wickUpColor: "#45e884",
      wickDownColor: "#f36c78",
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
    });
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    chartRef.current = chart;
    candleRef.current = candles;
    volumeRef.current = volume;

    const resizeObserver = new ResizeObserver(() => {
      if (chartRef.current && container.clientWidth > 0) {
        chartRef.current.applyOptions({
          width: container.clientWidth,
          height: Math.max(280, container.clientHeight || 360),
        });
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      displayedPoints.current = [];
    };
  }, []);

  useEffect(() => {
    if (!candleRef.current || !volumeRef.current || !chartRef.current) return;
    const previous = displayedPoints.current;
    // The portfolio freshness clock can re-render with an unchanged copy of the series.
    if (previous.length === points.length && points.every((point, i) => {
      const shown = previous[i]!;
      return point.time === shown.time && point.open === shown.open && point.high === shown.high &&
        point.low === shown.low && point.close === shown.close && point.volume === shown.volume;
    })) return;
    const candles: CandlestickData[] = [];
    const volumes: HistogramData[] = [];
    for (const point of points) {
      candles.push({
        time: point.time as UTCTimestamp,
        open: point.open,
        high: point.high,
        low: point.low,
        close: point.close,
      });
      volumes.push({
        time: point.time as UTCTimestamp,
        value: point.volume,
        color: point.close >= point.open ? "rgba(69,232,132,0.28)" : "rgba(243,108,120,0.28)",
      });
    }
    candleRef.current.setData(candles);
    volumeRef.current.setData(volumes);
    if (previous.length === 0) chartRef.current.timeScale().fitContent();
    displayedPoints.current = points;
  }, [points]);

  return (
    <div className="chart-frame">
      <div className="panel-heading">
        <span>Market chart</span>
        {asOf && <span className="chart-legend">Latest candle · {formatDateTime(asOf)} UTC</span>}
      </div>
      {notice && <p className="inline-notice" role="status">{notice}</p>}
      <div ref={containerRef} className="market-chart-canvas" role="img" aria-label="Candlestick price chart" />
      <div className="chart-attribution">
        Charts by TradingView{" "}
        <a href="https://www.tradingview.com" target="_blank" rel="noopener noreferrer">
          TradingView Lightweight Charts
        </a>{" "}
        · Data from Robinhood
      </div>
    </div>
  );
}
