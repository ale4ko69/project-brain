# Researcher and sources

The working demonstration contains a manually indexed, approved repository snapshot. Administrators can inspect sources, manage display names and scope, and register a pending source. Pending metadata does not start a fetch or scanner, and does not replace the active index. The deterministic FTS/vector/graph index is distinct from AI-generated research.

The Researcher uses independent role settings and a bounded budget. A limited manually authorized analysis path exists; background scanning is disabled. Planned work includes Git and document-folder onboarding, explicit ref selection, verified source access, incremental changed/deleted/renamed-file indexing, durable scheduling/queues and cycle tracking, transactional publish and rollback. Structured Wiki page generation and separate indexing/quality analysis are planned, not live.

**Verified source loader:** the shared internal loader accepts only an explicitly approved local Git checkout, stable source ID, full commit and origin policy (or an explicit local-only approval). It uses the committed file objects rather than reading ignored/untracked file contents, validates a clean checkout, filters paths and credential patterns, and rejects incomplete or over-budget scans. This content filter is not a substitute for review or a comprehensive secret scanner. The hosted demonstration still requires its fixed approved origin and source ID. The generic loader does not by itself provide source registration, multi-source UI, arbitrary folder ingestion, or a self-hosted installer.

## Self-hosted manual Researcher jobs (runtime foundation)

The original hosted manual Researcher/enrichment implementation is a separate
Fabric-specific path. The local workspace now has a generic bounded internal
`createLocalResearcher({db, auth, knowledge, source, workloads, sourceAllowed})`
runtime for the current approved indexed source, not an automatic scanner or
a scheduled paid workload. It is intended to run only inside the exclusively
locked standalone workspace. No code executes on the source checkout.

The trusted caller supplies the private workspace SQLite database, exact
approved source descriptor and indexed knowledge, the local owner auth
adapter and existing independent local workload settings. The server-owned
sourceAllowed callback must return true for the live verified owner and this
exact source; false or unavailable fails closed. The public HTTP integration
must enforce the existing local socket, Host, Origin, password session and
CSRF rules, and construct authInput from the session cookie and CSRF header,
not a supplied identity. The runner requires a password-authenticated owner,
not an OTP or temporary bootstrap session.

Internal operations:

- enqueue(authInput, {path, ref, approved:true}): validate the exact indexed
  file/revision and fingerprint, create a durable queued job. No provider
  configuration detection or call is triggered by enqueue.
- run(authInput, {id, approved:true, signal}): explicitly start one queued
  file job. The source revision must be current; one active job is permitted
  per workspace/source. Stages are validating, retrieving, analyzing,
  validating-result, and complete/failure/cancelled. The fixed report prompt
  requests a concise grounded note from a bounded excerpt, explicitly
  acknowledging omissions. The independent Researcher budget and durable
  workload ledger reserve and charge each attempt; no Chat credential,
  second provider, implicit retry or silent retrieval fallback.
- list(authInput) and get(authInput,id): bounded recent job/status projections
  without raw credential or provider error text.
- artifact(authInput,id): read the complete separately stored generated note
  only while the exact approved source revision and file fingerprint remain
  current. Notes are untrusted text, not HTML or instructions. The caller
  must render safely. These are not original source files or verified wiki
  facts; they are not automatically injected into source indexes/RAG.
- cancel(authInput,id): cancel a queued or running job; active work is aborted
  where possible, and its result cannot publish. A model attempt already
  dispatched may still be charged.
- recoverInterrupted(authInput,{previousWorkerStopped:true}): explicit
  recovery only after the operator confirms the previous worker stopped
  and the caller holds the exclusive workspace lock. Marks durable running
  jobs interrupted; no automatic resend or replay. Already queued items
  remain queued and must be explicitly started, cancelled or reviewed.

