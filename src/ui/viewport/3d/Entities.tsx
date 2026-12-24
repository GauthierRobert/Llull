// `document.order` → one render branch per `kind` (L7). Batchable kinds (grouping.ts) draw through InstancedRenderer;
// animated, finished (textured) and decaled entities take the per-entity path. A click also toggles the entity's
// `trigger:'click'` animations (directly or via a group).

import { memo, useCallback, useLayoutEffect, useMemo } from 'react';
import type { CadDocument, Entity, EntityId, InstanceEntity, SolidKind } from '@core/model/types';
import type { DocumentLink } from '@core/model/documentLink';
import { hiddenLinkInstances, linksByInstance, tiledLinkInstances, visibleMembers, withLinkAppearance } from './links/linkView';
import { LinkTileSets } from './links/LinkTileSets';
import { useStore, useViewportStore } from '@ui/store';
import { useSelectionSet } from '@ui/store/selectionHooks';
import { animatedEntityIds, dynamicEntityIds, findClickAnimationsForEntity } from './animationClickHelpers';
import { isEntityOnLockedLayer, isEntityVisible } from '@ui/viewModel/entityVisibility';
import { DecalOverlay } from './entities/DecalOverlay';
import { TextMesh } from './entities/TextMesh';
import { NurbsCurveLine } from './entities/NurbsCurveLine';
import { NurbsSurfaceMesh } from './entities/NurbsSurfaceMesh';
import { SOLID_MESHES, type SolidMeshBranch } from './entities/solidMeshes';
import { LightObject } from './lights/LightObject';
import { CameraObject } from './lights/CameraObject';
import { Shape2DRenderer } from '../2d/Shape2DRenderer';
import { isBatchable, groupEntitiesForInstancing } from './grouping';
import { useDragPreviewStore } from './dragPreviewStore';
import { InstancedRenderer } from './InstancedRenderer';
import { ComponentInstancedRenderer } from './ComponentInstancedRenderer';
import { NO_COMPONENT_BATCHES, planComponentBatches } from './componentInstancePlan';
import { InstanceArrayRenderer } from './instanceArray/InstanceArrayRenderer';
import { useFlowCoveredIds } from './cfd/flowCovered';
import { visibleInstanceArrays } from './instanceArray/arrayVisibility';
import { PlantBatchRenderer } from './plant/PlantBatchRenderer';
import { usePlantCoverage } from './plant/usePlantCoverage';
import { usePlantPlan } from './plant/usePlantPlan';
import { useGhostStore } from '@ui/store/ghostStore';
import { useTintStore } from '@ui/store/tintStore';
import { GridAnnotations3D } from './GridAnnotations3D';
import { GRID_LAYER_NAME } from './gridAnnotations';
import { expandInstance } from '@core/geometry/instanceExpansion';
import { ruleAppearance } from '@core/model/appearance';
import { needsOwnSurface } from './appearance/surfacePlan';
import { activeExplodeOffsets, withExplodeShift } from '@core/geometry/explodedOffsets';
import { useExplodePreviewStore } from '@ui/store/explodePreviewStore';
import { PreviewShiftGroup } from './explode/PreviewShiftGroup';
import type { PbrMaterial } from './useMaterialProps';
import { assignedMaterialClassIn } from '@core/geometry/materialClasses';
import { entityPbrMaterial } from './review/materialClassAppearance';
import { useTransitioningIds } from '@ui/store/transitioningIds';
import { LiveTransitionGroup } from '../liveFx/LiveTransitionGroup';
import { type GhostRenderer, LiveFxLayer } from '../liveFx/LiveFxLayer';
import { useImplicitPreviewStore } from '@ui/store/implicitPreviewStore';
import { PreviewLayer, type RenderPreviewEntity } from './preview/PreviewLayer';

/** Nested link components (`<main>.<source>`) are followed this deep at most (a guard, never reached by a valid link). */
const MAX_LINK_NESTING = 8;

