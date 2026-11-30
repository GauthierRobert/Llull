// Create a datasheet DC motor from its catalogue numbers (add_motor kind "dc"). The sheet is checked by the command (check_motor_data): an
// inconsistent one is refused with the reason shown here. The other motor kinds are created from the CLI / palette.

import React, { useState } from 'react';
import type { DynamicsModel } from '@core/model/dynamics';
import { FormError, StatusLine } from '@ui/panels/PanelParts';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import { buildDcMotorParams, EMPTY_DC_FORM, type DcMotorForm } from './driveForms';
import { useCommandForm } from './useCommandForm';

type TextKey = Exclude<keyof DcMotorForm, 'joint' | 'sourceGrade'>;

const FIELDS: readonly [TextKey, string][] = [
  ['nominalVoltageV', 'Rated voltage (V)'],
  ['terminalResistanceOhm', 'Terminal resistance (Ω)'],
  ['torqueConstantNmPerA', 'Torque constant kt (N·m/A)'],
  ['rotorInertiaKgM2', 'Rotor inertia (kg·m²)'],
  ['terminalInductanceH', 'Terminal inductance (H, optional)'],
  ['noLoadCurrentA', 'No-load current (A, optional)'],
  ['nominalCurrentA', 'Nominal current (A, optional)'],
  ['peakCurrentA', 'Peak current (A, optional)'],
  ['rthWindingHousingKPerW', 'Thermal: winding-housing resistance (K/W)'],
  ['rthHousingAmbientKPerW', 'Thermal: housing-ambient resistance (K/W)'],
  ['tauWindingS', 'Thermal: winding time constant (s)'],
  ['tauMotorS', 'Thermal: motor time constant (s)'],
  ['maxWindingC', 'Thermal: maximum winding (°C)'],
  ['gearRatio', 'Gearhead ratio N:1 (optional)'],
  ['gearEfficiency', 'Gearhead efficiency 0..1 (with the ratio)'],
];

export function NewMotorForm({ dynamics }: { dynamics: DynamicsModel | undefined }): React.ReactElement | null {
  const [form, setForm] = useState<DcMotorForm>(EMPTY_DC_FORM);
  const { error, status, submit } = useCommandForm();
  const joints = Object.values(dynamics?.joints ?? {}).filter((joint) => joint.kind === 'revolute');
  if (joints.length === 0) return null;
  return (
    <details className="physics-motor__details" data-testid="new-motor">
      <summary>Add a DC motor…</summary>
      <LabeledSelect
        label="Drives joint"
        value={form.joint}
        options={joints.map((joint) => [joint.id, joint.id] as const)}
        blankLabel="Pick a revolute joint…"
        testId="new-motor-joint"
        onChange={(joint) => setForm({ ...form, joint })}
      />
      <p className="panel__row-meta">
        The thermal numbers are optional but all five are needed for the winding chart and the thermal sizing.
      </p>
      {FIELDS.map(([key, label]) => (
        <LabeledInput
          key={key}
          label={label}
          type="number"
          value={form[key]}
          onChange={(value) => setForm((previous) => ({ ...previous, [key]: value }))}
          testId={`new-motor-${key}`}
        />
      ))}
      <LabeledInput
        label="Datasheet source (catalogue, page)"
        type="text"
        value={form.sourceName}
        onChange={(sourceName) => setForm({ ...form, sourceName })}
        testId="new-motor-source"
      />
      <LabeledSelect
        label="Source grade"
        value={form.sourceGrade}
        options={[
          ['A', 'A: primary source'],
          ['B', 'B: one secondary source'],
          ['C', 'C: assumed'],
        ]}
        testId="new-motor-grade"
        onChange={(value) => setForm({ ...form, sourceGrade: value === 'A' || value === 'C' ? value : 'B' })}
      />
      <button
        type="button"
        className="btn btn--sm btn--ghost"
        onClick={() => submit('add_motor', buildDcMotorParams(form), () => setForm(EMPTY_DC_FORM))}
        data-testid="new-motor-apply"
      >
        Add motor
      </button>
      <FormError text={error} />
      <StatusLine text={status} testId="new-motor-status" />
    </details>
  );
}