Jobs and notes persist in separate private SQLite tables. Successful note
insertion and job completion are one transaction, leaving original wiki/FTS,
graph and vector snapshots untouched. The existing ledger accounts for
provider attempts independently and can recover proven dead-process
reservations; if note persistence fails after provider completion, the
attempt remains charged. There is no partial note on quota, failed provider,
invalid citation, source change, credential/model update, cancellation or
authorization revocation. Queue admission is bounded to 20 pending jobs and
1,000 total jobs per workspace/source, with 100 recent visible; later
retention/archival and persistent multi-worker scheduling require explicit
design.

This foundation has been tested against real synthetic local Git snapshots,
SQLite storage, owner password sessions, and mocked external provider
responses. No actual model was called. Durable multi-file batches, scheduling, pause/resume, historical-revision
artifact export, and integration with a separate validated research wiki
remain follow-up work. The hosted demo behavior is unchanged.

### Local Researcher page

In the standalone workspace, sign in with the durable owner password and open
Researcher from the existing navigation. Configure its own model/provider,
credential reference and budget in Project Settings. Availability only
means the local configuration, approved source and credential are ready; it
does not perform a remote verification or paid model call.

The page lists the exact approved indexed snapshot paths and allows filtering
the file chooser. Queue selected file creates a durable job with no model
dispatch. Check the explicit cost acknowledgement and select Run on an
individual queued job. While the request is in progress the page polls
status without model calls; the current stage is displayed and Cancel asks
the active runner to abort. Closing the in-flight HTTP request cancels it.
A dispatched request may still consume provider credits. The page shows
complete notes as text only, with buttons to view exact indexed source
citations. A note becomes unavailable if its approved source revision or
fingerprint changes.

Interrupted recovery requires explicit confirmation that the previous worker
has stopped, within the locked local runtime. It marks old running jobs
interrupted without replay or model calls; a live worker cannot be marked
interrupted. Queued jobs are never automatically started on restart.

The password-only local routes, all POST with CSRF, are
/local/researcher/status, /enqueue, /run, /cancel, /note and /recover
(under the same prefix). The browser obtains the actual source/ref/path list
from status; enqueue rejects paths not in that snapshot and the job runner
again checks the indexed file. No arbitrary filesystem path or hosted
authentication is accepted. The hosted demo remains unchanged.

Test evidence: actual standalone HTTP with synthetic Git files, private
SQLite, durable password, separate Chat/Researcher configurations, mocked
Researcher responses and restart. No actual external model, paid workload,
automatic schedule or source mutation was used.

## Optional durable Researcher scheduling foundation

The local manual Researcher page remains manual. No timer, automatic worker
or outward model dispatch is started by this module. The independent
`standalone/local-research-schedule.js` primitive is disabled by default
and is designed for a later explicitly enabled, exclusively locked local
workspace worker.

A durable password-authenticated owner explicitly approves one schedule for
one exact approved indexed file and current source revision, with an interval
of 60–10,080 minutes and 1–100 finite occurrences, at most 90 days total.
Approval validates the current Researcher-only configured provider, model,
credential availability, version and request/token limits. It binds the
owner credential generation, exact source/file fingerprint and workload
configuration to the approval. No model calls are made on approval, save,
restart, inspection or by this primitive itself. Duplicate active schedules
for the same file/revision are rejected; queue admission is bounded.

The internal API creates schedules through
approve(authInput,{approved:true,path,ref,intervalMinutes,maxOccurrences}),
lists durable schedule/occurrence state, and pauses a versioned schedule
through pause(authInput,{id,version}). A paused or blocked schedule is not
implicitly resumed: the owner must explicitly approve a fresh schedule.
Password reset/change, owner mailbox rebinding, source/ref/fingerprint
change, workload revision/provider/model/budget change or absent credential
blocks a due schedule rather than falling back or using another model.
A schedule can outlive the original password session, but never its bound
owner generation. The raw owner generation, credentials and internal
proofs are never returned in list projections.

The trusted future worker must explicitly construct the service with
exclusiveRuntime:true, workerEnabled:true and a typed execute callback.
tick() processes at most one due occurrence. It checks the independent
Researcher ledger and configured allowance before claiming; exhausted quota
skips that occurrence. A due slot more than five minutes overdue is recorded
as missed, including the number of elapsed slots; there is no burst
catch-up on restart. Skipped and attempted occurrences consume the finite
schedule allowance, so no unbounded retry schedule develops.

