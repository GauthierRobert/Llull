// Create a motion profile from a list of segments (add_motion_profile): a quantity and unit, then moves (by a law) and dwells played in turn.
// Continuity, feasibility and units are checked by the command; its refusal is shown here.

import React, { useState } from 'react';
import { FormError, StatusLine } from '@ui/panels/PanelParts';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import {
  buildProfileParams,
  EMPTY_PROFILE_FORM,
  EMPTY_SEGMENT,
  MOVE_LAWS,
  PROFILE_UNITS,
  type ProfileForm,
  type SegmentForm,
} from './driveForms';
import { useCommandForm } from './useCommandForm';

type Quantity = keyof typeof PROFILE_UNITS;
const QUANTITIES = Object.keys(PROFILE_UNITS) as Quantity[];
const isQuantity = (value: string): value is Quantity => value in PROFILE_UNITS;

function SegmentRow({
  index,
  segment,
  onChange,
  onRemove,
}: {
  index: number;
  segment: SegmentForm;
  onChange: (next: SegmentForm) => void;
  onRemove: (() => void) | null;
}): React.ReactElement {
  const set = (key: keyof SegmentForm, value: string): void => onChange({ ...segment, [key]: value });
  const id = `new-profile-segment-${index}`;
  return (
    <div className="physics-profile__edit" data-testid={id}>
      <LabeledSelect
        label={`Segment ${index + 1}`}
        value={segment.kind}
        options={[
          ['move', 'Move'],
          ['dwell', 'Dwell'],
        ]}
        testId={`${id}-kind`}
        onChange={(value) => onChange({ ...segment, kind: value === 'dwell' ? 'dwell' : 'move' })}
      />
      {segment.kind === 'move' && (
        <LabeledSelect
          label="Law"
          value={segment.law}
          options={MOVE_LAWS.map((law) => [law, law.replace('_', ' ')] as const)}
          testId={`${id}-law`}
          onChange={(v) => set('law', v)}
        />
      )}
      {segment.kind === 'move' && (
        <LabeledInput label="To" type="number" value={segment.to} onChange={(v) => set('to', v)} testId={`${id}-to`} />
      )}
      <LabeledInput
        label="Duration (s)"
        type="number"
        value={segment.duration}
        onChange={(v) => set('duration', v)}
        testId={`${id}-duration`}
      />
      {segment.kind === 'move' && (segment.law === 'trapezoid' || segment.law === 's_curve' || segment.law === 'linear') && (
        <LabeledInput label="vmax (unit/s)" type="number" value={segment.vmax} onChange={(v) => set('vmax', v)} testId={`${id}-vmax`} />
      )}
      {segment.kind === 'move' && (segment.law === 'trapezoid' || segment.law === 's_curve') && (
        <LabeledInput label="amax (unit/s²)" type="number" value={segment.amax} onChange={(v) => set('amax', v)} testId={`${id}-amax`} />
      )}
      {onRemove !== null && (
        <button type="button" className="btn btn--sm btn--ghost" onClick={onRemove} data-testid={`${id}-remove`}>
          Remove segment
        </button>
      )}
    </div>
  );
}

export function NewProfileForm(): React.ReactElement {
  const [form, setForm] = useState<ProfileForm>(EMPTY_PROFILE_FORM);
  const { error, status, submit } = useCommandForm();
  const setSegment = (index: number, next: SegmentForm): void =>
    setForm((previous) => ({ ...previous, segments: previous.segments.map((s, i) => (i === index ? next : s)) }));
  return (
    <details className="physics-motor__details" data-testid="new-profile">
      <summary>New motion profile…</summary>
      <LabeledSelect
        label="Quantity"
        value={form.quantity}
        options={QUANTITIES.map((q) => [q, q] as const)}
        testId="new-profile-quantity"
        onChange={(value) => {
          if (isQuantity(value)) setForm({ ...form, quantity: value, unit: PROFILE_UNITS[value][0] ?? '' });
        }}
      />
      <LabeledSelect
        label="Unit"
        value={form.unit}
        options={(isQuantity(form.quantity) ? PROFILE_UNITS[form.quantity] : []).map((u) => [u, u] as const)}
        testId="new-profile-unit"
        onChange={(unit) => setForm({ ...form, unit })}
      />
      <LabeledInput
        label="Start value (optional)"
        type="number"
        value={form.start}
        onChange={(start) => setForm({ ...form, start })}
        testId="new-profile-start"
      />
      <LabeledInput
        label="Repeats (optional)"
        type="number"
        value={form.repeat}
        onChange={(repeat) => setForm({ ...form, repeat })}
        testId="new-profile-repeat"
      />
      {form.segments.map((segment, index) => (
        <SegmentRow
          key={index}
          index={index}
          segment={segment}
          onChange={(next) => setSegment(index, next)}
          onRemove={form.segments.length > 1 ? () => setForm({ ...form, segments: form.segments.filter((_, i) => i !== index) }) : null}
        />
      ))}
      <button
        type="button"
        className="btn btn--sm btn--ghost"
        onClick={() => setForm({ ...form, segments: [...form.segments, EMPTY_SEGMENT] })}
        data-testid="new-profile-add-segment"
      >
        Add segment
      </button>
      <button
        type="button"
        className="btn btn--sm btn--primary"
        onClick={() => submit('add_motion_profile', buildProfileParams(form), () => setForm(EMPTY_PROFILE_FORM))}
        data-testid="new-profile-apply"
      >
        Add profile
      </button>
      <FormError text={error} />
      <StatusLine text={status} testId="new-profile-status" />
    </details>
  );
}
