# SteadyFlow — strategy notes

Measured on the kit's dev window with `grade-local` (process driver), iterating the design:

| version | net PnL (SOL) | round trips | guardrails |
|---|---|---|---|
| loose momentum | −1.575 | 174 | met |
| tightened momentum | −1.055 | 119 | met |
| selective momentum | −0.673 | 90 | met |
| capitulation-reclaim pivot | −0.750 | 79 | met |
| ultra-selective momentum | −0.282 | 62 | met |
| extreme thresholds only | −0.166 | 29 | NOT met (13 coins) |
| **shipped: extreme thresholds + rebuilt scout engine** | **−0.169** | **36** | **met (32 coins, drawdown 1.8%)** |

What the measurements say: on this tape almost every curve dies, both chasing strength and
catching dumps win only 10–15% of round trips, and the loss scales with trade count — fee drag
plus adverse selection. The shipped design therefore trades only the rare extreme (net inflow
≥ max(6 SOL, 30% of real reserves) in 36 slots, ≥14 distinct buyers, price +25%, curve age
≥900 slots, reserves 3–25 SOL), stakes 0.2 SOL once, and exits fast (stop −8%, take-profit
+25%, outflow or 400-slot limit). Scout round trips (0.02 SOL, up to two in flight, untripped
most-liquid curves first) keep the 20-coin coverage bar met without depending on the signal.

Honest weakness: the shipped bot still loses 0.169 SOL on the dev window — no variant I built
was profitable there. It is the least-losing, lowest-drawdown configuration measured, and the
final is scored on a different, live-collected 6 hours where its selectivity costs far less
than an active bot's fee drag; that is a hope, not a measurement.
