// Pump.fun 6H Paper Sprint (Dec 14) — fresh-dip + momentum, tighter
// variant: smaller size, deeper dip required, faster take-profit.
// Paper money only, deterministic, no network.
//
// Pass 1: launch sniping churned fees. Pass 2: proven momentum only
// (>=2x first price, >=4 SOL real reserves, >=30 trades), bought on a
// 15-40% dip with buyers returning; exits +28% / -15% / trailing.
import { runBot, type OrderInput } from "./vendor/makefun-bot.ts";

const SIZE = 90_000_000n; // 0.09 SOL
const MAX_POS = 5;

interface Track {
  first: number;
  peak: number;
  trades: number;
  recent: number[];
  realQuote: number;
  cooldownUntil: number;
}
const tracks = new Map<string, Track>();
const held = new Map<string, { entrySlot: number; peakValue: number }>();

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    for (const ev of batch.events) {
      if (ev.event !== "TradeEvent") continue;
      const price =
        Number(ev.virtual_quote_reserves) /
        Math.max(1, Number(ev.virtual_token_reserves));
      let t = tracks.get(ev.mint);
      if (!t) {
        t = { first: price, peak: price, trades: 0, recent: [], realQuote: 0, cooldownUntil: 0 };
        tracks.set(ev.mint, t);
      }
      t.trades++;
      t.peak = Math.max(t.peak, price);
      t.realQuote = Number(ev.real_quote_reserves) / 1e9;
      t.recent.push(ev.is_buy ? 1 : -1);
      if (t.recent.length > 8) t.recent.shift();
    }
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const price =
        Number(curve.virtual_quote_reserves) /
        Math.max(1, Number(curve.virtual_token_reserves));
      const value = price * Number(pos.token_amount);
      const cost = Number(pos.cost_lamports);
      const h = held.get(mint) ?? { entrySlot: batch.slot, peakValue: value };
      h.peakValue = Math.max(h.peakValue, value);
      held.set(mint, h);
      const pnl = cost > 0 ? value / cost - 1 : 0;
      const trail = h.peakValue > 0 ? value / h.peakValue - 1 : 0;
      if (pnl >= 0.28 || pnl <= -0.15 || (pnl > 0.08 && trail <= -0.12) || batch.slot - h.entrySlot > 3000) {
        orders.push({ side: "sell", mint, token_amount: pos.token_amount, max_slippage_bps: 1500 });
        held.delete(mint);
        const t = tracks.get(mint);
        if (t) t.cooldownUntil = batch.slot + 2000;
      }
    }
    if (state.positions.size + orders.length < MAX_POS) {
      for (const [mint, t] of tracks) {
        if (orders.length >= 8 || state.positions.has(mint)) continue;
        if (batch.slot < t.cooldownUntil) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const price =
          Number(curve.virtual_quote_reserves) /
          Math.max(1, Number(curve.virtual_token_reserves));
        const dip = t.peak > 0 ? price / t.peak - 1 : 0;
        const netBuy = t.recent.reduce((a, b) => a + b, 0);
        if (
          t.trades >= 30 && t.realQuote >= 4 && price >= t.first * 2 &&
          dip <= -0.15 && dip >= -0.4 && netBuy >= 3 && state.cash > SIZE * 2n
        ) {
          orders.push({ side: "buy", mint, quote_lamports: SIZE, max_slippage_bps: 800 });
          held.set(mint, { entrySlot: batch.slot, peakValue: 0 });
          t.cooldownUntil = batch.slot + 2000;
          if (state.positions.size + orders.length >= MAX_POS) break;
        }
      }
    }
    return orders.slice(0, 8);
  },
});
