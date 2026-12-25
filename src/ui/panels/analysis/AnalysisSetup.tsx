// Reviewable summary of the recorded set-up of one analysis case: parts, materials, constraints, loads, thermal BCs, mesh, probes.
// Every row is clickable (highlights the item on the model) and wears the colour it is drawn with there.

import React, { useMemo } from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { materialLabel } from '@ui/panels/materials/materialUsage';
import { DeleteButton, IconButton, PanelSection } from '@ui/panels/PanelParts';
import { usePaletteStore, useStore } from '@ui/store';
import type { PickPurpose } from '@ui/studies/pickedConditions';
import { editCondition, startFacePicking } from '@ui/studies/startStudy';
import { hasSafetyFactor, SafetyFactors } from './SafetyFactors';
import { isHeat } from './analysisFields';
import { buildSetupItems, loadValueText, type SetupItem } from './analysisItems';
import { constraintText, factorsText, loadText, stepText, thermalBcText, type NameOf } from './analysisText';
import { SetupRow } from './SetupRow';
import { idealizationText, meshControlsText } from './idealizationText';
import { lengthUnitName } from '@cae/index';

interface RowSpec {
  readonly item: SetupItem;
  readonly meta: string;
  readonly detail: string;
}

interface ItemListProps {
  label: string;
  rows: readonly RowSpec[];
  empty: string;
  /** Edit / delete buttons of a row. */
  actions?: (item: SetupItem) => React.ReactNode;
}

function ItemList({ label, rows, empty, actions }: ItemListProps): React.ReactElement {
  if (rows.length === 0) return <p className="analysis__none">{empty}</p>;
  return (
    <ul className="panel__list" aria-label={label}>
      {rows.map(({ item, meta, detail }) => (
        <SetupRow key={item.key} item={item} meta={meta} detail={detail} actions={actions?.(item)} />
      ))}
    </ul>
  );
}

/** Header "+" of a set-up section: opens the adding command's form on this case. */
function AddButton({ label, command, analysisId }: { label: string; command: string; analysisId: string }): React.ReactElement {
  const openCommand = usePaletteStore((s) => s.openCommand);
  return <IconButton icon="plus" label={label} testId={`analysis-add-${command}`} onClick={() => openCommand(command, { analysisId })} />;
}

/** "+" of a condition: click its faces on the model. */
function PickButton({ label, purpose, study }: { label: string; purpose: PickPurpose; study: AnalysisCase }): React.ReactElement {
  return <IconButton icon="plus" label={label} testId={`analysis-pick-${purpose}`} onClick={() => startFacePicking(study, purpose)} />;
}

/** Change a condition in the pick bar, or take it away. */
function ConditionButtons({ item, purpose, study }: { item: SetupItem; purpose: PickPurpose; study: AnalysisCase }): React.ReactElement {
  return (
    <>
      <IconButton
        icon="pencil"
        label={`Edit ${item.name}`}
        testId={`analysis-edit-${item.id}`}
        onClick={() => editCondition(study, purpose, item.id)}
      />
      <DeleteButton
        label={`Delete ${item.name}`}
        testId={`analysis-delete-${item.id}`}
        onDelete={() => useStore.getState().dispatch('delete_analysis_item', { analysisId: study.id, itemId: item.id })}
      />
    </>
  );
}

interface AnalysisSetupProps {
  analysisCase: AnalysisCase;
  document: CadDocument;
}

