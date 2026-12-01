// Rotors of the flight model with their tilt servo (13 FLT-M6): a rotor with a servo shows its axis, limits and servo model; "Edit servo" /
// "Add tilt servo" open one form that dispatches set_rotor_tilt. The panel only gathers the params; the command validates and replaces the servo.

import React, { useState } from 'react';
import { useStore } from '@ui/store';
import { FormError, PanelSection, StatusLine } from '@ui/panels/PanelParts';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { useCommandForm } from '@ui/panels/drives/useCommandForm';
import {
  buildTiltParams,
  NEW_TILT_FORM,
  tiltFormOf,
  TILT_LIMIT_FIELDS,
  TILT_SERVO_FIELDS,
  type TiltForm,
  type TiltFormField,
} from './tiltForm';

const num = (value: number): string => String(+value.toPrecision(4));

function servoSummary(tilt: NonNullable<RotorOf['tilt']>): string {
  const parts = [`[${tilt.minDeg}, ${tilt.maxDeg}]°`, `from ${num(tilt.initialDeg)}°`];
  if (tilt.rateDegS !== undefined) parts.push(`${num(tilt.rateDegS)} °/s`);
  if (tilt.timeConstantS !== undefined) parts.push(`lag ${num(tilt.timeConstantS)} s`);
  if (tilt.stallTorqueNm !== undefined) parts.push(`stall ${num(tilt.stallTorqueNm)} N·m`);
  if (tilt.holdPowerW !== undefined || tilt.energyPerDegJ !== undefined)
    parts.push(`${num(tilt.holdPowerW ?? 0)} W + ${num(tilt.energyPerDegJ ?? 0)} J/deg`);
  return parts.join(' · ');
}

type RotorOf = NonNullable<NonNullable<ReturnType<typeof useStore.getState>['document']['flight']>['rotors'][string]>;

function Field({
  spec,
  form,
  setForm,
}: {
  spec: (typeof TILT_LIMIT_FIELDS)[number];
  form: TiltForm;
  setForm: (next: TiltForm) => void;
}): React.ReactElement {
  return (
    <LabeledInput
      label={`${spec.label} (${spec.unit})`}
      type="number"
      value={form[spec.key]}
      title={spec.hint}
      placeholder={spec.hint}
      onChange={(value) => setForm({ ...form, [spec.key]: value })}
      testId={`tilt-${spec.key}`}
    />
  );
}

function TiltServoForm({ rotor, initial, onClose }: { rotor: RotorOf; initial: TiltForm; onClose: () => void }): React.ReactElement {
  const [form, setForm] = useState<TiltForm>(initial);
  const { error, status, submit } = useCommandForm();
  const axisKeys: readonly TiltFormField[] = ['axisX', 'axisY', 'axisZ'];
  return (
    <div className="flight__tilt-form" data-testid={`tilt-form-${rotor.id}`}>
      <p className="panel__row-meta">
        Thrust axis [{rotor.axis.map(num).join(', ')}]. The tilt axis must not be parallel to it; the angle is 0 at the modelled pose.
      </p>
      <div className="flight__tilt-axis">
        {axisKeys.map((key) => (
          <LabeledInput
            key={key}
            label={`Tilt axis ${key.slice(-1).toLowerCase()}`}
            type="number"
            value={form[key]}
            title="Body-fixed, need not be unit; not parallel to the thrust axis"
            onChange={(value) => setForm({ ...form, [key]: value })}
            testId={`tilt-${key}`}
          />
        ))}
      </div>
      {TILT_LIMIT_FIELDS.map((spec) => (
        <Field key={spec.key} spec={spec} form={form} setForm={setForm} />
      ))}
      {TILT_SERVO_FIELDS.map((spec) => (
        <Field key={spec.key} spec={spec} form={form} setForm={setForm} />
      ))}
      <div className="flight__tilt-actions">
        <button
          type="button"
          className="btn btn--sm btn--primary"
          onClick={() => submit('set_rotor_tilt', buildTiltParams(rotor.id, form), onClose)}
          data-testid={`tilt-apply-${rotor.id}`}
        >
          {rotor.tilt === undefined ? 'Add servo' : 'Apply'}
        </button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={onClose} data-testid={`tilt-cancel-${rotor.id}`}>
          Cancel
        </button>
      </div>
      <FormError text={error} />
      <StatusLine text={status} testId={`tilt-status-${rotor.id}`} />
    </div>
  );
}

function RotorRow({ rotor }: { rotor: RotorOf }): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const tilt = rotor.tilt;
  return (
    <div data-testid={`flight-rotor-${rotor.id}`}>
      <div className="flight__rotor-head">
        <span className="panel__row-main">{rotor.id}</span>
        <span className="panel__row-meta">
          {rotor.bodyId} · {rotor.spin}
        </span>
      </div>
      {tilt !== undefined && (
        <p className="flight__tilt-row" data-testid={`tilt-row-${rotor.id}`}>
          <span className="flight__tilt-title">Tilt servo</span> about [{tilt.axis.map(num).join(', ')}] · {servoSummary(tilt)}
          {tilt.channel !== undefined && ` · channel ${tilt.channel}`}
        </p>
      )}
      {editing ? (
        <TiltServoForm rotor={rotor} initial={tilt === undefined ? NEW_TILT_FORM : tiltFormOf(tilt)} onClose={() => setEditing(false)} />
      ) : (
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => setEditing(true)} data-testid={`tilt-edit-${rotor.id}`}>
          {tilt === undefined ? 'Add tilt servo' : 'Edit tilt servo'}
        </button>
      )}
    </div>
  );
}

export function FlightRotors(): React.ReactElement | null {
  const rotors = useStore((state) => state.document.flight?.rotors);
  const list = Object.values(rotors ?? {});
  if (list.length === 0) return null;
  return (
    <PanelSection title="Rotors" count={list.length} countLabel={`${list.length} rotors`} testId="flight-rotors" collapsible>
      {list.map((rotor) => (
        <RotorRow key={rotor.id} rotor={rotor} />
      ))}
    </PanelSection>
  );
}