/**
 * Expands an instance; every sub-mesh click selects the INSTANCE id so it moves as a unit. A linked document applies its overrides: hidden
 * members of the main component are skipped, an appearance override replaces every member's appearance, nested source components are drawn.
 */
function InstanceEntityRenderer({
  instance,
  components,
  selected,
  onSelect,
  link,
  depth = 0,
}: {
  instance: InstanceEntity;
  components: CadDocument['components'];
  selected: boolean;
  onSelect: (id: EntityId, additive: boolean) => void;
  link?: DocumentLink | undefined;
  depth?: number;
}): React.ReactElement | null {
  const component = components[instance.componentId];

  const handleSubSelect = useCallback(
    (_childId: EntityId, additive: boolean): void => {
      onSelect(instance.id, additive);
    },
    [instance.id, onSelect],
  );

  const expandedEntities = useMemo(
    () => (component ? expandInstance(instance, visibleMembers(component, link)).map((entity) => withLinkAppearance(entity, link)) : []),
    [component, instance, link],
  );

  if (!component || expandedEntities.length === 0) return null;

  return (
    <group name={`instance-${instance.id}`}>
      {expandedEntities.map((entity) =>
        entity.kind === 'instance' ? (
          link !== undefined && depth < MAX_LINK_NESTING ? (
            <InstanceEntityRenderer
              key={entity.id}
              instance={entity}
              components={components}
              selected={selected}
              onSelect={handleSubSelect}
              link={link}
              depth={depth + 1}
            />
          ) : null
        ) : (
          <EntityRenderer key={entity.id} entity={entity} selected={selected} onSelect={handleSubSelect} />
        ),
      )}
    </group>
  );
}

/** Memoized: only `instance` entities get `components`, so a selection change does not re-render every branch. */
const EntityRenderer = memo(function EntityRenderer({
  entity,
  selected,
  onSelect,
  pbrMaterial,
  components,
  link,
}: {
  entity: Entity;
  selected: boolean;
  onSelect: (id: EntityId, additive: boolean) => void;
  pbrMaterial?: PbrMaterial | undefined;
  components?: CadDocument['components'] | undefined;
  link?: DocumentLink | undefined;
}): React.ReactElement | null {
  if (entity.kind in SOLID_MESHES) {
    const Mesh = SOLID_MESHES[entity.kind as SolidKind] as SolidMeshBranch<Entity>;
    const mesh = <Mesh entity={entity} selected={selected} onSelect={onSelect} pbrMaterial={pbrMaterial} />;
    if (entity.decals === undefined) return mesh;
    return (
      <>
        {mesh}
        <DecalOverlay entity={entity} />
      </>
    );
  }
  switch (entity.kind) {
    case 'text':
      return <TextMesh entity={entity} selected={selected} onSelect={onSelect} />;
    case 'nurbs_curve':
      return <NurbsCurveLine entity={entity} selected={selected} />;
    case 'nurbs_surface':
      return <NurbsSurfaceMesh entity={entity} selected={selected} onSelect={onSelect} pbrMaterial={pbrMaterial} />;
    case 'light':
      return <LightObject entity={entity} selected={selected} onSelect={onSelect} />;
    case 'camera':
      return <CameraObject entity={entity} selected={selected} onSelect={onSelect} />;
    case 'instance':
      if (!components) return null;
      return <InstanceEntityRenderer instance={entity} components={components} selected={selected} onSelect={onSelect} link={link} />;
    default:
      // 2D kinds draw on their own work plane through the 2D view's renderers (L7).
      return <Shape2DRenderer entity={entity} selected={selected} />;
  }
});

const noopSelect = (): void => undefined;
/** No body is drawn by the GPU preview (stable reference while the preview is off). */
const NO_COVERAGE: ReadonlySet<EntityId> = new Set();
const NO_GPU_BODIES: Readonly<Record<string, true>> = {};

/** Hologram of the previous version (removed / remotely reshaped) through the same render branch. */
const renderGhost3D: GhostRenderer = (ghost) => (
  <EntityRenderer
    entity={ghost.entity}
    selected={false}
    onSelect={noopSelect}
    components={ghost.entity.kind === 'instance' ? ghost.document.components : undefined}
  />
);