export function AnalysisSetup({ analysisCase, document }: AnalysisSetupProps): React.ReactElement {
  const nameOf: NameOf = (entityId) => document.entities[entityId]?.name ?? entityId;
  const items = useMemo(() => buildSetupItems(document, analysisCase), [document, analysisCase]);
  const parts: RowSpec[] = items.parts.map((item) => {
    const entityId = item.entityIds[0] ?? '';
    const materialId = document.entities[entityId]?.materialId;
    const material = materialId === undefined ? undefined : materialLabel(document, materialId);
    return {
      item,
      meta: material ?? 'no material',
      detail: idealizationText(analysisCase.parts[entityId], lengthUnitName(analysisCase.unitSystem)),
    };
  });
  const constraints: RowSpec[] = items.constraints.flatMap((item) => {
    const constraint = analysisCase.constraints[item.id];
    return constraint === undefined ? [] : [{ item, meta: constraint.kind, detail: constraintText(constraint, nameOf) }];
  });
  const loads: RowSpec[] = items.loads.flatMap((item) => {
    const load = analysisCase.loads[item.id];
    if (load === undefined) return [];
    const value = loadValueText(load, analysisCase.unitSystem);
    return [{ item, meta: `${value} · ${load.loadCase}`, detail: `${loadText(load, nameOf)} · ${load.loadCase} (${load.category})` }];
  });
  const bcs: RowSpec[] = items.thermal.flatMap((item) => {
    const record = analysisCase.thermal?.bcs[item.id];
    return record === undefined ? [] : [{ item, meta: item.label, detail: thermalBcText(record, nameOf) }];
  });
  const probes: RowSpec[] = items.probes.flatMap((item) => {
    const probe = analysisCase.probes[item.id];
    return probe === undefined ? [] : [{ item, meta: probe.quantity, detail: `${probe.quantity} at [${probe.point.join(', ')}]` }];
  });
  const { mesh, meshSummary } = analysisCase;
  const elements =
    meshSummary === undefined
      ? ''
      : Object.entries(meshSummary.elements)
          .map(([type, n]) => `${n} ${type}`)
          .join(', ');

  const analysisId = analysisCase.id;
  const heat = isHeat(analysisCase);
  const conditionButtons =
    (purpose: PickPurpose) =>
    (item: SetupItem): React.ReactNode => <ConditionButtons item={item} purpose={purpose} study={analysisCase} />;
  return (
    <div data-testid="analysis-setup">
      <div id="analysis-step-parts">
        <PanelSection
          title="Parts"
          count={parts.length}
          countLabel={`${parts.length} parts`}
          action={<AddButton label="Add a part to the analysis" command="set_part_idealization" analysisId={analysisId} />}
        >
          <ItemList label="Parts" rows={parts} empty="No parts yet: add the solids to analyse." />
        </PanelSection>
      </div>
      {(!heat || constraints.length > 0) && (
        <div id="analysis-step-supports">
          <PanelSection
            title="Supports"
            count={constraints.length}
            countLabel={`${constraints.length} constraints`}
            action={<PickButton label="Add a support" purpose="support" study={analysisCase} />}
          >
            <ItemList label="Constraints" rows={constraints} empty="Not held anywhere yet." actions={conditionButtons('support')} />
          </PanelSection>
        </div>
      )}
      {(!heat || loads.length > 0) && (
        <div id="analysis-step-loads">
          <PanelSection
            title="Loads"
            count={loads.length}
            countLabel={`${loads.length} loads`}
            action={<PickButton label="Add a load" purpose="load" study={analysisCase} />}
          >
            <ItemList label="Loads" rows={loads} empty="Nothing pushes on it yet." actions={conditionButtons('load')} />
            {hasSafetyFactor(analysisCase) && <SafetyFactors study={analysisCase} />}
          </PanelSection>
        </div>
      )}
      {analysisCase.thermal !== undefined && (
        <div id="analysis-step-thermal">
          <PanelSection
            title="Thermal conditions"
            count={bcs.length}
            countLabel={`${bcs.length} thermal boundary conditions`}
            action={<PickButton label="Add a thermal condition" purpose="thermal" study={analysisCase} />}
          >
            <ItemList label="Thermal BCs" rows={bcs} empty="No heat in or out yet." actions={conditionButtons('thermal')} />
          </PanelSection>
        </div>
      )}
      <div id="analysis-step-mesh">
        <PanelSection
          title="Mesh"
          action={<AddButton label="Change the mesh controls" command="set_mesh_controls" analysisId={analysisId} />}
        >
          <p className="analysis__line">{meshControlsText(mesh)}</p>
          <p className="analysis__line">
            {meshSummary === undefined ? 'Not meshed.' : `${meshSummary.nodes} nodes${elements !== '' ? `, ${elements}` : ''}`}
          </p>
        </PanelSection>
      </div>
      <PanelSection title="Solver settings" testId="analysis-solution" collapsible>
        {(analysisCase.type === 'modal' || analysisCase.type === 'buckling') && (
          <p className="analysis__line" data-testid="analysis-modes-requested">
            Requested modes: {analysisCase.modes ?? 'default'}
          </p>
        )}
        {analysisCase.thermal !== undefined && (
          <p className="analysis__line" data-testid="analysis-initial-temperature">
            Initial temperature:{' '}
            {analysisCase.thermal.initialTemperature === undefined
              ? 'not set'
              : `${analysisCase.thermal.initialTemperature.value} ${analysisCase.thermal.initialTemperature.unit}`}
          </p>
        )}
        {analysisCase.type === 'heat_transient' && analysisCase.thermal !== undefined && (
          <p className="analysis__line" data-testid="analysis-time-stepping">
            Time stepping: {stepText(analysisCase.thermal.step)}
          </p>
        )}
        <p className="analysis__line" data-testid="analysis-factors">
          Safety factors: {factorsText(analysisCase.factors)}
        </p>
      </PanelSection>
      <PanelSection
        title="Probes"
        count={probes.length}
        countLabel={`${probes.length} probes`}
        collapsible
        defaultOpen={probes.length > 0}
        action={<AddButton label="Add a result probe" command="add_result_probe" analysisId={analysisId} />}
      >
        <ItemList label="Probes" rows={probes} empty="Read a result at a point you choose." />
      </PanelSection>
    </div>
  );
}
