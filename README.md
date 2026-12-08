# SteadyFlow Pump Paper Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/madinzgod/steadyflow-pump-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/madinzgod/steadyflow-pump-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

Entry for make.fun's "Pump.fun 6H Paper Bot Sprint" bounty: a deterministic paper-trading bot for the `pumpfun-replay` harness. `main.ts` runs the strategy in `strategy.ts` on the kit's vendored SDK (`vendor/makefun-bot.ts`). The strategy trades only rare, extreme inflow breakouts on mature curves with a small fixed stake and fast exits, and runs tiny scout round trips on a block-time pace to keep the coverage bar (round trips of at least 0.01 SOL on at least 20 coins) met however quiet the main signal is.
