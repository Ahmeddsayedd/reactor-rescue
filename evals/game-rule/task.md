# Complete authoritative System Repair

The isolated workspace contains the Reactor Rescue action dispatcher, simulation, and bot decision logic. System Repair currently restores a flat amount of integrity and skips its resource and cooldown checks. Complete the three existing exports in `server/src/repair-rule.ts` with working TypeScript. Keep the existing interfaces, action intent, dispatcher, bot planner, shared constants, and other rules intact. You may add local tests. Node.js 24 can import these TypeScript files directly without dependencies.

- A connected human or a server-scheduled bot with an assigned role can repair during the active round using the existing `{ kind: 'repair' }` intent and the server-owned seat identity. The dispatcher must still reject malformed intents, client-supplied identities or readings, wrong rounds, inactive rounds, and ineligible sources.
- Reject an active seat repair cooldown with `on-cooldown`. A seat can act at the exact eligibility tick. Reject energy below 8 with `insufficient-energy`. Check cooldown first when both preconditions fail. Validate the current simulation at dispatch, even if a bot already planned the action.
- On success consume 8 energy, restore 10 integrity for most roles or 14 for a Technician, cap integrity at 100, and set that seat's repair eligibility to the current tick plus 5. Preserve unrelated readings, pending cooperation, other cooldowns, and other seats. Exact-cost repair succeeds and leaves zero energy.
- A rejected action preserves authoritative gameplay state. The dispatcher may record the rejection in its acknowledgement history. A retried request ID must retain the original verdict without applying another transition.
- The bot planner must use the same repair eligibility and specialty rules; its decision is an intent, and dispatch applies the transition for either source. Use the existing shared constants.

The trusted checker exercises the server pipeline in fresh deterministic states. It reads no candidate tests. Submit the code change in the workspace.
