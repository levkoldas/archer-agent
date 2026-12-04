import { Decimal } from "decimal.js";
import type { AnalysisSeries } from "@robinhood-agent/shared";

// Isolated context: uint256 arithmetic must not change another domain's precision.
export const D = Decimal.clone({ precision: 110, toExpNeg: -120, toExpPos: 120 });
export const decimalString = (value: Decimal.Value): string => new D(value).toFixed();
export const units = (raw: string, decimals: number): string => new D(raw).div(new D(10).pow(decimals)).toFixed();
export const sum = (values: Decimal[]): Decimal => values.reduce((a, b) => a.plus(b), new D(0));
export const mean = (values: Decimal[]): Decimal | null => (values.length ? sum(values).div(values.length) : null);
export function variance(values: Decimal[], sample = false): Decimal | null {
  const avg = mean(values);
  return avg && values.length > (sample ? 1 : 0)
    ? sum(values.map((v) => v.minus(avg).pow(2))).div(values.length - (sample ? 1 : 0))
    : null;
}
export function quoteMid(bid: string, ask: string) {
  const b = new D(bid),
    a = new D(ask);
  if (b.lte(0) || a.lt(b)) return null;
  const mid = a.plus(b).div(2);
  return { mid: mid.toFixed(), spreadBps: a.minus(b).div(mid).mul(10000).toFixed() };
}
export function concentration(balances: string[], supply: string, complete: boolean) {
  const total = new D(supply);
  if (total.lte(0)) return null;
  const xs = balances
    .map((v) => new D(v))
    .filter((v) => v.gt(0))
    .sort((a, b) => a.cmp(b));
  const observed = sum(xs);
  if (observed.gt(total)) return null;
  const shares = xs.map((v) => v.div(total));
  const lower = sum(shares.map((v) => v.pow(2)));
  const remaining = D.max(0, new D(1).minus(sum(shares)));
  const gini =
    complete && observed.eq(total) && xs.length
      ? sum(xs.map((v, i) => v.mul(i + 1)))
          .mul(2)
          .div(observed.mul(xs.length))
          .minus(new D(xs.length + 1).div(xs.length))
          .toFixed()
      : null;
  return {
    observedSharePct: observed.div(total).mul(100).toFixed(),
    hhiLower: lower.toFixed(),
    hhiUpper: lower.plus(remaining.pow(2)).toFixed(),
    gini,
    top: (n: number) => sum(xs.slice(-n)).div(total).mul(100).toFixed(),
  };
}
function ema(values: Decimal[], period: number): Decimal[] {
  if (values.length < period) return [];
  const seed = mean(values.slice(0, period))!;
  const out = [seed],
    alpha = new D(2).div(period + 1);
  for (const value of values.slice(period))
    out.push(value.mul(alpha).plus(out[out.length - 1]!.mul(new D(1).minus(alpha))));
  return out;
}
function wilder(values: Decimal[], period: number): Decimal | null {
  if (values.length < period) return null;
  let avg = mean(values.slice(0, period))!;
  for (const value of values.slice(period))
    avg = avg
      .mul(period - 1)
      .plus(value)
      .div(period);
  return avg;
}
const last = <T>(values: T[]): T | undefined => values[values.length - 1];

