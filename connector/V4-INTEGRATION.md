# v4.0.0 direct ledger — connector integration (release blocked until verified)

Existing Firebase: money-app-54e0d. Existing connector: chatgpt-ledger-connector.valiantbun4.chatgpt.site. Do not create a new app or expose credentials.

## Implemented foundation
v4-edit-core.cjs is a pure planner and readback verifier for exact metadata/date edits. It is not a deployed endpoint. It takes the authoritative monthly record map and validated account IDs.

## Backend integration
- Resolve owner exclusively from authenticated existing connector binding. Never accept an arbitrary owner from the request.
- Preserve existing account/category validation, approval binding, request signature and expiry, idempotency and access boundaries. Never broaden anonymous Firestore rules. Use an authorized server-side Firebase identity only, scoped to the bound owner's records; if unavailable stop.
- Read users/{owner}/mon/{YYYY-MM} (r maps IDs to JSON strings) and account metadata. Revalidate approval and exact target inside a Firestore transaction. Use v4-edit-core.cjs to plan.
- Transactionally write only r.<recordId> using FieldPath; for cross-month moves write tombstone to source and updated record to destination. Check destination for conflicting active IDs before writing. Preserve all other fields and rows. Write a durable operation receipt keyed by idempotency ID, with request hash and committed record version, in the same transaction. On replay verify hash and reuse receipt, never execute twice.
- Coordinate with the legacy inbox: do not submit both direct and queued commands for the same operation. Reconcile pending/review commands before retrying. Preserve existing Claude inbox processing. Never replay an ambiguous legacy write.
- After commit, read from server (not cache) and verify the specific record and tombstone via verifyEdit. Return applied only when verified; otherwise return committed_unverified or conflict, not a success claim. For concurrent later edits report conflict rather than overwrite.
- Add direct authenticated read/search, single and split create, transfer and other operations incrementally using existing record encoding and balance/stock rules. Use deterministic IDs, transactional receipts, validation and readback for each; no unsupported fallback that depends on App opening. Keep search limits 5 results / 3 searches.
- The existing connector tools must return status, reference, verified boolean and reason. queued/validated/pending are not completed. Retry only safe transient errors within bounded execution; check receipt first. No claims of unattended monitoring unless a real scheduler is configured.

## Release gate
Do not bump production app version until the existing connector is deployed and tests confirm closed-App create, edit, search and readback. Test duplicate idempotency, conflicting payload, cross-month tombstones, group item merchant clear, blank-name receivable, ambiguous matches, offline-client reconciliation, account isolation and Claude compatibility. Use synthetic data or emulator; never write production test transactions. Then bump APP_VER and sw.js cache to v4.0.0, deploy and verify. Reconcile existing FIN and NT$355 requests against actual records, not by blindly resubmitting.
