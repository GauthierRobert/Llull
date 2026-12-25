// "Make a part move": which part, how (turns, slides, free), on what line, and what drives it. One button makes the body, the joint and
// the motor as one undo step.

import React, { useEffect, useMemo, useState } from 'react';
import { parseNumber } from '@ui/numberText';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import { PanelSection } from '@ui/panels/PanelParts';
import { useStore, useToolStore } from '@ui/store';
import { useAxisPickStore } from '@ui/store/axisPickStore';
import { useDynamicsPlaybackStore } from '@ui/store/dynamicsPlaybackStore';
import { Segmented, type SegmentedOption } from '@ui/studies/Segmented';
import {
  directionName,
  draftName,
  freeParts,
  GROUND,
  middleAxis,
  motionActions,
  motionProblem,
  motionTitle,
  nameOf,
  obviousAxis,
  type MotionDraft,
  type MotionDrive,
  type MotionKind,
} from './motionDraft';

const MOTIONS: readonly SegmentedOption<MotionKind>[] = [
  { value: 'turn', label: 'Turns', title: 'Like a wheel, a hinge or an arm' },
  { value: 'slide', label: 'Slides', title: 'Like a drawer or a piston' },
  { value: 'free', label: 'Free', title: 'Held by nothing: it falls' },
];
const DRIVES: readonly SegmentedOption<MotionDrive>[] = [
  { value: 'none', label: 'Gravity only', title: 'Let go and see where it moves' },
  { value: 'motor', label: 'A motor', title: 'Held at a speed, as far as the motor is strong enough' },
];
const SELECTED = 'selected';

function startPicking(): void {
  useStore.getState().clearSelection();
  useToolStore.getState().setViewMode('3d');
  useAxisPickStore.getState().start();
}

export function MotionSetup(): React.ReactElement {
  const document = useStore((s) => s.document);
  const free = useMemo(() => freeParts(document), [document]);
  const [chosen, setChosen] = useState<readonly string[] | null>(null);
  const [mount, setMount] = useState(GROUND);
  const [motion, setMotion] = useState<MotionKind>('turn');
  const [drive, setDrive] = useState<MotionDrive>('none');
  const [speed, setSpeed] = useState('');
  const [strength, setStrength] = useState('');
  const axis = useAxisPickStore((s) => s.axis);
  const picking = useAxisPickStore((s) => s.picking);
  const setAxis = useAxisPickStore((s) => s.setAxis);

  const selected = document.selection.filter((id) => free.includes(id));
  // A choice survives the selection being cleared (picking the axis does that), but not the parts being taken or deleted.
  const kept = chosen?.filter((id) => free.includes(id)) ?? [];
  const partIds = kept.length > 0 ? kept : selected.length > 0 ? selected : free.length === 1 ? free : [];
  const partKey = partIds.join(' ');
  const choose = (ids: readonly string[]): void => setChosen(ids);

  const guess = useMemo(() => obviousAxis(document, partKey === '' ? [] : partKey.split(' ')), [document, partKey]);
  const shownAxis = axis ?? guess;
  useEffect(
    () => () => {
      useAxisPickStore.getState().stop();
      setAxis(null);
    },
    [setAxis],
  );

  const bodies = Object.values(document.dynamics?.bodies ?? {});
  const mountId = bodies.some(({ id }) => id === mount) ? mount : GROUND;
  const draft: MotionDraft = {
    partIds,
    mount: mountId,
    motion,
    axis: shownAxis,
    drive,
    speed: parseNumber(speed),
    strength: parseNumber(strength),
  };
  const problem = motionProblem(draft);
  const turning = motion === 'turn';

  if (free.length === 0) {
    if (bodies.length > 0) return <></>;
    return (
      <PanelSection title="Make a part move" testId="motion-setup">
        <p className="study-note">Add a solid first: motion needs something to move.</p>
      </PanelSection>
    );
  }

  const commit = (): void => {
    useStore.getState().dispatch('build_project', { title: motionTitle(document, draft), actions: motionActions(document, draft) });
    // The recorded run no longer shows this mechanism.
    useDynamicsPlaybackStore.getState().setResult(null);
    setAxis(null);
    setChosen(null);
    setSpeed('');
    setStrength('');
  };

  const options: [string, string][] = [
    ...(partIds.length > 1 ? [[SELECTED, draftName(document, partIds)] as [string, string]] : []),
    ...free.map((id): [string, string] => [id, nameOf(document, id)]),
  ];
  return (
    <PanelSection title={bodies.length === 0 ? 'Make a part move' : 'Make another part move'} testId="motion-setup">
      <div className="panel__form">
        <LabeledSelect
          label="Part that moves"
          value={partIds.length > 1 ? SELECTED : (partIds[0] ?? '')}
          options={options}
          {...(partIds.length === 0 ? { blankLabel: 'Choose a part…' } : {})}
          testId="motion-part"
          onChange={(id) => {
            if (id === SELECTED) return;
            choose(id === '' ? [] : [id]);
            setAxis(null);
          }}
        />
        <Segmented label="How it moves" options={MOTIONS} value={motion} onChange={setMotion} />
        {motion !== 'free' && (
          <>
            {bodies.length > 0 && (
              <LabeledSelect
                label="Mounted on"
                value={mountId}
                options={[[GROUND, 'A fixed frame'], ...bodies.map(({ id, name }): [string, string] => [id, name ?? id])]}
                testId="motion-mount"
                onChange={setMount}
              />
            )}
            <div className="field">
              <span className="field__label">{turning ? 'Turns on' : 'Slides along'}</span>
              <button
                type="button"
                className="btn btn--sm"
                data-testid="motion-pick-axis"
                aria-pressed={picking}
                disabled={partIds.length === 0}
                onClick={() => {
                  choose(partIds);
                  startPicking();
                }}
              >
                {picking ? 'Click on the model…' : shownAxis === null ? 'Click a hole or shaft' : 'Click another'}
              </button>
            </div>
            <p className="study-note" data-testid="motion-axis">
              {shownAxis === null ? 'Or through its middle: ' : `The axis is ${directionName(shownAxis.direction)}. Through its middle: `}
              {(['x', 'y', 'z'] as const).map((name) => (
                <button
                  key={name}
                  type="button"
                  className="btn btn--ghost btn--sm"
                  disabled={partIds.length === 0}
                  onClick={() => setAxis(middleAxis(document, partIds, name))}
                >
                  {name === 'z' ? 'Vertical (Z)' : `Along ${name.toUpperCase()}`}
                </button>
              ))}
            </p>
            <Segmented label="What drives it" options={DRIVES} value={drive} onChange={setDrive} />
            {drive === 'motor' && (
              <>
                <LabeledInput
                  label={turning ? 'Speed (turns per minute)' : 'Speed (mm per second)'}
                  type="number"
                  value={speed}
                  title="A negative speed goes the other way"
                  onChange={setSpeed}
                  testId="motion-speed"
                />
                <LabeledInput
                  label={turning ? 'Strength: most torque (N·m)' : 'Strength: most force (N)'}
                  type="number"
                  value={strength}
                  title="From the data sheet of the motor"
                  onChange={setStrength}
                  testId="motion-strength"
                />
              </>
            )}
          </>
        )}
        {problem !== null && <p className="study-note">{problem}</p>}
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={problem !== null}
          title={problem ?? motionTitle(document, draft)}
          data-testid="motion-add"
          onClick={commit}
        >
          Make it move
        </button>
      </div>
    </PanelSection>
  );
}
