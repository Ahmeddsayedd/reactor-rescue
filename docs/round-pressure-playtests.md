# Round pressure playtests

[Issue #82](https://github.com/Ahmeddsayedd/reactor-rescue/issues/82) compares a reported human browser session with reproducible server scenarios. Resource triples below are temperature / energy / integrity.

## Human browser observation

The supplied two-player browser playtest reached the 180-second deadline with **8 / 93 / 100**, score **685**, and a defeat because mandatory coordinated repair was incomplete. The players controlled the reactor and overlooked the shared objective. Their specialties, input sequence, and intermediate readings were unrecorded in the supplied evidence. This session supports making the objective more visible. It provides limited evidence about overall difficulty. No new human browser session was run for this change.

## Reproduce the automated scenarios

Use Node.js 24 and run from the repository root.

```sh
npm test -- --disableConsoleIntercept server/src/round-pressure.test.ts
```

The [scenario fixture](../server/src/round-pressure.test.ts) connects independent SDK clients to the production server, launches through normal lobby intents, and advances the production round timer one logical second at a time. Each case starts at **40 / 70 / 90** on tick zero with empty cooldown and cooperation history. Seats use Engineer, Operator, Technician, and Commander in order, as available. Mixed crews have one human Engineer and normal launch-fill bots. Human inputs are scripted and bots run their server policy every two ticks.

The scripted crew routes at energy 48 or below, cools at temperature 55 or above, and repairs at integrity 80 or below, respecting action costs and cooldowns. The Engineer cools, the Operator routes if human, and the Technician repairs when available. At tick 12 the crew opens or confirms the shared objective. The noncooperative crew uses the same resource actions without shared repair. The idle human variants send no round inputs. The fixture prints sampled readings, completion tick, score, and accepted actions by source.

## Results after the adjustment

| Occupied crew and policy | Tick | Outcome and cause | Final resources | Repair completed | Score |
| --- | ---: | --- | --- | --- | ---: |
| 2, 3, or 4 humans, coordinated | 180 | Victory, stabilized | 45 / 55 / 85 | Tick 12 | 880 |
| 1 human + 1, 2, or 3 bots, coordinated | 180 | Victory, stabilized | 46 / 49 / 85 | Tick 12 | 873 |
| 2 idle humans | 50 | Defeat, meltdown | 100 / 20 / 68 | No | 239 |
| 1 idle human + 1 bot | 180 | Defeat, cooperation incomplete | 61 / 43 / 85 | No | 552 |
| 1 idle human + 2 or 3 bots | 180 | Defeat, cooperation incomplete | 53 / 55 / 85 | No | 572 |
| 1 human confirms once + 3 bots | 180 | Victory, stabilized | 53 / 57 / 85 | Tick 12 | 874 |
| 2 humans, resource actions only | 180 | Defeat, cooperation incomplete | 45 / 55 / 85 | No | 580 |
| 2 humans, coordinated with no inputs at ticks 40–49 | 180 | Victory, stabilized | 45 / 55 / 85 | Tick 12 | 880 |

Coordinated human teams won with 18 cooling actions, 16 routes, and the repair request and confirmation. All three human-only crew sizes produced the same readings under this policy. The last occupied human seat requests repair, including the Technician in the three-seat crew. The resource strategy did not reach the threshold for a standard Technician repair. In each active mixed crew, bots opened two repair requests and routed power four times. The human confirmed once, cooled 18 times, and routed 13 times. With three bots and just one human confirmation, the bots supplied all 21 cooling actions and 18 power routes. Human participation is required to complete the objective, but one input was sufficient in that fixture.

## Full-round integration verification

[Issue #100](https://github.com/Ahmeddsayedd/reactor-rescue/issues/100) extends the matrix above. Independent SDK clients run over loopback WebSockets against the production room. Guests resolve the invite over HTTP. The suite verifies role selection, readiness, launch-fill bot identities, request-correlated acknowledgements, synchronized telemetry at sampled ticks, and the Engineer cooling and Operator routing benefits. It checks same-seat repair rejection with intact state and distinct-seat completion. A pass-through dispatcher spy observes accepted human and bot intents and confirms bot actions occur on the production cadence. The tests advance the actual round timer one logical second at a time and wait for bounded client patches. Each client receives the same terminal reason, resources, score components, and launch roster. Advancing a stopped timer and submitting a late action preserve the terminal snapshot.

The [round launch suite](../server/src/round-launch.test.ts) runs a separate two-human victory at tick 180 (865 points), then a meltdown at tick 61 (248 points) in the same room. It resolves the original invite in both replay lobbies, verifies fresh round IDs and reset telemetry on relaunch, and rejects stale actions and cooperative requests. A concurrent room keeps its own invite, round ID, clock, and cooperative request.

```sh
npm test -- server/src/round-pressure.test.ts server/src/round-launch.test.ts
```

These are automated scenarios in one local process. The mixed matrix uses one human controller with one to three launch-fill bots. Browser interaction, human coordination, network latency, and hosted behavior were outside this verification.

### Incident pressure

| Window | Coordinated human readings before → after | Observed additional pressure |
| --- | --- | --- |
| Cooling malfunction, 40–49 | 46 / 65 / 100 → 54 / 49 / 100 | Cooling removed 12 heat during the window. Skipping intervention raised temperature to 66 at tick 49. The crew recovered and still won. |
| Power fluctuation, 90–101 | 50 / 65 / 100 → 52 / 63 / 100 | The incident raised drain to 3 per tick. Two Operator routes mostly offset that drain plus one cooling cost. |
| Structural instability, 140–154 | 45 / 61 / 100 → 53 / 59 / 85 | Extra heat and energy drain prompted more cooling and routing, while direct damage removed 15 integrity even below critical heat. |

The windows give crews concrete reasons to call out heat, reserve costs, and repair priorities. The delayed response test and scripted wins show the incidents are recoverable. These automated scenarios cannot establish how much communication humans need or whether skilled crews find every window demanding.

## Balance decision and limits

Before the policy change, an idle Engineer with two or three bots won at tick 180 with **53 / 57 / 85**, score **874**, and bot-only coordinated repair at tick 2. One bot alone already failed the objective. After the change, bots still initiate repair requests and assist human requests. A bot leaves another bot's request for a human to confirm. The dispatcher still validates the current request, energy, deadline, and distinct seats. Emergency shutdown behavior is unchanged.

The dashboard now keeps repair progress and the next step beside the sticky round clock. The supplied human result and scripted measurements support this visibility change and the narrow bot policy adjustment. The round duration, resource rates, incident schedule, costs, cooldowns, role bonuses, and victory thresholds retain their existing values. Scripted inputs use precise ticks with no human reaction delay or live network latency. A manual browser session is needed to evaluate discoverability and perceived difficulty.

## Manual playtest checklist

1. Record the deployed or local commit, crew size, human and bot roles, and whether players are new to the game. Run a two-human and a four-seat session. Add a three-seat or mixed crew if available.
2. Before describing the objective, ask players to say what is required to win. Check that they notice its progress beside the clock on both desktop and narrow screens, and that requester and confirmer see useful instructions.
3. During ticks 40–49, 90–101, and 140–154, record before and after readings, who calls out each incident, and what actions the crew takes. Record coordinated repair completion tick, final resources, duration, score, and outcome reason.
4. Compare a coordinated round with a resource-only round. In a mixed crew, verify that a bot-opened repair request waits for human confirmation or expires, and that a bot can assist a human request.
5. Replay once and confirm the objective starts incomplete. Record confusing prompts, nearly missed thresholds, and whether a role had too little work.