/** A dry-run result entity, drawn by its normal render branch (the layer then swaps in translucent materials). */
const renderPreviewEntity: RenderPreviewEntity = (entity) => (
  <EntityRenderer key={entity.id} entity={entity} selected={false} onSelect={noopSelect} />
);

export function Entities(): React.ReactElement {
  const document = useStore((s) => s.document);
  const { order, entities, layers, materials, animations, groups, dynamics, display } = document;
  const selectionSet = useSelectionSet();

  const select = useStore((s) => s.select);
  const toggleSelection = useStore((s) => s.toggleSelection);

  const hiddenEntityIds = useViewportStore((s) => s.hiddenEntityIds);
  const hiddenLayerIds = useViewportStore((s) => s.hiddenLayerIds);
  const gpuDrawn = useImplicitPreviewStore((s) => (s.enabled ? s.drawn : NO_GPU_BODIES));
  const flowCovered = useFlowCoveredIds();
  const toggleClickAnimation = useViewportStore((s) => s.toggleClickAnimation);
  // Entities mid live-transition leave their instanced batch for the per-entity path (own matrix + materials).
  const transitions = useTransitioningIds();
  // Ghosted solids (a painted FEA result stands in for them) also take the per-entity path: their own see-through material.
  const ghosted = useGhostStore((s) => s.ghostedIds);
  const tints = useTintStore((s) => s.tints);

  const handleSelect = useCallback(
    (id: EntityId, additive: boolean): void => {
      const { entities, layers } = useStore.getState().document;
      const picked = entities[id];
      if (picked !== undefined && isEntityOnLockedLayer(picked, layers)) return;
      if (additive) toggleSelection(id);
      else select([id]);

      const { animations, groups } = useStore.getState().document;
      for (const animationId of findClickAnimationsForEntity(id, animations, groups)) {
        toggleClickAnimation(animationId);
      }
    },
    [select, toggleSelection, toggleClickAnimation],
  );

  // Instance arrays (members are not entities: no selection id, a click only reports the member and clears the selection).
  const visibleArrays = useMemo(
    () => visibleInstanceArrays(document.instanceArrays, layers, hiddenLayerIds),
    [document.instanceArrays, layers, hiddenLayerIds],
  );
  const handleMemberPick = useCallback(
    (memberId: string, additive: boolean): void => {
      if (additive) toggleSelection(memberId);
      else select([memberId]);
    },
    [select, toggleSelection],
  );

  // Active exploded view: bodies are drawn at their placement + offset at the committed scale (only the exploded entities get a shifted copy,
  // and only when the view changes), so they stay in their batches. The slider preview is a pure translation on top (explode/previewShift).
  const { explodedViews, activeExplodedView } = document;
  const explodeOffsets = useMemo(() => activeExplodeOffsets(explodedViews, activeExplodedView), [explodedViews, activeExplodedView]);
  const unitExplodeOffsets = useMemo(() => activeExplodeOffsets(explodedViews, activeExplodedView, 1), [explodedViews, activeExplodedView]);
  const drawnScale = activeExplodedView?.scale ?? 1;
  const publishExplode = useExplodePreviewStore((s) => s.publishRendered);
  useLayoutEffect(() => publishExplode(unitExplodeOffsets, drawnScale), [publishExplode, unitExplodeOffsets, drawnScale]);
  const drawnEntities = useMemo(() => withExplodeShift(entities, explodeOffsets), [entities, explodeOffsets]);
  const drawnDocument = useMemo(
    () => (drawnEntities === entities ? document : { ...document, entities: drawnEntities }),
    [document, entities, drawnEntities],
  );

  // Linked documents: a hidden link draws nothing; a tiled link is drawn by LinkTileSets instead of its members.
  const linkByInstance = useMemo(() => linksByInstance(document.links), [document.links]);
  const hiddenLinks = useMemo(() => hiddenLinkInstances(linkByInstance), [linkByInstance]);
  const tiledInstances = useMemo(() => tiledLinkInstances(linkByInstance), [linkByInstance]);
  const tiledLinks = useMemo(
    () =>
      order.flatMap((id) => {
        const instance = entities[id];
        const link = linkByInstance.get(id);
        return instance?.kind === 'instance' &&
          link !== undefined &&
          tiledInstances.has(id) &&
          isEntityVisible(instance, layers, hiddenLayerIds, hiddenEntityIds)
          ? [{ instance, link }]
          : [];
      }),
    [order, entities, linkByInstance, tiledInstances, layers, hiddenLayerIds, hiddenEntityIds],
  );

  const visibleEntities = useMemo(
    () =>
      order
        .map((id) => drawnEntities[id])
        .filter(
          (entity): entity is Entity =>
            entity !== undefined &&
            isEntityVisible(entity, layers, hiddenLayerIds, hiddenEntityIds) &&
            !(entity.id in gpuDrawn) &&
            !flowCovered.includes(entity.id) &&
            !hiddenLinks.has(entity.id) &&
            !tiledInstances.has(entity.id),
        ),
    [order, drawnEntities, layers, hiddenLayerIds, hiddenEntityIds, gpuDrawn, flowCovered, hiddenLinks, tiledInstances],
  );

  const appearanceRules = document.appearance?.rules;
  // A rule look the plant batch draws as a bucket (colour, metalness, roughness): only one with image maps or light effects needs its own path.
  const hasFinish = useCallback(
    (entity: Entity): boolean =>
      entity.decals !== undefined ||
      entity.appearance !== undefined ||
      needsOwnSurface(ruleAppearance(appearanceRules, entity)) ||
      (entity.materialId !== undefined &&
        (materials[entity.materialId]?.finish !== undefined || materials[entity.materialId]?.appearance !== undefined)),
    [materials, appearanceRules],
  );
  // Below plant scale, a rule-styled solid is drawn by its own mesh (the instancing batches carry no per-batch appearance).
  const ruleStyled = useCallback((entity: Entity): boolean => ruleAppearance(appearanceRules, entity) !== undefined, [appearanceRules]);
  const animatedIds = useMemo(
    () => new Set([...animatedEntityIds(animations, groups), ...dynamicEntityIds(dynamics)]),
    [animations, groups, dynamics],
  );
  // Entities a gizmo drag is previewing need an object of their own.
  const dragged = useDragPreviewStore((s) => s.ids);
  // Plant-scale scenes: the plan renderer owns every plain solid it can draw; the per-entity path keeps the rest (and anything it must
  // draw itself: animated, finished, transitioning, ghosted, hidden; tints are read by the batch colour buffers).
  const visibleIds = useMemo(() => new Set(visibleEntities.map((entity) => entity.id)), [visibleEntities]);
  const needsOwnPath = useCallback(
    (entity: Entity): boolean =>
      !visibleIds.has(entity.id) ||
      animatedIds.has(entity.id) ||
      dragged.has(entity.id) ||
      hasFinish(entity) ||
      transitions.has(entity.id) ||
      ghosted.has(entity.id),
    [visibleIds, animatedIds, dragged, hasFinish, transitions, ghosted],
  );
  const plant = usePlantCoverage(drawnDocument, needsOwnPath);
  // The plan is computed in this render, for exactly this scene: until one exists (no camera, zero-size canvas) the per-entity path draws everything.
  const plantPlan = usePlantPlan(plant.scene);
  const plantCovered = plantPlan === null ? NO_COVERAGE : plant.covered;
  const perEntityCandidates = useMemo(
    () => (plantCovered.size === 0 ? visibleEntities : visibleEntities.filter((entity) => !plantCovered.has(entity.id))),
    [visibleEntities, plantCovered],
  );
  const batches = useMemo(
    () =>
      groupEntitiesForInstancing(
        perEntityCandidates.filter(
          (entity) =>
            !animatedIds.has(entity.id) &&
            !dragged.has(entity.id) &&
            !hasFinish(entity) &&
            !ruleStyled(entity) &&
            !transitions.has(entity.id) &&
            !ghosted.has(entity.id) &&
            !tints.has(entity.id),
        ),
        materials,
        (entity) => {
          const cls = assignedMaterialClassIn(display, entity.id);
          return cls === undefined ? undefined : { metalness: cls.metalness, roughness: cls.roughness };
        },
      ),
    [perEntityCandidates, animatedIds, dragged, materials, display, hasFinish, ruleStyled, transitions, ghosted, tints],
  );
  // Pattern members of a component: one InstancedMesh per child solid (tints and selection live in the colour buffer).
  const componentPlan = useMemo(
    () =>
      perEntityCandidates.some((entity) => entity.kind === 'instance')
        ? planComponentBatches(
            perEntityCandidates,
            document.components,
            (instance) =>
              !animatedIds.has(instance.id) &&
              !dragged.has(instance.id) &&
              !hasFinish(instance) &&
              !transitions.has(instance.id) &&
              !ghosted.has(instance.id),
            undefined,
            (child) => !ruleStyled(child),
          )
        : NO_COMPONENT_BATCHES,
    [perEntityCandidates, document.components, animatedIds, dragged, hasFinish, ruleStyled, transitions, ghosted],
  );
  const nonBatchableEntities = useMemo(
    () =>
      perEntityCandidates.filter(
        (entity) =>
          !componentPlan.covered.has(entity.id) &&
          (!isBatchable(entity) ||
            animatedIds.has(entity.id) ||
            dragged.has(entity.id) ||
            hasFinish(entity) ||
            ruleStyled(entity) ||
            transitions.has(entity.id) ||
            ghosted.has(entity.id) ||
            tints.has(entity.id)) &&
          layers[entity.layerId]?.name !== GRID_LAYER_NAME,
      ),
    [perEntityCandidates, componentPlan, animatedIds, dragged, layers, hasFinish, ruleStyled, transitions, ghosted, tints],
  );

  // Memoized so a class-assigned entity keeps one PBR object (the memoized renderer does not re-render on a selection change).
  const pbrById = useMemo(
    () => new Map(nonBatchableEntities.map((entity) => [entity.id, entityPbrMaterial({ display, materials }, entity)] as const)),
    [nonBatchableEntities, display, materials],
  );

  return (
    <group name="entities">
      <GridAnnotations3D document={document} />

      <InstancedRenderer batches={batches} selectionSet={selectionSet} onSelect={handleSelect} />

      <ComponentInstancedRenderer
        plan={componentPlan}
        entities={drawnEntities}
        materials={materials}
        selectionSet={selectionSet}
        onSelect={handleSelect}
      />

      <InstanceArrayRenderer arrays={visibleArrays} document={document} onPickMember={handleMemberPick} />

      {plantPlan !== null && (
        <PlantBatchRenderer
          plan={plantPlan}
          covered={plantCovered}
          entities={drawnEntities}
          materials={materials}
          display={display}
          appearanceRules={appearanceRules}
          selectionSet={selectionSet}
          onSelect={handleSelect}
        />
      )}

      {/* Always wrapped (stable tree): a live transition must not remount the entity's geometry when it starts or ends. */}
      {nonBatchableEntities.map((entity) => (
        <PreviewShiftGroup key={entity.id} entityId={entity.id}>
          <LiveTransitionGroup entity={entity}>
            <EntityRenderer
              entity={entity}
              selected={selectionSet.has(entity.id)}
              onSelect={handleSelect}
              components={entity.kind === 'instance' ? document.components : undefined}
              link={linkByInstance.get(entity.id)}
              pbrMaterial={pbrById.get(entity.id)}
            />
          </LiveTransitionGroup>
        </PreviewShiftGroup>
      ))}

      <LinkTileSets links={tiledLinks} selectionSet={selectionSet} explodeOffsets={explodeOffsets} onSelect={handleSelect} />

      <LiveFxLayer renderGhost={renderGhost3D} />
      <PreviewLayer renderEntity={renderPreviewEntity} />
    </group>
  );
}