A claim is stored durably with a unique schedule/occurrence key before the
dispatcher runs. The callback receives only a fixed approved source/ref/path,
evidence fingerprint, schedule/occurrence ID, current Researcher model
identity and an internal prepared Researcher adapter. It must reserve its own
actual request/token quota in the existing persistent Researcher ledger, use
the provided authorize callback before dispatch and immediately before the
atomic note commit, and honor the abort signal. The scheduler's preliminary
budget check is not a reservation. Scheduled jobs must eventually invoke the
real independent Researcher runner; the callback is not a generic execution
or arbitrary prompt facility. The schedule primitive never calls the paid
adapter directly and does not publish notes.

If a process dies after a durable claim, the scheduler reports recovery
required; it will not replay the uncertain occurrence or dispatch another
until a password owner explicitly confirms the previous worker stopped
under the exclusive runtime lock. Recovery marks the claim interrupted and
pauses that schedule. Concurrent ticks are blocked, and pausing revokes
the in-flight authorization and aborts the callback where possible. A
provider attempt already dispatched may still be charged.

Tests exercise real synthetic Git snapshots, SQLite restart persistence,
password sessions, separate configured workload identities, actual ledger
quota checks and the typed synthetic callback. No real or mocked external
model requests are made in this scheduler slice. Actual scheduled
Researcher runner/ledger dispatch integration, durable worker lifecycle,
UI controls, explicit enablement, and real browser acceptance are separate
follow-up work. Hosted demonstration behavior remains unchanged.

### Fixed scheduled Researcher runner integration

The trusted standalone integration entry point is
`createScheduledResearcherRuntime({db, auth, ownerDirectory, knowledge, source,
workloads, sourceAllowed, exclusiveRuntime:true, workerEnabled:false})`.
It constructs the manual Researcher management API and scheduling API over
the same private SQLite database. The default worker is disabled. There is
no arbitrary dispatcher parameter and no exposed scheduled execution method
on the returned manual Researcher object. The integration is not mounted in
standalone startup yet and has no timer or automatic restart execution.

When a future trusted runtime explicitly enables worker ticks and calls
schedules.tick(), the fixed internal dispatcher creates exactly one job linked
durably to the schedule occurrence. It confirms the persisted claim, bound
owner generation, current exact approved indexed file/ref/fingerprint,
Researcher provider/model/version and configured budget before dispatch and
before publication. It runs the same fixed prompt/evidence validation and
actual persistent Researcher ledger reservation/finalization as a manual job.
No Chat credential, implicit fallback or separate extra model request occurs.
Manual and scheduled jobs share the same Researcher request/token quota and
single active job limit.

A scheduled job cannot be started through the manual Run method, even if
found queued after a crash. An occurrence can create only one linked local job.
Success updates the generated note, job status and schedule occurrence
completion within the same SQLite transaction. If commit fails, the note
and completion roll back but the already attempted provider request remains
charged. The occurrence is not retried. Revoked owner generation, paused
schedule, changed source/provider/config or cancellation denies publication.

Explicit stopped-worker recovery in the scheduling API marks its durable
uncertain occurrence and linked queued/running job interrupted, and pauses
that schedule, without dispatch. Manual recovery excludes linked scheduled
jobs. Completed notes remain bound to their original current indexed source;
their linkage is visible in job status, not stored as source material.

Tests exercise actual fixed scheduled dispatch using a synthetic approved
Git repository, real owner password, SQLite storage, separate Chat/Researcher
settings, and mocked provider responses. They verify shared quota, exact
Researcher credential, completion/occurrence atomicity (including injected
commit failure), pause and owner/model revocation, restart and uncertain
claim recovery. No live provider call was made. Worker startup, durable
timer/enablement control, schedule management UI, and real browser/live
provider acceptance remain separate work.

