---
name: implement-game-rule
description: Implement or change a Reactor Rescue gameplay rule with deterministic server-side validation, shared human and bot action handling, and automated tests.
---

# Implement a game rule

In Claude Code, invoke `/implement-game-rule ISSUE_NUMBER`. In Codex, ask `Use the implement-game-rule skill for issue #ISSUE_NUMBER`. Substitute the number of the authorized gameplay issue.

## Establish the rule contract

1. Read [CLAUDE.md](../../../CLAUDE.md) and use [start-issue](../start-issue/SKILL.md) to start or resume the authorized issue. Read its **Goal** and **Done when** checklist. Map each criterion to an observable behavior and resolve ambiguities that affect gameplay before implementing them.
2. Inspect the current branch before selecting an implementation point. The repository baseline has a React landing page in `client/src/`, an HTTP health endpoint and its tests in `server/src/`, and shared health definitions in `shared/src/`. Game state, multiplayer transport, and bots are planned at that baseline. Locate any gameplay code introduced since then, including state ownership, action dispatch, and terminal conditions. Reuse established paths and add only the pieces required by the issue.
3. Define the accepted action shape and value ranges, which actor can act, the required game phase or turn, and relevant resource and target constraints. Specify the transition from the current authoritative state, including resource costs, event order, and applicable win or loss evaluation. Define the successful result and the rejection result, including which state and effects must remain unchanged. Derive actor identity and current state on the server. Treat submitted actions as untrusted intent.

## Test the contract and implement the transition

4. Write focused Vitest tests for the new behavior. Check the exact accepted state and result, lower and upper boundaries, malformed or out-of-range inputs, violated preconditions, and applicable win or loss thresholds. Test just below and at any terminal threshold, and include actions after the game ends if relevant. For rejected actions, compare against an independent snapshot of the prior state and assert that no success effects were emitted. Confirm the new tests detect missing or incorrect behavior.
5. Keep the rule deterministic and testable in `server/src/`. Given the same state, action, and explicit inputs, it should produce the same result. Validate before applying changes and commit the accepted transition as a unit. Evaluate preconditions against the current state at the point of application when actions may overlap. Prevent rejected actions from consuming resources, advancing turns, or partially changing nested state. Keep transport and rendering outside the transition where practical. Pass any necessary clock or random input explicitly and use fixed values in tests. Avoid sleeps, wall-clock assertions, and unnecessary dependencies.
6. Route human and bot intents through the same server-side validation and transition path. Clients may submit intents and render server results. Never accept client-authoritative state or let bots mutate game state directly. Where both entry points exist, exercise both with equivalent fixtures and verify equivalent outcomes for accepted and rejected actions. If an entry point is still planned, document that limitation and keep the rule usable by the future caller.

## Validate and hand off

7. Run `npm test -- TEST_FILE` with the actual rule test path and exercise affected integration tests. Then run `npm run check` and `npm run build`. Update affected documentation for behavior, action contracts, or gameplay examples. Record actual results and any outstanding criteria.
8. Use [prepare-pr](../prepare-pr/SKILL.md) with the same issue number. Include evidence for each criterion and known limitations. Hand off at QA after required checks pass and stop for human review.

## Example of a future reactor cooling action

Suppose a future issue defines a cooling action that spends one coolant charge and reduces heat by two units with a floor of zero. Treat those values as illustrative. Confirm actual values and victory or defeat rules in the future issue.

- The active player submits a cooling intent. The server confirms the match is ongoing, the actor is eligible, the reactor can be cooled, and coolant is available. A bot submits the same intent through the same handler.
- With heat at three and one charge, the accepted transition produces heat one and zero charges. With heat at one, it produces heat zero and spends one charge. An attempt with zero charges, an ineligible actor, or an ended match returns a rejection and preserves heat, charges, turn, and outcome.
- If the future issue defines zero heat as a win, test that cooling from heat three leaves the match active and cooling from heat two records a win. Use fixed state fixtures. Cover loss boundaries only when the approved rule defines how cooling interacts with them.
