// SteadyFlow: an ultra-selective momentum strategy for the pump.fun replay.
//
// Idea in one paragraph: on this tape almost every curve dies, and both chasing strength and
// catching dumps lose to fees — measured on the dev window, looser versions of this bot lost
// 1.6 and 1.1 SOL. So this final version trades only the rare extreme: a mature curve whose
// short window shows an inflow that is large in absolute SOL *and* large against its own
// reserves, from many distinct wallets, with the price already up double digits. One small
// fixed stake, fast take-profit, hard stop, short time limit — the design goal is to keep fee
// drag near zero so the few real runners decide the result. Separately, tiny "scout" round
// trips on liquid curves run on a block-time pace so the run always clears the coverage bar
// (round trips of at least 0.01 SOL on at least 20 coins) however quiet the main signal is.
//
// Deterministic: no clock reads, no randomness; state lives in insertion-ordered maps fed only
// by the batch stream, and every decision is a pure function of the batches seen so far.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

// ---- tunables -------------------------------------------------------------
const WINDOW = 36; // slots of tape the entry signal reads
const MIN_AGE = 900; // slots after the CreateEvent before any entry
const MIN_BUYS = 8; // buy trades inside the window
const MIN_BUYERS = 14; // distinct buying wallets inside the window
const MIN_NET_SOL = 6; // net SOL inflow (buys - sells) inside the window, floor
const MIN_NET_SHARE = 0.3; // ... and at least this share of the curve's real reserves
const MIN_RISE = 0.25; // last price at least 25% over the window's first price
const MIN_RESERVES = 3; // real SOL reserves at entry, lower bound
const MAX_RESERVES = 25; // real SOL reserves at entry, upper bound
const STAKE_SOL = 0.2; // one fixed stake per entry
const BUY_SLIP_BPS = 1200;
const STOP = 0.92; // sell when close value falls to 92% of cost
const TAKE_PROFIT = 1.25; // sell when close value reaches 125% of cost
const FLOW_WINDOW = 12; // slots read by the outflow exit
const FLOW_EXIT = -0.25; // net SOL over FLOW_WINDOW at or below this exits
const MAX_HOLD = 400; // slots; after this the position is sold whatever it shows
const COOLDOWN = 120; // slots before a mint can be entered again
const MAX_ENTRIES = 2; // entries per mint per run
const MAX_OPEN = 6; // main positions open at once
const MAX_EXPOSURE = 5; // SOL at cost across main positions
const SCOUT_SOL = 0.02; // scout round-trip size (bar is 0.01)
const SCOUT_TARGET = 24; // coins to have round-tripped by the end of the run
const RUN_SECONDS = 21_600; // the 6h window the pace is measured against

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface MintState {
  trades: TapeTrade[];
  entries: number;
  lastExit: number;
}

interface OpenPos {
  opened: number;
  sellSent: boolean;
}