/** One series only; callers must preserve source semantics and economic basis. */
export function technicalStatistics(series: AnalysisSeries): Map<string, string> {
  const results = new Map<string, string>();
  const bars = series.candles.filter((b) => b.complete).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  // A missing interval is a gap, not an invitation to fabricate a close.
  let start = 0;
  for (let i = 1; i < bars.length; i++)
    if (Date.parse(bars[i]!.timestamp) - Date.parse(bars[i - 1]!.timestamp) !== series.intervalSeconds * 1000)
      start = i;
  const contiguous = bars.slice(start);
  const closes = contiguous.map((b) => new D(b.close));
  if (!closes.length || closes.some((v) => v.lte(0))) return results;
  const put = (id: string, value: Decimal | null | undefined) => {
    if (value?.isFinite()) results.set(`technicals.${id}`, value.toFixed());
  };
  for (const period of [20, 50, 200])
    if (closes.length >= period) put(`trend.sma${period}`, mean(closes.slice(-period)));
  for (const period of [12, 26]) put(`trend.ema${period}`, last(ema(closes, period)));
  const changes = closes.slice(1).map((v, i) => v.minus(closes[i]!));
  const gain = wilder(
      changes.map((v) => D.max(v, 0)),
      14,
    ),
    loss = wilder(
      changes.map((v) => D.max(v.negated(), 0)),
      14,
    );
  if (gain && loss)
    put(
      "momentum.rsi14",
      loss.eq(0) ? new D(gain.eq(0) ? 50 : 100) : new D(100).minus(new D(100).div(new D(1).plus(gain.div(loss)))),
    );
  const fast = ema(closes, 12).slice(14),
    slow = ema(closes, 26);
  const macd = slow.map((v, i) => fast[i]!.minus(v));
  put("momentum.macd", last(macd));
  const signal = last(ema(macd, 9));
  put("momentum.macdSignal", signal);
  if (signal && last(macd)) put("momentum.macdHistogram", last(macd)!.minus(signal));
  if (closes.length >= 13)
    put(
      "momentum.roc12",
      last(closes)!
        .div(closes[closes.length - 13]!)
        .minus(1)
        .mul(100),
    );
  if (closes.length >= 20) {
    const window = closes.slice(-20),
      avg = mean(window)!,
      sigma = variance(window)!.sqrt();
    put("volatility.bollingerMiddle", avg);
    put("volatility.bollingerUpper", avg.plus(sigma.mul(2)));
    put("volatility.bollingerLower", avg.minus(sigma.mul(2)));
  }
  const logs = closes.slice(1).map((v, i) => v.div(closes[i]!).ln());
  if (logs.length >= 30)
    put(
      "volatility.realized",
      variance(logs, true)!
        .sqrt()
        .mul(new D(365 * 86400).div(series.intervalSeconds).sqrt())
        .mul(100),
    );
  if (closes.length >= 2) {
    let peak = closes[0]!,
      drawdown = new D(0);
    for (const value of closes) {
      peak = D.max(peak, value);
      drawdown = D.min(drawdown, value.div(peak).minus(1));
    }
    put("volatility.maxDrawdown", drawdown.mul(100));
  }
  put("volatility.trailingHigh", D.max(...closes));
  put("volatility.trailingLow", D.min(...closes));
  if (series.semantics !== "trades_ohlcv" || contiguous.some((b) => b.high === null || b.low === null)) return results;
  const highs = contiguous.map((b) => new D(b.high!)),
    lows = contiguous.map((b) => new D(b.low!));
  const trueRanges = highs
    .slice(1)
    .map((h, i) => D.max(h.minus(lows[i + 1]!), h.minus(closes[i]!).abs(), lows[i + 1]!.minus(closes[i]!).abs()));
  put("volatility.atr14", wilder(trueRanges, 14));
  const rawK: Decimal[] = [];
  for (let i = 13; i < closes.length; i++) {
    const hi = D.max(...highs.slice(i - 13, i + 1)),
      lo = D.min(...lows.slice(i - 13, i + 1));
    if (hi.eq(lo)) {
      rawK.length = 0;
      continue;
    }
    rawK.push(closes[i]!.minus(lo).div(hi.minus(lo)).mul(100));
  }
  const smoothK = rawK.slice(2).map((_, i) => mean(rawK.slice(i, i + 3))!);
  put("momentum.stochasticK", last(smoothK));
  if (smoothK.length >= 3) put("momentum.stochasticD", mean(smoothK.slice(-3)));
  if (contiguous.some((b) => b.volume === null)) return results;
  const volumes = contiguous.map((b) => new D(b.volume!));
  if (volumes.length >= 20) put("volume.sma20", mean(volumes.slice(-20)));
  let obv = new D(0);
  for (let i = 1; i < closes.length; i++) obv = obv.plus(volumes[i]!.mul(closes[i]!.cmp(closes[i - 1]!)));
  if (closes.length >= 2) put("volume.obv", obv);
  const typical = closes.map((v, i) => v.plus(highs[i]!).plus(lows[i]!).div(3));
  if (typical.length >= 15) {
    let positive = new D(0),
      negative = new D(0);
    for (let i = typical.length - 14; i < typical.length; i++) {
      const flow = typical[i]!.mul(volumes[i]!);
      if (typical[i]!.gt(typical[i - 1]!)) positive = positive.plus(flow);
      if (typical[i]!.lt(typical[i - 1]!)) negative = negative.plus(flow);
    }
    put(
      "volume.mfi14",
      negative.eq(0)
        ? new D(positive.eq(0) ? 50 : 100)
        : new D(100).minus(new D(100).div(new D(1).plus(positive.div(negative)))),
    );
  }
  // OHLCV bars do not retain sum(trade price * trade quantity); VWAP needs trades.
  return results;
}
export function benchmarkStatistics(token: AnalysisSeries, benchmark: AnalysisSeries) {
  if (
    token.currency !== benchmark.currency ||
    token.intervalSeconds !== benchmark.intervalSeconds ||
    token.adjustmentVersion !== benchmark.adjustmentVersion ||
    token.basis !== "token_usd" ||
    benchmark.basis !== "underlying_usd" ||
    token.adjustmentVersion === "unadjusted-v1"
  )
    return null;
  const points = new Map(benchmark.candles.filter((b) => b.complete).map((b) => [b.timestamp, b.close]));
  const aligned = token.candles
    .filter((b) => b.complete && points.has(b.timestamp))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const x: Decimal[] = [],
    y: Decimal[] = [];
  for (let i = 1; i < aligned.length; i++) {
    const a = aligned[i - 1]!,
      b = aligned[i]!;
    if (Date.parse(b.timestamp) - Date.parse(a.timestamp) !== token.intervalSeconds * 1000) continue;
    if ([a.close, b.close, points.get(a.timestamp)!, points.get(b.timestamp)!].some((v) => new D(v).lte(0))) continue;
    x.push(new D(b.close).div(a.close).minus(1));
    y.push(new D(points.get(b.timestamp)!).div(points.get(a.timestamp)!).minus(1));
  }
  if (x.length < 30) return null;
  const vx = variance(x, true)!,
    vy = variance(y, true)!;
  if (vx.eq(0) || vy.eq(0)) return null;
  const mx = mean(x)!,
    my = mean(y)!;
  const cov = sum(x.map((v, i) => v.minus(mx).mul(y[i]!.minus(my)))).div(x.length - 1);
  return {
    beta: cov.div(vy).toFixed(),
    correlation: cov.div(vx.mul(vy).sqrt()).toFixed(),
    trackingError: variance(
      x.map((v, i) => v.minus(y[i]!)),
      true,
    )!
      .sqrt()
      .mul(new D(365 * 86400).div(token.intervalSeconds).sqrt())
      .mul(100)
      .toFixed(),
    trackingDifference: mx.minus(my).mul(100).toFixed(),
  };
}
export function constantProductOut(
  input: string,
  reserveIn: string,
  reserveOut: string,
  feePips: string,
): string | null {
  const amount = new D(input),
    x = new D(reserveIn),
    y = new D(reserveOut),
    fee = new D(feePips);
  if (amount.lte(0) || x.lte(0) || y.lte(0) || fee.lt(0) || fee.gte(1000000)) return null;
  const effective = amount.mul(new D(1).minus(fee.div(1000000)));
  return effective.mul(y).div(x.plus(effective)).toFixed();
}
