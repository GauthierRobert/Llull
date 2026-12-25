// "Check these pipes": the pipes, the code, temperature, pressure and contents. What only the code table or the engineer knows is asked for, never
// filled in.

import React, { useMemo, useState } from 'react';
import { parseNumber } from '@ui/numberText';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import { PanelEmpty, PanelSection } from '@ui/panels/PanelParts';
import { Segmented } from '@ui/studies/Segmented';
import { useStore } from '@ui/store';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import {
  EDITIONS,
  openEnds,
  pipeCheckActions,
  pipeCheckProblem,
  pipeLabel,
  pipesOf,
  wallMissing,
  type Contents,
  type PipeCheckDraft,
  type PipeKind,
  type PipeMaterial,
} from './pipeCheckDraft';

type Field = 'temp' | 'pressure' | 'density' | 'wall' | 'youngs' | 'expansion' | 'cold' | 'hot';

const NOTHING: Readonly<Record<Field, string>> = {
  temp: '',
  pressure: '',
  density: '',
  wall: '',
  youngs: '',
  expansion: '',
  cold: '',
  hot: '',
};

export function PipeCheckSetup(): React.ReactElement {
  const document = useDocumentWithoutSelection();
  const [chosenKind, setKind] = useState<PipeKind | null>(null);
  const [left, setLeft] = useState<readonly string[]>([]);
  const [edition, setEdition] = useState('');
  const [contents, setContents] = useState<Contents>('water');
  const [material, setMaterial] = useState<PipeMaterial>('carbon');
  const [fixOpenEnds, setFixOpenEnds] = useState(true);
  const [form, setForm] = useState(NOTHING);
  const byKind = useMemo(() => ({ pipes: pipesOf(document, 'pipes'), runs: pipesOf(document, 'runs') }), [document]);
  const kind = chosenKind ?? (byKind.runs.length > 0 ? 'runs' : 'pipes');
  const all = byKind[kind];

  if (byKind.pipes.length + byKind.runs.length === 0)
    return (
      <PanelEmpty
        icon="wireframe"
        message="No pipes yet"
        hint="Draw a pipe first; then its weight, pressure and heat are checked here."
        action={{ command: 'add_pipe_run', label: 'Add a pipe' }}
      />
    );
  if (document.units !== 'mm') return <PanelEmpty icon="wireframe" message="Pipe checks need a document in millimetres" />;

  const pipes = all.filter(({ id }) => !left.includes(id));
  const draft: PipeCheckDraft = {
    pipes,
    edition,
    tempC: parseNumber(form.temp),
    pressureBar: parseNumber(form.pressure),
    contents,
    densityKgM3: parseNumber(form.density),
    material,
    youngsGPa: parseNumber(form.youngs),
    expansionPerMK: parseNumber(form.expansion),
    coldMPa: parseNumber(form.cold),
    hotMPa: parseNumber(form.hot),
    wallMm: parseNumber(form.wall),
    fixOpenEnds,
  };
  const problem = pipeCheckProblem(draft);
  const ends = openEnds(pipes).length;
  const input = (field: Field, label: string): React.ReactElement => (
    <LabeledInput
      label={label}
      type="number"
      value={form[field]}
      onChange={(value) => setForm({ ...form, [field]: value })}
      testId={`pipe-check-${field}`}
      inputProps={{ step: 'any' }}
    />
  );
  return (
    <PanelSection title="Check these pipes" testId="pipe-check-setup">
      <div className="panel__form guide-form">
        {byKind.pipes.length > 0 && byKind.runs.length > 0 && (
          <Segmented<PipeKind>
            label="Which pipes?"
            value={kind}
            options={[
              { value: 'runs', label: 'Plant lines', title: 'Lines routed as plant piping' },
              { value: 'pipes', label: 'Building pipes', title: 'Pipes drawn in the building' },
            ]}
            onChange={setKind}
          />
        )}
        <fieldset className="study-parts">
          <legend className="field__label">Pipes to check</legend>
          {all.map((pipe) => (
            <label key={pipe.id} className="field field--inline">
              <input
                type="checkbox"
                checked={!left.includes(pipe.id)}
                onChange={(event) => setLeft(event.target.checked ? left.filter((id) => id !== pipe.id) : [...left, pipe.id])}
              />
              <span className="field__label">{pipeLabel(pipe)}</span>
            </label>
          ))}
        </fieldset>
        <label className="field field--inline">
          <input
            type="checkbox"
            checked={fixOpenEnds}
            data-testid="pipe-check-ends"
            onChange={(event) => setFixOpenEnds(event.target.checked)}
          />
          <span className="field__label">
            Hold {ends === 1 ? 'the open end' : `the ${ends} open ends`} fixed, as at a nozzle or an anchor
          </span>
        </label>
        <LabeledSelect
          label="Piping code"
          value={edition}
          options={EDITIONS.map((id) => [id, `ASME ${id.replace(/-(\d+)$/, ' ($1)')}`] as const)}
          blankLabel="Choose the edition"
          testId="pipe-check-edition"
          onChange={setEdition}
        />
        {input('temp', 'Operating temperature (°C)')}
        {input('pressure', 'Pressure (bar, gauge)')}
        <Segmented<Contents>
          label="What is inside?"
          value={contents}
          options={[
            { value: 'water', label: 'Water', title: 'Filled with water, 1000 kg/m³' },
            { value: 'gas', label: 'Gas or steam', title: 'The weight of the contents is left out' },
            { value: 'other', label: 'Other liquid', title: 'Give its density' },
          ]}
          onChange={setContents}
        />
        {contents === 'other' && input('density', 'Density of the contents (kg/m³)')}
        {wallMissing(pipes) &&
          input('wall', pipes.every(({ wallMm }) => wallMm === null) ? 'Wall thickness (mm)' : 'Wall of the pipes without one (mm)')}
        <Segmented<PipeMaterial>
          label="Pipe material"
          value={material}
          options={[
            { value: 'carbon', label: 'Carbon steel', title: 'Expansion with temperature is built in, 21 to 482 °C' },
            { value: 'other', label: 'Another metal', title: 'Give its stiffness and thermal expansion' },
          ]}
          onChange={setMaterial}
        />
        {material === 'other' && input('youngs', 'Stiffness, Young’s modulus (GPa)')}
        {material === 'other' && input('expansion', 'Mean thermal expansion (µm per m and °C)')}
        {input('cold', 'Allowable stress, cold (MPa)')}
        {input('hot', 'Allowable stress, at operating temperature (MPa)')}
        <p className="study-note">Read both allowable stresses from the material table of the code: llull does not carry that table.</p>
        {problem !== null && <p className="study-note">{problem}</p>}
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={problem !== null}
          title={problem ?? 'Set up the pipe check'}
          data-testid="pipe-check-create"
          onClick={() => useStore.getState().dispatch('build_project', { title: 'Pipe stress check', actions: pipeCheckActions(draft) })}
        >
          Check the pipes
        </button>
      </div>
    </PanelSection>
  );
}