### Optional local worker and schedule management

The standalone Researcher page now supports schedule management under the
durable owner password session. Scheduling is **disabled by default** and
a fresh workspace has no schedules. The trusted local operator must
explicitly start the private workspace with
`PROJECT_BRAIN_RESEARCH_SCHEDULER_ENABLED=true` to enable worker ticks.
This setting is independent from the Researcher model/credential settings.
Without operator opt-in, saved schedule approvals remain dormant, no timer
is installed and no scheduled provider request can occur.

Select an exact approved indexed file and pinned revision, enter a bounded
interval and finite occurrence count, and acknowledge possible provider cost.
Changing the selected file, interval or count clears the cost acknowledgement.
Approving a schedule stores the explicit durable approval; it does not make
a model call. The first due time is after the interval, not immediate.
The page shows worker state, approved schedules, remaining occurrences,
recent occurrence status, pause controls and linked private notes.
Password-only routes support status, schedule approval, pause and explicit
stopped-worker recovery; there is no browser tick/dispatch route.

The opt-in worker holds the existing exclusive workspace lock and uses one
delayed tick at a time (30-second polling by default, not a model schedule).
It schedules the next poll only after the previous finishes. Shutdown clears
the timer, aborts any active tick and awaits its complete ledger/job/
occurrence finalization before closing the private database or releasing the
lock. A cancelled dispatched attempt may still be charged. No missed or
uncertain occurrence is automatically replayed; the existing explicit
recovery and new approval rules remain in force. Disabling operator opt-in
on the next startup stops all background ticks.

Tests exercise the actual local HTTP page/management routes, fake clock and
timers, synthetic approved Git/SQLite runtime, mocked Researcher provider,
default-off behavior, opted-in due execution, pause, shutdown abort and
await, restart persistence and uncertain claim recovery. No live provider,
automatic deployment or real browser visual inspection was performed.

### Explicit manual retry and worker heartbeat

Failed or interrupted manual attempts may be queued again from their job card.
A retry is a newly identified durable job linked to the original attempt, not
a replay; at most one successor per attempt, within the existing queue bounds.
The previous job and any provider charge remain unchanged. Only the password
owner may queue a retry of the exact still-approved file/ref/fingerprint, and
Run must be separately approved. Scheduled occurrences are never retried by
this route. The local worker records a lease-bound heartbeat while awaiting
a provider (every five seconds); the job shows its last recorded timestamp
separately from stage. It is not model progress, a percentage, or permission
to steal a lease or assume a dead worker. Recovery still requires explicit
confirmation of stopped worker and never automatically dispatches.

### Weekly UTC history and metadata export

The password-owner Researcher page loads an explicit Monday UTC week,
including job attempts created in that half-open week and recorded scheduled
occurrences whose due time falls in it. Grouped missed slots remain one
record with the stored occurrence count. File/ref drill-down shows actual
current persisted state, stage, retry linkage and errors, not an invented work
percentage or a reconstruction of historical state on a past date. Export
downloads the complete loaded metadata as JSON; no note text, source content,
owner identifier, lease, secret or evidence hash is included. Reports above
1,000 jobs or 1,000 occurrence records are refused, not silently truncated.
No model or schedule dispatch is triggered by viewing or exporting.

### Owner-published Generated Wiki

Open a complete current Researcher note, review its exact citation, choose a
page title and category (general, architecture, module, API), and explicitly
approve Publish. The separate Generated Wiki area lists published, stale-held,
invalid-held and withdrawn pages; search is bounded literal matching across
validated current note text, title, category and path. There are at most 100
publication records per source including held and withdrawn records. Every
read/search revalidates exact approved ref, source file fingerprint, citation
and published note digest. Refresh to another ref holds earlier publications
without exposing their body; a new reviewed note is needed for publication.
Withdraw hides the page, retaining the original note and job. Publication
metadata is stored in the private workspace database and is covered by its
existing whole-database backup. No provider call, source index change, or
automatic RAG injection occurs. Generated notes remain unverified text.
