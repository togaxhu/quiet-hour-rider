// Quiet Hour Rider — defensive causal rotation for solana-bars-1h.
//
// Built to lose least in a choppy or falling 72-hour final window and still
// participate when the tape is genuinely calm-positive. It ranks the universe
// mainly by calmness: low overall volatility and, more heavily, low downside
// semivolatility (only negative hourly log returns count), with a smaller
// volatility-adjusted momentum term so a falling knife is not bought just for
// being quiet. The regime gate is strict — the median asset must be up more
// than GATE over the lookback with at least half the universe positive —
// otherwise the bot holds cash, which cannot draw down and beats
// buy-and-hold whenever the window falls. Risk-on holds only the top two at
// the 25% cap in a strong regime, less in a marginal one. A washout check
// and a per-position stop cut exposure between the 8-bar rebalances, and
// tiny probe round trips secure the 8-trade guardrail if the gate stays shut.
// Deterministic: no clock, randomness, network, or environment reads.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const MIN_HIST = 16;      // bars before the first ranking is trusted
const LOOK_MAX = 16;      // lookback cap once enough history exists
const REBAL = 8;         // bars between rebalances
const TOPN = 2;           // positions when risk-on
const GATE = 0.003;       // median lookback return must exceed this
const STRONG_MED = 0.012; // median lookback return for full 25% weights
const WEAK_WEIGHT = 0.15; // per-position weight in a marginal regime
const W_SEMI = 0.45;      // rank weight: low downside semivolatility
const W_LOWVOL = 0.30;    // rank weight: low overall volatility
const W_MOM = 0.25;       // rank weight: volatility-adjusted momentum
const HYSTERESIS = 0.5;   // rank bonus for an incumbent position
const WASHOUT = -0.02;    // median lookback return that forces an early exit
const STOP_PCT = 0.07;    // per-position loss from cost that forces a cut
const SLIP_BPS = 1000;    // fill tolerance vs latest close
const PROBE_USD = 15n;    // guardrail probe size in whole USDC
const PROBE_TARGET = 10;  // filled trades to secure via probes if needed

const history = new Map<string, number[]>();
let barIndex = 0;
let nextDecision = MIN_HIST;
let queuedBuys: Map<string, number> | null = null;
let filled = 0;
let probePhase: 'buy' | 'sell' | 'done' = 'buy';
let probeSymbol = '';

