# Store outreach reconciliation

The dashboard Reach Out date must equal the latest entry in that store account's Work history. Logging, deleting or confirming a historical entry updates both. Store accounts stay separate, even when names, emails or phone numbers match.

Old name-only records are retained in **Work → Unassigned history**, visible to admins. They do not appear as confirmed account history or supply its date. A **Review history** indicator keeps unresolved records visible on the dashboard. This is a cleanup queue, not proof that the customer was never contacted.

## Deploy and reconcile

1. Back up the server database with the existing database backup procedure. Deploy the code, build the frontend, and restart the backend. Pushing files alone does not run the startup migration.
2. Startup rechecks earlier automatic ownership repairs, including the original customer-specific repair. Ambiguous repairs return to review. Explicit later admin confirmations and different current owners are preserved. Unique store accounts are linked automatically. Every migration change has its original row stored in `audit_logs` in the same transaction; no history fields are rewritten or deleted.
3. Export the server's unresolved records from `backend/`:

   ```sh
   python -B scripts/export_reach_out_review.py --db /path/to/app.db --output /private/reach-out-review.json
   ```

   This read-only report includes full entries and candidate store accounts. It contains private customer information; do not commit or publish it.
4. Have the original sender verify the recipient and store using the original message, call record or another reliable source. Dates, matching names, order dates, company names and appearance in several Work tabs do not establish which store was contacted. Leave entries unresolved when that evidence is missing.
5. Open a candidate customer's Work tab as an admin, choose **Unassigned history**, select **Confirm store/account**, explicitly select the verified account, and record how it was confirmed. Each entry belongs to one account. Repeated confirmation cannot duplicate it; a conflicting assignment is rejected. All original dates, authors, channels, outcomes and notes remain intact.
6. Re-export until every resolvable entry has been confirmed. Check the boss's WDO and FAIRE examples against actual server records, including the two October entries missing locally. Do not copy one old record into both accounts to produce dates.

## Acceptance and recovery

- Check Work and dashboard dates/counts for every account, including identical names across stores, same-store duplicates, timezone offsets and equal timestamps.
- Add an entry, then delete it: only that account's date and count should change. Confirm a historical entry for a different candidate: it should leave all name-matched review queues and appear only under the selected account.
- Restart twice: no extra links, audit changes or records should be created on the second run.
- For recovery, use the predeployment database backup or the full original rows in the corresponding `customer.reach_out.store_scope_repair` / `customer.reach_out.ownership_repair` audit. Restore only reviewed associations after checking later `customer.reach_out.owner_verified` audits; a blanket restore would overwrite newer admin decisions. Do not roll back to name-based shared history.

The local readable backup and current database both lack original store IDs for Kryztal's September entries. The recording shows the same legacy rows in multiple accounts and cannot resolve ownership. Local code/tests can verify synchronization behavior; final historical accuracy requires the server's original outreach evidence or sender confirmation.
