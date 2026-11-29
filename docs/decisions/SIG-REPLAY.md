# SIG-REPLAY — signed records follow the edited history

Status: done 2026-11-20 (board task SIG-REPLAY, found in the VAC-M3 review).

## Problem

A signed plugin gate (a human act whose `confirmation` never reaches the history: the step records `{ verified: true }`) keeps its record
through a regeneration by the plugin `replaySeed`, because the replayed step can only re-apply a record the seed kept. The seeds copied every
record whatever the history said, so:

- suppressing (`set_step_suppressed`) or deleting (`delete_step`) the signing step and regenerating KEPT the decision;
- deleting the subject (e.g. `delete_acoustic_exposure`) and then editing an earlier step made the replayed signing step FAIL with a human-gate refusal.

## Decision

- A signed record carries `stepKey`, the key of the feature step that wrote it (`stepStamp(ctx)`, `@lib/replaySurvivors`; inside a `build_project`
  the key of the outer step).
- `replayHistory` passes the keys of the replayed history's live steps (not suppressed) to every `replaySeed(base, liveStepKeys)` (additive,
  optional). A step merged by `squash_steps` lists the other keys of its range in `FeatureStep.mergedStepKeys`, which count as live.
- A seed keeps a record only while its step is live (`survivingRecords` / `survivesReplay`).
- A replayed signing step whose subject has no kept record re-applies nothing (`notReapplied`, `data.notReapplied: true`); the history commands
  report it as "re-applied nothing … stay pending until a human signs again" (`data.notReapplied` = the step ids), not as a failure. So unsuppressing a
  signing step does NOT bring the decision back: a human signs again. A kept record that disagrees with the step (decision, justification,
  fingerprint, uid) or whose signature no longer verifies is still the gate's refusal.
- On load `stepKey` must be text of 1 to 64 characters (every signed slice and ledger).

Covered (SIG-REPLAY and SIG-REPLAY-b): `dispose_acoustic_export`, `accept_corrosion_item`, `dispose_bond_check`, `approve_environment_deviation`,
`dispose_margin`, `dispose_thermal_limit`, `dispose_fit_result`, `accept_verification_exception` (cae, SIG-REPLAY) and, as built in SIG-REPLAY-b
(2026-11-29), `approve_pipe_spec` (`plant.spec.approvals`), `issue_isometric` (`plant.fabrication.issueLedger`), `accept_registration` /
`accept_asbuilt_extraction` (`scan.acceptanceLedger`), `accept_reliability_result` (`probabilistic.acceptanceLedger`), all with the same stamp, seed
filter and `notReapplied`. The contract test `tests/unit/contract/signedReplaySeeds.test.ts` classifies every signed step gate; no known gap is left
(it only lists followed gates and gates that keep no seeded record). PLM and review/VIS signed acts are metaHistory: they are never steps,
so they have no such seed.

### SIG-REPLAY-b as built

- `notReapplied` moved from the cae `shared/signedGate.ts` to core `commands/noop.ts` (plugin-visible API) so the aec gates use it; `stepKeyProblems` /
  `STEP_KEY_MAX` moved to `@lib/replaySurvivors` (every ledger validator shares them).
- A replayed recorded step re-applies nothing (`notReapplied`) when the ledger holds no entry for its subject (spec + revision; line + revision +
  purpose; act + target; limit state + result + study point + justification) or the subject itself is gone (an edited history removed it). An entry
  for other content is still the gate's refusal.
- `issue_isometric`: the stamp lives on the ledger entry only; the stored issue (`issues[...]`) carries none. `squash_steps` cannot merge it (it
  mints a step-scoped `iso-issue` id, so a merge that renumbers it is refused: nothing to do with signing); the suite skips the squash scenario.
- **`approve_pipe_stress` (plugin carry)**: the approval is stamped (`approval.stepKey`) and `DocumentExtension.carry` now receives `liveStepKeys` as an
  optional third argument (`replayHistory` passes the same set as to `replaySeed`, via `carriedThroughSteps`, so the replay function does not grow). The
  carry re-attaches a stamped approval only while its step is live, still only for unchanged recorded results; a legacy approval without a stamp is
  carried as before. Unlike the seeded gates the replayed step is an inert marker (the approval is re-attached after the steps), so unsuppressing the
  step reports nothing as pending (the model is simply unapproved), and `squash_steps` refuses a range holding it (its no-op report aborts the merged
  plan; unchanged by this task).

## Limits

- **Legacy records** (written before SIG-REPLAY, no `stepKey`) are kept by every replay, as before: old documents regenerate unchanged, and such a
  decision does not follow the history until a human re-signs it. A replay does not stamp a kept legacy record.
- **`stepKey` is not signed.** It is bookkeeping outside every signed payload, so a hand edit of a saved file can delete or retarget it. That forges
  nothing (every read and replay still re-verifies the signature through the signing port); it only lets a real decision outlive its step, which is
  the pre-SIG-REPLAY behaviour.
- **Squash** keeps the merged keys live only through `mergedStepKeys`; a file whose merged step lost that list behaves as if the later steps of
  the range were deleted (their records drop on the next regeneration).
- **Self-asserted ledgers** (SIG-REPLAY-b): the stress approval, `plant.spec.approvals` and `plant.fabrication.issueLedger` store no signature, so a crafted ledger entry plus a recorded `{ verified: true }` step re-applies on replay (the scan and reliability ledgers re-check their signatures through the port). Re-binding them to a signature is a separate task.

## Open questions

- Unsuppressing `approve_pipe_stress` reports no pending re-sign (the approval is re-attached by the carry after the steps). It fails closed (the model stays unapproved); a follow-up could list the dropped model ids in the history command's summary.