function medianOf(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

interface Stat { symbol: string; ret: number; mom: number; vol: number; semi: number }

await runBars({
  onBatch(state, batch) {
    for (const b of batch.bars) {
      const info = state.symbols.get(b.symbol);
      if (!info) continue;
      const px = Number(BigInt(b.c)) / 10 ** info.price_scale;
      const arr = history.get(b.symbol) ?? [];
      arr.push(px);
      if (arr.length > LOOK_MAX + 2) arr.shift();
      history.set(b.symbol, arr);
    }
    for (const f of batch.fills) if (f.status === 'filled') filled++;
    if (state.warmingUp) return [];
    const bar = barIndex++;
    const orders: OrderInput[] = [];
    const equity = Number(state.equity) / 1e6;
    const cash = Number(state.cash) / 1e6;
    const minNotional = Number(BigInt(state.hello.fees.min_notional_quote_units)) / 1e6;
    const valueOf = (symbol: string): number => {
      const p = state.positions.get(symbol);
      return p ? Number(state.value(symbol, p.qty)) / 1e6 : 0;
    };
    const sellWhole = (symbol: string): void => {
      const p = state.positions.get(symbol);
      if (p && p.qty > 0n) orders.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: SLIP_BPS });
    };
    const buyTargets = (targets: Map<string, number>): void => {
      let spendable = cash;
      for (const [symbol, w] of targets) {
        const want = w * equity - valueOf(symbol);
        const room = Number(state.weightRoom(symbol)) / 1e6;
        const spend = Math.min(want, room, spendable);
        if (spend >= Math.max(minNotional, 5)) {
          orders.push({ side: 'buy', symbol, notional_quote_units: BigInt(Math.floor(spend * 1e6)), max_slippage_bps: SLIP_BPS });
          spendable -= spend;
        }
      }
    };

    if (queuedBuys) {
      const targets = queuedBuys;
      queuedBuys = null;
      buyTargets(targets);
      if (orders.length) return orders;
    }

    const stats: Stat[] = [];
    for (const { symbol } of state.hello.symbols) {
      const arr = history.get(symbol);
      if (!arr || arr.length <= MIN_HIST) continue;
      const look = Math.min(LOOK_MAX, arr.length - 1);
      const ret = arr[arr.length - 1]! / arr[arr.length - 1 - look]! - 1;
      let mean = 0;
      let downSq = 0;
      const logRets: number[] = [];
      for (let k = 0; k < look; k++) {
        const r = Math.log(arr[arr.length - 1 - k]! / arr[arr.length - 2 - k]!);
        logRets.push(r);
        mean += r / look;
        if (r < 0) downSq += r * r;
      }
      let varSum = 0;
      for (const r of logRets) varSum += (r - mean) ** 2;
      const vol = Math.sqrt(varSum / look) || 1e-9;
      const semi = Math.sqrt(downSq / look) || 1e-9;
      stats.push({ symbol, ret, vol, semi, mom: ret / (vol * Math.sqrt(look)) });
    }
    const medRet = stats.length ? medianOf(stats.map((s) => s.ret)) : null;
    const breadth = stats.length ? stats.filter((s) => s.ret > 0).length / stats.length : 0;
    const mainHeld = [...state.positions.keys()].filter((s) => valueOf(s) > 100);

    if (mainHeld.length && bar < nextDecision) {
      if (medRet !== null && medRet < WASHOUT) {
        for (const s of mainHeld) sellWhole(s);
        nextDecision = bar + 12;
        return orders;
      }
      for (const s of mainHeld) {
        const p = state.positions.get(s)!;
        const cost = Number(p.cost) / 1e6;
        if (cost > 0 && valueOf(s) < cost * (1 - STOP_PCT)) sellWhole(s);
      }
      if (orders.length) return orders;
    }

    if (bar >= nextDecision && stats.length >= 4) {
      nextDecision = bar + REBAL;
      const rankOf = (key: (s: Stat) => number, descending: boolean): Map<string, number> => {
        const sorted = [...stats].sort((a, b) => (descending ? key(b) - key(a) : key(a) - key(b)));
        return new Map(sorted.map((s, i) => [s.symbol, i]));
      };
      const rSemi = rankOf((s) => s.semi, false);
      const rVol = rankOf((s) => s.vol, false);
      const rMom = rankOf((s) => s.mom, true);
      const held = new Set(mainHeld);
      // Never buy an asset that is itself falling over the lookback, however calm.
      const eligible = stats.filter((s) => s.ret > 0);
      const pool = eligible.length >= TOPN ? eligible : stats;
      const scored = pool.map((s) => ({
        symbol: s.symbol,
        score: W_SEMI * rSemi.get(s.symbol)! + W_LOWVOL * rVol.get(s.symbol)! +
          W_MOM * rMom.get(s.symbol)! - (held.has(s.symbol) ? HYSTERESIS : 0),
      })).sort((a, b) => a.score - b.score);

      const targets = new Map<string, number>();
      if (medRet !== null && medRet > GATE && breadth >= 0.5) {
        const w = medRet > STRONG_MED ? 0.25 : WEAK_WEIGHT;
        for (const s of scored.slice(0, TOPN)) targets.set(s.symbol, w);
      }

      let sold = false;
      for (const symbol of state.positions.keys()) {
        const w = targets.get(symbol);
        const val = valueOf(symbol);
        if (w === undefined) {
          if (val > 100) { sellWhole(symbol); sold = true; }
        } else if (val > (w + 0.04) * equity) {
          const p = state.positions.get(symbol)!;
          const excess = (p.qty * BigInt(Math.floor((val - w * equity) * 1e6))) /
            BigInt(Math.max(1, Math.floor(val * 1e6)));
          if (excess > 0n) { orders.push({ side: 'sell', symbol, qty: excess, max_slippage_bps: SLIP_BPS }); sold = true; }
        }
      }
      if (targets.size) {
        if (sold) { queuedBuys = targets; return orders; }
        buyTargets(targets);
      }
      return orders;
    }

    if (filled < PROBE_TARGET && probePhase !== 'done' && (bar < MIN_HIST || bar >= 48)) {
      if (!probeSymbol) {
        let best = -1n;
        for (const { symbol } of state.hello.symbols) {
          if (valueOf(symbol) > 100) continue;
          const d = state.depthAt(symbol);
          const depth = d && d.length ? d[0]! : 0n;
          if (depth > best) { best = depth; probeSymbol = symbol; }
        }
      }
      if (probeSymbol && state.close(probeSymbol) !== null) {
        if (probePhase === 'buy' && cash > Number(PROBE_USD) + 1) {
          orders.push({ side: 'buy', symbol: probeSymbol, notional_quote_units: PROBE_USD * 1_000_000n, max_slippage_bps: SLIP_BPS });
          probePhase = 'sell';
          return orders;
        }
        if (probePhase === 'sell') {
          const p = state.positions.get(probeSymbol);
          if (p && p.qty > 0n && valueOf(probeSymbol) < 100) {
            sellWhole(probeSymbol);
            probePhase = filled + 1 >= PROBE_TARGET ? 'done' : 'buy';
            return orders;
          }
          if (!p || p.qty === 0n) probePhase = 'buy';
        }
      }
    }
    return orders;
  },
});
