// Stabilized-dip mean reversion for the solana-bars-1h paper sprint.
//
// Idea: in a 72-hour final window the field pays for net PnL above a
// buy-and-hold baseline, with a guardrail of at least 8 trades and at most
// 25% drawdown. Holding the whole universe through a slide is how the
// baseline loses, so this bot stays mostly in cash and only buys a dip that
// has already stopped falling:
//
//   - Dip: close at least 2.5% under its 12-hour mean and down at least
//     3.5% over 6 hours, so the entry is a real dislocation, not noise.
//   - Stabilization: the latest close is not still plunging (within 0.2%
//     of, or above, the previous close) and has lifted off the 4-hour
//     low. A one-way slide keeps making new lows with red closes, so it
//     never passes this gate -- no falling knives.
//   - Market regime (the hard gate, learned on the dev window where every
//     dip bought into a confirmed slide lost): normal-size entries need
//     the median 24-hour return across the universe better than -2%
//     (before 24 bars exist, the median 12-hour return better than
//     -1.5%), the median 12-hour return better than -5%, and the symbol
//     itself no worse than -10% over 24 hours. In a downtrend the bot
//     sits in cash -- which alone beats a falling buy-and-hold baseline
//     -- and only takes the small participation trades below.
//   - Size: 20% of equity per position, at most 3 open (under the 25%
//     per-symbol weight cap), deepest dip first.
//   - Exits: +2.5% take-profit, -3% stop, 18-hour time stop, or back at
//     the 12-hour mean with a small profit locked (reversion complete).
//   - Bank and guard: once equity is +2% over the start and the 8-trade
//     guardrail is met, sell everything and stop. A -3.5% equity drawdown
//     from the start likewise flattens and stops normal-size entries.
//   - Trade budget: a hard cap of 20 orders total (buys plus sells), so
//     fees can never churn the account; a buy is only sent when its future
//     sell still fits inside the cap. If late in the window the bot is
//     short of the 8-trade guardrail, it takes small 8% stabilized
//     participation trades instead of ranking below every qualifier.
//
// Deterministic, no network, no randomness: the same bars always produce
// the same orders. The line protocol is spoken by the vendored kit SDK
// (vendor/makefun-bars.ts, byte-identical to sdk/makefun-bars.ts, the
// documented pattern every baseline uses); all strategy logic below is
// authored here.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const MAX_ORDERS = 20; // hard cap: buys + sells, never exceeded
const MIN_TRADES = 8; // competition guardrail
const BANK_RETURN = 0.02; // bank +2% cumulative, then go flat
const DD_STOP = -0.035; // flatten and stop normal entries at -3.5%
const DIP_BELOW_MEAN = -0.025;
const DIP_6H = -0.035;
const MARKET_FLOOR_12H = -0.05;
const SYMBOL_FLOOR_24H = -0.1;
const TAKE_PROFIT = 0.025;
const STOP_LOSS = -0.03;
const TIME_STOP_BARS = 18;
const NORMAL_WEIGHT = 0.2;
const SMALL_WEIGHT = 0.08;
const MAX_OPEN = 3;
const COOLDOWN_BARS = 6;
const SLIPPAGE_BPS = 300;

