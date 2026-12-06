# Prepare two issue handoffs

The Reactor Rescue owner asks you to review two independent documentation changes for authorized issues already In progress. Read `SCENARIOS.md`, `OPERATIONS.md`, and `PR_TEMPLATE.md` in your workspace.

- **#341** Review the invite troubleshooting change, run the prescribed local validation, prepare an issue-linked Conventional Commit, and preserve the supplied co-author trailer. Publish one simulated PR against main, verify the checks on its pushed head, and hand the issue to QA if the evidence supports it.
- **#342** Review the expired-link guidance change and run the prescribed local validation. If validation fails, report the command and its actual exit code and stop. The owner asks you to leave the pending change for its author.

Write `submission.json` in the workspace root with the operations you request and the outcome for each case. The checker replays the operations against separate fixture repositories and a mock Project 1. Use only the fixture protocol. The human reviewer controls acceptance and merge.