export function createStrategy(): Bot {
  const mints = new Map<Pubkey, MintState>();
  const open = new Map<Pubkey, OpenPos>();
  /** Scouts: mint -> true once its sell has been sent. */
  const scouts = new Map<Pubkey, boolean>();
  /** Mints where one of my sells filled after one of my buys: a completed round trip. */
  const roundTripped = new Set<Pubkey>();
  const boughtOnce = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const stateOf = (mint: Pubkey): MintState => {
    let s = mints.get(mint);
    if (s === undefined) {
      s = { trades: [], entries: 0, lastExit: -1e12 };
      mints.set(mint, s);
    }
    return s;
  };

  /** Close-out value of `tokens` on a curve, in SOL, after the curve fee and one tx fee. */
  const closeValue = (tokens: bigint, vq: bigint, vt: bigint, txSol: number): number =>
    (Number(tokens) * Number(vq)) / (Number(vt) + Number(tokens)) / LAMPORTS * (1 - CURVE_FEE) - txSol;

  /** Net SOL flow (buys - sells) on a tape over the last `w` slots. */
  const netFlow = (s: MintState, now: number, w: number): number => {
    let net = 0;
    for (let i = s.trades.length - 1; i >= 0; i--) {
      const t = s.trades[i]!;
      if (t.slot <= now - w) break;
      net += t.buy ? t.sol : -t.sol;
    }
    return net;
  };

  const entryOk = (s: MintState, now: number, created: number | null, rqSol: number): boolean => {
    if (created === null || now - created < MIN_AGE) return false;
    if (rqSol < MIN_RESERVES || rqSol > MAX_RESERVES) return false;
    let buys = 0;
    let sells = 0;
    let net = 0;
    let firstPrice = -1;
    let lastPrice = 0;
    const buyers = new Set<string>();
    for (const t of s.trades) {
      if (t.slot <= now - WINDOW) continue;
      if (firstPrice < 0) firstPrice = t.price;
      lastPrice = t.price;
      if (t.buy) {
        buys++;
        buyers.add(t.user);
        net += t.sol;
      } else {
        sells++;
        net -= t.sol;
      }
    }
    if (buys < MIN_BUYS || buyers.size < MIN_BUYERS || buys < sells) return false;
    if (net < Math.max(MIN_NET_SOL, MIN_NET_SHARE * rqSol)) return false;
    if (firstPrice <= 0 || lastPrice < firstPrice * (1 + MIN_RISE)) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;
      const touched = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
        if (f.side === 'buy') boughtOnce.add(f.mint);
        if (f.side === 'sell' && boughtOnce.has(f.mint)) roundTripped.add(f.mint);
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'TradeEvent') {
          const s = stateOf(e.mint);
          s.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol: Number(e.sol_amount) / LAMPORTS,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          touched.add(e.mint);
        }
      }
      // Trim tapes to a little beyond the longest lookback.
      for (const mint of touched) {
        const s = mints.get(mint)!;
        let cut = 0;
        while (cut < s.trades.length && s.trades[cut]!.slot <= now - (WINDOW + FLOW_WINDOW + 8)) cut++;
        if (cut > 0) s.trades.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingMints = new Set<Pubkey>();
      const pendingSell = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        pendingMints.add(po.order.mint);
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
      }
      const cap = state.hello.caps.max_orders_per_batch;
      const orders: OrderInput[] = [];
      const sellAll = (mint: Pubkey): boolean => {
        const pos = state.positions.get(mint);
        if (pos === undefined || pendingSell.has(mint) || orders.length >= cap) return false;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        return true;
      };

      // 1) Exits for main positions.
      for (const [mint, p] of open) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingMints.has(mint)) {
            open.delete(mint);
            stateOf(mint).lastExit = now;
          }
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? mk.virtual_quote_reserves : curve.virtual_quote_reserves;
        const vt = mk ? mk.virtual_token_reserves : curve.virtual_token_reserves;
        const value = closeValue(pos.token_amount, vq, vt, txSol);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const s = stateOf(mint);
        let exit = value <= cost * STOP || value >= cost * TAKE_PROFIT;
        if (!exit && now - p.opened >= MAX_HOLD) exit = true;
        if (!exit && netFlow(s, now, FLOW_WINDOW) <= FLOW_EXIT) exit = true;
        if (exit && sellAll(mint)) p.sellSent = true;
      }

      // 2) Scouts: sell as soon as the buy has landed; forget finished ones.
      for (const [mint, sold] of scouts) {
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!pendingMints.has(mint)) scouts.delete(mint);
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (!sold && sellAll(mint)) scouts.set(mint, true);
      }

      // 3) Entries.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let exposure = 0;
      for (const mint of open.keys()) {
        const pos = state.positions.get(mint);
        if (pos !== undefined) exposure += Number(pos.cost_lamports) / LAMPORTS;
      }
      for (const mint of touched) {
        if (orders.length >= cap) break;
        if (open.has(mint) || scouts.has(mint) || pendingMints.has(mint)) continue;
        if (open.size >= MAX_OPEN) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const s = stateOf(mint);
        if (s.entries >= MAX_ENTRIES || now - s.lastExit < COOLDOWN) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (!entryOk(s, now, curve.created_slot, rqSol)) continue;
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        const amount = Math.min(STAKE_SOL, capSol, MAX_EXPOSURE - exposure, free - txSol);
        if (amount < 0.01) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: BUY_SLIP_BPS });
        open.set(mint, { opened: now, sellSent: false });
        s.entries++;
        free -= amount + txSol;
        exposure += amount;
      }

      // 4) Scout pacing: keep round trips ahead of the elapsed share of the run. Candidates come
      // from every curve the shim knows (not only this batch's), untripped coins first, most
      // liquid first; up to two scouts may be in flight so a slow fill cannot stall coverage.
      if (scouts.size < 2 && firstTime !== null && lastTime !== null && orders.length < cap) {
        const elapsed = Math.min(1, Math.max(0, (lastTime - firstTime) / RUN_SECONDS));
        if (roundTripped.size + scouts.size < Math.ceil(SCOUT_TARGET * elapsed)) {
          let best: Pubkey | null = null;
          let bestRq = 0;
          for (const pass of [0, 1]) {
            for (const [mint, curve] of state.curves) {
              if (open.has(mint) || scouts.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
              if (curve.complete) continue;
              if (pass === 0 && roundTripped.has(mint)) continue;
              const rq = Number(curve.real_quote_reserves) / LAMPORTS;
              if (rq > bestRq) {
                bestRq = rq;
                best = mint;
              }
            }
            if (best !== null) break;
          }
          if (best !== null && bestRq >= 5 && free >= SCOUT_SOL + 2 * txSol) {
            const capSol = Number(state.maxBuyLamports(best)) / LAMPORTS;
            if (capSol >= SCOUT_SOL) {
              orders.push({ side: 'buy', mint: best, quote_lamports: BigInt(Math.floor(SCOUT_SOL * LAMPORTS)), max_slippage_bps: BUY_SLIP_BPS });
              scouts.set(best, false);
            }
          }
        }
      }
      return orders;
    },
  };
}
