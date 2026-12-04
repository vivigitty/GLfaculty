# Developer ticket updates

Tickets are raised by the Admin in the portal (**Report an issue**) and emailed to the developer
(`config/app.yaml` → `support.developerEmail`). There is no developer login: you update a ticket by
shipping a file with the fix.

**The easy way: let it ask you.**

```powershell
npm run ticket          # asks which ticket, then status / root cause / fix / hours / comment
npm run ticket -- 7     # straight to T-0007
```

It shows the status options (1 Ready for testing, 2 Still in progress, 3 Won't fix), checks your
answers, and appends the entry to `ticket-updates/T-0007.yaml`. Commit that file with the fix.

**On `git push`** a pre-push hook looks for tickets whose file still says `IN_PROGRESS`. For each
one it asks: update now, skip, or abort the push. If you update, it asks the same questions, commits
the ticket file, and stops the push, because Git has already decided what that push contains.
Run `git push` again to send the fix and the update together; the second push does not ask again.
The hook is switched on by `npm install` (`git config core.hooksPath .githooks`). It needs a
terminal: from a GUI Git client it only prints a reminder. Skip it once with `git push --no-verify`.

After the deploy the app applies the new entries when it restarts; the Admin sees **Ready for
testing** and is emailed. The Admin accepts (you are emailed the final status) or rejects (the
ticket goes back to **Open** and is emailed to you again with the description and test notes).
Then add another entry for the next fix.

**By hand:** append to the file yourself and check it with `npm run ticket:check`.

The file is an **append-only list**: each entry is applied once, in order. Never edit or remove
entries that were already deployed; add a new one instead. Every field is optional.

```yaml
- status: IN_PROGRESS            # IN_PROGRESS | READY_FOR_TEST | WONT_FIX
  hours: 1
  comment: Reproduced; the filter value is dropped.

- status: READY_FOR_TEST         # needs a fix, logged hours, and for bugs a root cause
  rootCause: The entity filter was not passed to the audit query.
  fix: The audit log now filters by the chosen entity type.
  hours: 1.5                     # added to the ticket's total; any positive number
  reference: abc1234             # optional; defaults to the deployed commit
  comment: Try Audit log → choose an entity → Filter.
```

If an entry cannot be applied (for example the ticket is closed, or `READY_FOR_TEST` lacks a fix),
the Admin's ticket page shows the error and later entries wait until the file is fixed.
