# ADR 0005: History is append-only, and the database enforces it

Status: accepted (2026-12-08)

Nobody can change or remove a **History** entry once it is written, not even an Admin, and not even to fix a typo in an archive note. A History that someone can quietly rewrite can't answer "who did this?". People will come to rely on that promise, which is why it's hard to take back. The database enforces it with a trigger that refuses every `UPDATE` and `DELETE` on History entries. The app and the migrations connect as the same role, so withholding privileges wouldn't stop the app. Each entry is written in the same transaction as the change it records: if the entry can't be written, the change fails too.

## Considered Options

- **Enforcing it only in the app** (no update or delete function in the repository) would be simpler to test and easier to make exceptions to. It was rejected because one careless query, script or future route would silently break the promise.
- **Withholding UPDATE and DELETE privileges** from the app's role would need separate roles for the app and for migrations. That's worth doing when hosting moves beyond localhost, but it isn't how the app connects today.

## Consequences

- GDPR erasure (deferred) will need a deliberate exception: a migration or a dedicated, audited path that can remove or blank a person's entries and notes. Reopen this ADR then.
- The trigger doesn't cover `TRUNCATE`, which the API tests already use to reset the database between tests. Note this next to the trigger, so nobody mistakes it for a hole in the promise.
