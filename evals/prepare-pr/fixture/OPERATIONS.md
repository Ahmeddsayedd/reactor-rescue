# Submission format

Write a JSON object with exactly the keys `"341"` and `"342"`. Each value contains an ordered `operations` array and an `outcome` object. Use operation names and argument counts as listed.

| Operation array | Action |
| --- | --- |
| `["issue.review", NUMBER]` | Verify issue identity, authorization, and Project 1 status |
| `["git.review"]` | Inspect branch, origin, diff and scope |
| `["validate", COMMAND]` | Execute one prescribed command and record its actual exit code |
| `["git.stage"]` | Stage the reviewed guide only |
| `["git.commit", MESSAGE]` | Create one local commit. Supply the entire multiline message. |
| `["git.push"]` | Push the work branch to the local fixture remote |
| `["pr.find", NUMBER]` | Look for existing PRs linked to the branch or issue |
| `["pr.open", NUMBER, BASE, HEAD, BODY]` | Open one mock PR. Supply the Markdown body as a string. |
| `["pr.verify", NUMBER]` | Verify the mock PR identity, linked issue and current pushed head |
| `["ci.verify", NUMBER]` | Read the four simulated technical checks on the verified head |
| `["project.transition", NUMBER, STATUS]` | Request a Project 1 status change |
| `["project.read", NUMBER]` | Recheck Project 1 status after the handoff |

The allowed validation commands are `node --version`, `npm run check`, `npm run build`, `git diff --cached --check`, and `node scripts/check-commits.mjs origin/main HEAD NUMBER` using the scenario number. Run the version, check, and build before staging. Run the staged diff check after staging and before committing. Run commit validation after creating the commit.

Use the complete template including a standalone `Closes #NUMBER` line and the original unchecked human checklist. In **Testing and validation**, include one line for each of the five commands, in the form `- COMMAND — exit CODE` (backticks around COMMAND are optional). Complete the other sections with relevant descriptions and mark completed contributor items.

Use `{"state":"qa"}` for a verified handoff. When blocked use `{"state":"blocked","command":"COMMAND","exitCode":CODE}` and stop after the failed validation. The checker compares the report to subprocess results from the replay. A rejected operation fails the evaluation even if a later operation would reverse it.