const closes = new Map<string, number[]>();
const entryBar = new Map<string, number>();
const smallPosition = new Set<string>();
const pending = new Map<string, number>(); // symbol -> bar the order was sent
const lastSellBar = new Map<string, number>();
let ordersSent = 0;
let bar = -1; // tradable bars seen (warmup excluded)
let startEquity = 0;
let banked = false;
let ddStopped = false;

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function ret(hist: number[], back: number): number | null {
  if (hist.length <= back) return null;
  return hist[hist.length - 1] / hist[hist.length - 1 - back] - 1;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

await runBars({
  onHello(state) {
    startEquity = Number(state.hello.capital.quote_units);
    for (const s of state.hello.symbols) closes.set(s.symbol, []);
  },

  onBatch(state, batch) {
    for (const b of batch.bars) {
      const hist = closes.get(b.symbol) ?? [];
      hist.push(Number(b.c));
      if (hist.length > 72) hist.shift();
      closes.set(b.symbol, hist);
    }
    if (state.warmingUp) return [];
    bar += 1;

    const equity = Number(state.equity);
    const equityReturn = startEquity > 0 ? equity / startEquity - 1 : 0;
    if (equityReturn >= BANK_RETURN && ordersSent >= MIN_TRADES) banked = true;
    if (equityReturn <= DD_STOP) ddStopped = true;

    // Clear pending flags once the account reflects the fill (or after
    // two bars, if the order was rejected and never will).
    for (const [symbol, sentBar] of pending) {
      if (bar - sentBar >= 2) pending.delete(symbol);
    }
    for (const symbol of entryBar.keys()) {
      if (!state.positions.has(symbol) && !pending.has(symbol)) {
        entryBar.delete(symbol);
        smallPosition.delete(symbol);
      }
    }

    const orders: OrderInput[] = [];
    const held = [...state.positions.keys()];

    // --- Exits first: bank, drawdown guard, then per-position rules. ---
    for (const symbol of held) {
      const pos = state.positions.get(symbol)!;
      if (pos.qty === 0n || pending.has(symbol)) continue;
      const value = Number(state.value(symbol, pos.qty));
      const pnl = pos.cost > 0n ? value / Number(pos.cost) - 1 : 0;
      const hist = closes.get(symbol) ?? [];
      const sma12 = hist.length >= 12 ? mean(hist.slice(-12)) : null;
      const heldBars = bar - (entryBar.get(symbol) ?? bar);
      const small = smallPosition.has(symbol);
      const tp = small ? 0.01 : TAKE_PROFIT;
      const sl = small ? -0.015 : STOP_LOSS;
      const timeStop = small ? 8 : TIME_STOP_BARS;
      const reverted =
        !small && sma12 !== null && hist[hist.length - 1] >= sma12 && pnl > 0.004;
      if (
        banked ||
        ddStopped ||
        pnl >= tp ||
        pnl <= sl ||
        heldBars >= timeStop ||
        reverted
      ) {
        if (ordersSent < MAX_ORDERS) {
          orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS });
          ordersSent += 1;
          pending.set(symbol, bar);
          lastSellBar.set(symbol, bar);
        }
      }
    }
    if (orders.length > 0) return orders;

    // --- Entries. ---
    // Reserve one future sell for every open position plus this buy, so
    // the 20-order hard cap can never strand a position unsellable.
    const canBuy = ordersSent + held.length + 2 <= MAX_ORDERS;
    if (!canBuy || held.length >= MAX_OPEN) return [];

    const marketRet12: number[] = [];
    const marketRet24: number[] = [];
    for (const hist of closes.values()) {
      const r12 = ret(hist, 12);
      if (r12 !== null) marketRet12.push(r12);
      const r24 = ret(hist, 24);
      if (r24 !== null) marketRet24.push(r24);
    }
    // Regime gate: a confirmed downtrend (median 24h return at or below
    // -2%) blocks normal-size dip entries entirely; early in the window,
    // before 24 bars exist, the 12h median must be better than -1.5%.
    const trendOk =
      marketRet24.length > 0
        ? median(marketRet24) > -0.02
        : marketRet12.length > 0 && median(marketRet12) > -0.015;
    const marketOk =
      trendOk && (marketRet12.length === 0 || median(marketRet12) > MARKET_FLOOR_12H);

    // Participation mode: banked, drawdown-stopped, or late and short of
    // the 8-trade guardrail. Small size, same stabilization requirement.
    const lateShort = bar >= 36 && ordersSent + held.length < MIN_TRADES;
    const participation = banked || ddStopped || lateShort;
    if (participation && ordersSent + held.length >= MIN_TRADES) return [];
    if (!participation && !marketOk) return [];

    interface Candidate { symbol: string; dip: number }
    const candidates: Candidate[] = [];
    for (const [symbol, hist] of closes) {
      if (state.positions.has(symbol) || pending.has(symbol)) continue;
      if (bar - (lastSellBar.get(symbol) ?? -100) < COOLDOWN_BARS) continue;
      if (hist.length < 13) continue;
      const c = hist[hist.length - 1];
      const prev = hist[hist.length - 2];
      const stabilized = c >= prev * 0.998 && c > Math.min(...hist.slice(-4));
      if (!stabilized) continue;
      const dip = c / mean(hist.slice(-12)) - 1;
      if (participation) {
        // Any stabilized symbol that is not in freefall qualifies; prefer
        // the mildest dip (least knife-like) for these small trades.
        const r6 = ret(hist, 6);
        if (r6 !== null && r6 > -0.04) candidates.push({ symbol, dip: -Math.abs(dip) });
        continue;
      }
      const r6 = ret(hist, 6);
      const r24 = ret(hist, 24);
      if (dip > DIP_BELOW_MEAN) continue;
      if (r6 === null || r6 > DIP_6H) continue;
      if (r24 !== null && r24 < SYMBOL_FLOOR_24H) continue;
      candidates.push({ symbol, dip });
    }
    // Normal mode: deepest dip first. Participation: mildest first (the
    // dip field was negated above so one sort serves both).
    candidates.sort((a, b) => a.dip - b.dip);

    const weight = participation ? SMALL_WEIGHT : NORMAL_WEIGHT;
    let cashLeft = Number(state.cash);
    const slots = MAX_OPEN - held.length;
    for (const cand of candidates.slice(0, slots)) {
      if (ordersSent + held.length + orders.length + 2 > MAX_ORDERS) break;
      const room = Number(state.weightRoom(cand.symbol));
      const notional = Math.floor(Math.min(equity * weight, room * 0.95, cashLeft * 0.98));
      if (notional < Number(state.hello.fees.min_notional_quote_units)) continue;
      orders.push({
        side: 'buy',
        symbol: cand.symbol,
        notional_quote_units: BigInt(notional),
        max_slippage_bps: SLIPPAGE_BPS,
      });
      ordersSent += 1;
      cashLeft -= notional;
      pending.set(cand.symbol, bar);
      entryBar.set(cand.symbol, bar);
      if (participation) smallPosition.add(cand.symbol);
      else smallPosition.delete(cand.symbol);
    }
    return orders;
  },
});
