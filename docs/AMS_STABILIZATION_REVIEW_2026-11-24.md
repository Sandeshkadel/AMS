# AMS stabilization review and improvement plan

**Review date:** 2026-11-24
**Reviewed baseline:** `master` at `19f85efa363fbfecffbf6c4f03874be11056f4be` (merge PR #13, canonical hardening phases 1–5).
**Status:** Proposed backlog; no fixes or release approval implied.
**Scope:** Targeted, read-only GitHub source review; not an exhaustive audit or runtime certification. Reconcile with current code, Git, and tests before implementation. `docs/PROJECT_STATE.md` remains the project state; this document is a dated review and work proposal, not another live status file.

## Executive assessment

AMS is a capable single-company attendance product, but operational complexity has outgrown parts of its original architecture. Prioritize integrity, reproducibility, and operator safety over new features. Do not rewrite the application.

Preserve the device adapter boundary, raw device evidence, append-only attendance change history, per-device identity mapping, shared attendance calculation services, AD/BS calendar support, existing regression tests, and explicit distinction between AMS-local and physical-device actions.

The three non-negotiable product outcomes:
1. Never unintentionally damage original device enrollments or logs.
2. Never silently lose, duplicate, or miscalculate attendance evidence.
3. Produce explainable and reproducible attendance reports that HR can use for salary calculations.

## Findings and risks

**Evidence vocabulary:** VERIFIED = observed in inspected source, not necessarily reproduced; HYPOTHESIS = plausible failure requiring a test; RECOMMENDATION = proposed change; UNKNOWN = not established. P0 = data/safety release gate; P1 = high-priority correctness or operational risk; P2 = maintainability/UX. Priorities are provisional until reproduction and impact assessment.

| ID | Priority | Evidence and concern | Proposed outcome |
|---|---|---|---|
| DB-01 | P0 | VERIFIED: [database.js](../backend/src/config/database.js#L93-L178) serializes and writes the entire in-memory sql.js DB synchronously at committed writes. Autosave calls save without a transaction-depth guard or exception handling. A failure after in-memory COMMIT may be reported as a failed request even though its changes remain in memory. WAL pragma does not establish native disk-backed WAL behavior. | Reproduce disk/write failure, measure latency, verify recovery and single writer behavior; evaluate native SQLite. |
| DB-02 | P0 | VERIFIED: [database.js](../backend/src/config/database.js#L24-L50) recovers a missing primary from temp or backup and rotates a backup on save; this is not proof of integrity or a tested disaster recovery policy. HYPOTHESIS: interrupted writes, failed persistence, or two processes sharing a path can cause data loss or inconsistent acknowledgments. Earlier remote-use sql.js crash cause remains UNKNOWN. | Verified backups, restore drills, failure injection, integrity and FK checks, recovery policy, process ownership of DB. |
| DEV-01 | P0 hardware gate | VERIFIED: [deviceRosterWrite.js](../backend/src/services/device/deviceRosterWrite.js#L84-L119) uses SDK setUser for name edits; checks protected fields before write and identity/name after, not actual template retention. README and merge PR #13 explicitly leave real K40 safety unverified. | Recommend read-only physical roster by default pending supervised sacrificial hardware tests; discuss with owner because explicit Add/Edit was requested previously. Never restore physical delete, clear logs, reset, or implicit roster writes. |
| ATT-01 | P1 | VERIFIED: [attendancePeriodService.js](../backend/src/services/attendancePeriodService.js#L104-L108) and [attendanceRepository.js](../backend/src/repositories/attendanceRepository.js#L237-L249) filter current active employees. HYPOTHESIS: deactivation after employment causes past reports to omit relevant people. | Effective employment intervals, historical department/shift semantics as required; preserve former employee records. |
| ATT-02 | P1 | VERIFIED: [syncService.js](../backend/src/services/device/syncService.js#L289-L323) exact duplicate check includes overtime flag, near-duplicate query does not; near window uses local timestamp parsing and UTC serialization. | Define dedup semantics for regular/overtime, both arrival orders and device identity. Preserve rejected evidence. Test actual time-window behavior under different host timezones. |
| ATT-03 | P1 | VERIFIED: [attendancePeriodService.js](../backend/src/services/attendancePeriodService.js#L83-L87) and [attendanceDayService.js](../backend/src/services/attendanceDayService.js#L69-L74) read current settings; employee shift is resolved at calculation time (line 100). HYPOTHESIS: changing policies can alter historical reports. | Reproducible finalization with explicit period, approved calculation/policy version, inputs and export metadata; discuss rules before schema change. |
| ATT-04 | P1 | VERIFIED: [attendanceController.js](../backend/src/controllers/attendanceController.js#L405-L439) deletes a local record with audit in a transaction, then awaits derived resync after commit. HYPOTHESIS: resync failure may return 500 after deletion already succeeded; concurrent corrections may conflict. | Define transaction/derived-state failure semantics, idempotency, optimistic conflict detection, and correction history. |
| SEC-01 | P1 | VERIFIED: [auth.js](../backend/src/middlewares/auth.js#L71-L80) intentionally grants equal access to authenticated users; [server.js](../backend/src/server.js#L102-L104) protects business routes with authentication and origin checks. No RBAC was a prior explicit decision. | Revisit only if remote/multiple operators need differentiated access; minimally distinguish report viewer, attendance operator and administrator. Hardware writes separately restricted. Do not introduce broad RBAC without approval. |
| OPS-01 | P1 | VERIFIED: direct device, office bridge, Cloudflare browser access and desktop cloud relay coexist. README notes local installations do not automatically share a DB. Prior documentation records unresolved cross-installation identity issues. | Choose an authoritative attendance installation and document ownership, offline imports, retry and reconciliation. Favor one office instance plus secured browser access for current needs; keep other modes supported or explicitly experimental. |
| MAINT-01 | P2 | VERIFIED: Attendance.jsx (~1712 lines), syncService.js (~1021), attendanceController.js (~596) and PROJECT_STATE.md (~3349) are large. Size alone is not a defect. | Extract cohesive workflows and pure domain logic where tests protect behavior; compact current status and preserve historical audits. Avoid framework rewrite or speculative abstractions. |
| UX-01 | P2 | RECOMMENDATION based on navigation and source; no live visual audit. | Organize work around exceptions, completeness, sync freshness, corrections and payroll readiness; clear labels for local vs hardware operations; accessibility and responsive acceptance. |

Additional notes: raw device events have a unique ingest key and attendance audit has DB immutability triggers ([migrations.js](../backend/src/services/migrations.js#L67-L165)). Preserve those safeguards; do not claim that SQLite triggers protect against a privileged file owner. Ambiguous punch sequences are flagged rather than inventing missing punches ([punchSession.js](../backend/src/services/punchSession.js#L19-L55)). Do not undo that principle.

## Proposed target architecture (decision pending)

For one office: local and remote browser clients -> authenticated AMS office backend (remote access through secured tunnel) -> one authoritative persistent DB and office LAN K40. Separate backups and read-only raw evidence from editable attendance projections. The office instance must remain available for remote access; a tunnel alone is not authorization or uptime.

Prefer evaluating native SQLite (e.g. better-sqlite3) for desktop/single-instance office use. PostgreSQL is an option if a centralized multi-user hosted service genuinely becomes necessary. sql.js remains a viable current implementation while hardening/evaluating alternatives. No migration decision yet. Native dependencies, Electron packaging, Node 22, Windows/Ubuntu builds, transaction behavior, migration and rollback are acceptance gates. Do not change the live database as an experiment.

## Phased backlog

All items initially open. These are proposed investigation and implementation phases, not claims that work has been completed. Each phase requires scoped authorization, baseline reproduction when possible, and evidence of passing/failed/unrun checks. No production deployment or live hardware mutations without separate approval.

### Phase 1 — Data protection and persistence (P0)
- [ ] DB-02: inventory installations, DB ownership and actual versions; preserve existing independent DBs and backups without exposing employee data.
- [ ] DB-02: test a documented backup and restore procedure using disposable copies; checksum and run SQLite integrity/foreign_key checks; verify attendance, mapping and audit counts.
- [ ] DB-01: reproduce previous crash if logs can establish it; inject disk full/permission/rename failures, termination during persistence, and overlapping writer scenarios in isolation.
- [ ] DB-01: measure write latency and database export overhead; harden current wrapper only where justified; evaluate native SQLite via isolated prototype and packaging checks.

**Acceptance:** recoverable backups, no silent success on failed durable write, clear failure/recovery behavior, preserved data and known single-writer ownership. Migration requires a separate architecture decision.

### Phase 2 — Attendance correctness (P1)
- [ ] ATT-01: reproduce former employee omission in historical daily, monthly and Excel results; define effective employment dates and retention semantics.
- [ ] ATT-02: test near duplicates, regular vs overtime, out-of-order events, repeated imports, different devices and identical timestamps.
- [ ] ATT-02: specify device wall-clock vs UTC instant, organization date/timezone, conversions and calendar display; test Nepal/UTC hosts, day/month boundaries and AD/BS exports.
- [ ] ATT-03: verify policy changes, leave/sandwich, holidays, shifts, incomplete punches and cross-month reporting against fixed expected results.

**Acceptance:** same input and specified policy yield the same output in daily/monthly/export views; no unexplained missing employees or valid punches; raw evidence and reasons remain visible.

### Phase 3 — Operational safety (P0/P1)
- [ ] DEV-01: review all physical write entry points and agree on default write policy; no production K40 testing. Supervised sacrificial hardware test must demonstrate enrollment/PIN/card and other roster identities survive, not just mock SDK success or roster name re-read.
- [ ] ATT-04: test two operators correcting one record, duplicate requests, commit-success/resync-failure, and repair/retry behavior.
- [ ] SEC-01: revisit least-privilege decision with owner; if approved, enforce permissions at API and realtime boundaries with individual actor identities.
- [ ] OPS-01: run isolated real HTTP and browser/Electron action-by-action tests; cover local-only actions, disconnected devices, failures, cancellation and reconnection.

**Acceptance:** no accidental physical operations, attributable corrections, safe retries, no lost concurrent updates, authorization checks if approved; release remains blocked where real hardware acceptance is required and not completed.

### Phase 4 — Payroll confidence (P1)
- [ ] Define an exception queue for unmatched evidence, incomplete/ambiguous punches, corrections and stale synchronization.
- [ ] Design period review and finalization with minimal schema/UX changes; agree on reopening and amendment semantics before implementation.
- [ ] Preserve approved report inputs, effective policies, report version and actor/time metadata; compare regenerated results.
- [ ] Validate Excel exports against UI/calculation results, including former staff, AD/BS dates, holidays, sandwich and overtime. Open the file in the target Excel application.

**Acceptance:** authorized operator can explain every included/excluded day, review exceptions, approve a reproducible period, and export matching totals. AMS need not become a salary-calculation system.

### Phase 5 — Maintainability and UX (P2)
- [ ] Split Attendance.jsx by cohesive filters/query, table, correction and history workflows; preserve existing contracts and UI behavior.
- [ ] Split syncService.js only after profiling/trace review; preserve command isolation, dedup and transaction boundaries.
- [ ] Clarify deployment/transport support matrix, authoritative DB and actual operational requirements; do not remove needed paths without agreement.
- [ ] Improve exception-first dashboard and accessibility; measure task success, stale/error feedback and keyboard operation. Consolidate current PROJECT_STATE.md checkpoint and keep historical audit records.

**Acceptance:** simpler change paths with regression checks, no broken supported workflows, clear current documentation and verified responsive UX.

## Verification matrix

| Test level | Evidence needed |
|---|---|
| Static/source | Trace route, controller, services, repository, DB writes and callers; check migrations and security boundaries. |
| Unit/domain | Deterministic expected attendance, punch pairing, dedup, calendar, policy and export fixtures. |
| Real DB/API | Disposable SQLite copies, authenticated HTTP integration, concurrent edits, import/retry, crash and restore failure injection. |
| Browser/Electron | Playwright or equivalent for actual controls, feedback, stale state, keyboard/focus and installed Windows/Ubuntu paths. |
| Hardware | Isolated/sacrificial backed-up device and enrollment only, explicitly approved and supervised; preserve credentials and all identities. |
| Release | CI plus actual platform build and installed-version acceptance; known DB migration/rollback and backup restore. |

Existing safe starting points: inspect `package.json`, `.github/workflows/ci.yml`, `scripts/run-isolated-ams-api-tests.mjs`, `scripts/verify-safety-release.ps1`, `backend/test/databaseLifecycle.test.js`, `backend/test/attendanceDomainConsistency.test.js`, and `backend/test/deviceRosterWrite.test.js`. Confirm isolation and current Node requirements before executing. Do not assume prior pass counts apply to this baseline.

## Decisions requiring owner approval

- Native SQLite migration vs hardening sql.js; no direct production migration.
- Default hardware roster write policy; prior explicit Add/Edit request must be respected.
- Whether to introduce simple role separation; previous no-RBAC decision is not automatically superseded.
- Historical attendance finalization, amendments and policy versions; no unapproved schema/API changes.
- Which deployment models are actively supported vs experimental; no removals without review.

## Review limitations and next action

The review inspected selected files and repository structure on the stated master revision. It did not run tests, reproduce the sql.js crash, inspect local Git/worktree, inspect real databases, validate current deployment, conduct a live UI audit, or contact the K40. Source findings should be reproduced on disposable data before fixes. No historical audit or prior test pass is represented as current runtime proof.

Start with Phase 1: establish current deployment/DB ownership and verified backups, reproduce persistence failure safely, then decide on persistence architecture. Keep changes scoped, reversible and isolated. At each meaningful milestone update the existing PROJECT_STATE.md with branch/HEAD, decisions, verification, remaining risks and next phase.
