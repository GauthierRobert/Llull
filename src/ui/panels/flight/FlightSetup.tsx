// "Make it fly": the parts of the vehicle, its rotors, one line of a motor data sheet and a flight. Once there is an autopilot it only asks
// for the next flight.

import React, { useState } from 'react';
import type { CadDocument } from '@core/model/types';
import { parseNumber } from '@ui/numberText';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { PanelSection } from '@ui/panels/PanelParts';
import { freeParts, nameOf } from '@ui/panels/motion/motionDraft';
import { useStore } from '@ui/store';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import {
  flightAction,
  modelledDiameterMm,
  namedRotors,
  planProblem,
  vehicleActions,
  vehicleProblem,
  type FlightPlan,
  type VehicleDraft,
} from './flightDraft';

type Field = 'climb' | 'seconds' | 'wind' | 'weight' | 'diameter' | 'rpm' | 'lift' | 'power';
type Form = Readonly<Record<Field, string>>;

const START: Form = { climb: '2', seconds: '10', wind: '0', weight: '', diameter: '', rpm: '', lift: '', power: '' };
const PLAN_FIELDS: readonly (readonly [Field, string])[] = [
  ['climb', 'Climb to (m)'],
  ['seconds', 'Fly for (seconds)'],
  ['wind', 'Side wind (m/s)'],
];
const SHEET_FIELDS: readonly (readonly [Field, string])[] = [
  ['diameter', 'Rotor diameter (mm)'],
  ['rpm', 'Full speed (turns per minute)'],
  ['lift', 'Lift of one rotor at full speed (grams)'],
  ['power', 'Power of one rotor at full speed (W)'],
];

const planOf = (form: Form): FlightPlan => ({
  climbM: parseNumber(form.climb),
  seconds: parseNumber(form.seconds),
  windMps: parseNumber(form.wind),
});

function Fields({
  fields,
  form,
  onChange,
}: {
  fields: readonly (readonly [Field, string])[];
  form: Form;
  onChange: (field: Field, value: string) => void;
}): React.ReactElement {
  return (
    <>
      {fields.map(([field, label]) => (
        <LabeledInput
          key={field}
          label={label}
          type="number"
          value={form[field]}
          onChange={(value) => onChange(field, value)}
          testId={`flight-${field}`}
          inputProps={{ min: 0, step: 'any' }}
        />
      ))}
    </>
  );
}

function StartButton({ label, problem, onClick }: { label: string; problem: string | null; onClick: () => void }): React.ReactElement {
  return (
    <>
      {problem !== null && <p className="study-note">{problem}</p>}
      <button
        type="button"
        className="btn btn--primary btn--sm"
        disabled={problem !== null}
        title={problem ?? label}
        data-testid="flight-create"
        onClick={onClick}
      >
        {label}
      </button>
    </>
  );
}

function NextFlight({ controller }: { controller: { readonly id: string; readonly bodyId: string } }): React.ReactElement {
  const [form, setForm] = useState<Form>(START);
  const plan = planOf(form);
  return (
    <PanelSection title="Another flight" testId="flight-setup" collapsible defaultOpen={false}>
      <div className="panel__form guide-form">
        <Fields fields={PLAN_FIELDS} form={form} onChange={(field, value) => setForm({ ...form, [field]: value })} />
        <StartButton
          label="Add this flight"
          problem={planProblem(plan)}
          onClick={() =>
            useStore
              .getState()
              .dispatch('build_project', { title: 'New flight', actions: [flightAction(controller.bodyId, controller.id, plan)] })
          }
        />
      </div>
    </PanelSection>
  );
}

function FirstFlight({ document }: { document: CadDocument }): React.ReactElement {
  const [form, setForm] = useState<Form>(START);
  const [ticked, setTicked] = useState<readonly string[] | null>(null);
  const partIds = freeParts(document);
  const rotorIds = (ticked ?? namedRotors(document, partIds)).filter((id) => partIds.includes(id));
  const modelled = modelledDiameterMm(document, rotorIds);
  const shown: Form = { ...form, diameter: form.diameter === '' && modelled !== undefined ? String(modelled) : form.diameter };
  const draft: VehicleDraft = {
    partIds,
    rotorIds,
    weightKg: parseNumber(shown.weight),
    diameterMm: parseNumber(shown.diameter),
    rpm: parseNumber(shown.rpm),
    liftG: parseNumber(shown.lift),
    powerW: parseNumber(shown.power),
    ...planOf(shown),
  };
  const change = (field: Field, value: string): void => setForm({ ...form, [field]: value });
  const problem = vehicleProblem(draft);
  return (
    <PanelSection title="Make it fly" testId="flight-setup">
      {partIds.length === 0 ? (
        <p className="study-note">{problem}</p>
      ) : (
        <>
          <p className="study-note">For a drone with rotors that lift straight up. All {partIds.length} parts fly together.</p>
          <div className="panel__form guide-form">
            <fieldset className="study-parts">
              <legend className="field__label">Which parts are the rotors?</legend>
              {partIds.map((id) => (
                <label key={id} className="field field--inline">
                  <input
                    type="checkbox"
                    checked={rotorIds.includes(id)}
                    onChange={(event) => setTicked(event.target.checked ? [...rotorIds, id] : rotorIds.filter((rotorId) => rotorId !== id))}
                  />
                  <span className="field__label">{nameOf(document, id)}</span>
                </label>
              ))}
            </fieldset>
            <Fields
              fields={[['weight', 'Weight of the whole vehicle (kg)'], ...SHEET_FIELDS, ...PLAN_FIELDS]}
              form={shown}
              onChange={change}
            />
            <StartButton
              label="Set up the flight"
              problem={problem}
              onClick={() =>
                useStore.getState().dispatch('build_project', { title: 'Flight set-up', actions: vehicleActions(document, draft) })
              }
            />
          </div>
        </>
      )}
    </PanelSection>
  );
}

export function FlightSetup(): React.ReactElement {
  const document = useDocumentWithoutSelection();
  const [controller] = Object.values(document.flight?.controllers ?? {});
  return controller === undefined ? <FirstFlight document={document} /> : <NextFlight controller={controller} />;
}
