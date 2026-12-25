// 3D perspective viewport: one <Canvas frameloop="demand"> repainted by store invalidators; quality tier scales
// shadows/environment. Entities + gizmo sit in a group offset by -renderOrigin (float32-safe floating origin).

import { Suspense, useCallback, useMemo, useState } from 'react';
// First among the three.js imports: its three-mesh-bvh typings must win over drei's older copy.
import { DocumentLoadSettled } from '../DocumentLoadSettled';
import { ViewActivity } from '../ViewActivity';
import { ensureBvhSetup } from './bvhSetup';
import { VIEWPORT_FOV_DEGREES } from '@core/model/viewport';
import { Canvas } from '@react-three/fiber';
import { OrbitControls, Grid, PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import { type GizmoMode, useStore, useToolStore } from '@ui/store';
import { Entities } from './Entities';
import { useFlowDrawn } from './cfd/flowCovered';
import { PlantCameraProvider } from './plant/PlantCameraProvider';
import { TransformGizmo } from './TransformGizmo';
import { ViewCube } from './viewCube/ViewCube';
import { ViewCubeSync } from './viewCube/ViewCubeSync';
import { DimensionLens } from './DimensionLens';
import { PmiLayer } from './PmiLayer';
import { ViewOptionsToggle } from './ViewOptionsToggle';
import { useChromeStore } from '@ui/store/chromeStore';
import { RenderOriginSyncer } from '../RenderOriginSyncer';
import { ViewPresetsOverlay } from './ViewPresets';
import { CameraBridge } from './cameraBridge';
import { MeasureBBoxWireframe } from './MeasureBBoxWireframe';
import { ClippingPlane } from './ClippingPlane';
import { ViewportControls } from './ViewportControls';
import { AnimationPlayer } from './AnimationPlayer';
import { KeyframePlayer } from './keyframes/KeyframePlayer';
import { KeyframeTimeline } from './keyframes/KeyframeTimeline';
import { DynamicsPlayer } from './DynamicsPlayer';
import { useEdgeLines, useRenderQuality } from './useRenderQuality';
import { HighQualityEffects } from './effects/HighQualityEffects';
import { NavigationController, WALKABLE_GROUP_NAME } from './navigation/NavigationController';
import { useNavigationStore } from '@ui/store/navigationStore';
import { AdaptiveClipping, CameraReactor, sphericalToCartesian } from './CameraRig';
import { CadCameraControls } from './navigation/CadCameraControls';
import { CadKeyNavigation } from './navigation/CadKeyNavigation';
import { GROUND_PLANE_ROTATION, SceneLighting } from './SceneLighting';
import { SiteSky } from './SiteSky';
import { SceneEnvironment, useEnvironmentLook } from './appearance/SceneEnvironment';
import { CANVAS_DPR_RANGE, RenderRig } from './RenderRig';
import { CaptureRig } from './capture/CaptureRig';
import { MechanismOverlay } from './MechanismOverlay';
import { DynamicsLoadsOverlay } from './DynamicsLoadsOverlay';
import { AeroOverlay } from './aero/AeroOverlay';
import { FlightOverlay } from './flight/FlightOverlay';
import { StructuralOverlay } from './structural/StructuralOverlay';
import { PointClouds } from './PointClouds';
import { FindingsOverlay } from './findings/FindingsOverlay';
import { PortGlyphOverlay } from './ports/PortGlyphOverlay';
import { PipeMarkerOverlay } from './pipeMarkers/PipeMarkerOverlay';
import { PipeStressOverlay } from './pipeStress/PipeStressOverlay';
import { useViewportPalette } from '@ui/viewport/viewportPalette';
import { ExplodePreviewInvalidator, StoreInvalidator, ViewportStoreInvalidator } from '../StoreInvalidator';
import { LiveFxCamera } from '../liveFx/LiveFxCamera';
import { ScreenAnchorOverlay } from '../screenAnchor/ScreenAnchorOverlay';
import { FocusOverlay } from '../FocusOverlay';
import { FocusBanner } from '../FocusBanner';
import { AnalysisOverlay } from './analysis/AnalysisOverlay';
import { AnalysisLegend } from './analysis/AnalysisLegend';
import { CfdOverlay } from './cfd/CfdOverlay';
import { CfdLegend } from './cfd/CfdLegend';
import { SweepFramesOverlay } from './analysis/SweepFramesOverlay';
import { DeformOverlay } from './overlays/DeformOverlay';
import { ImplicitGpuPreview } from './implicitPreview/ImplicitGpuPreview';
import { WrapOverlay } from './overlays/WrapOverlay';
import { BlendOverlay } from './overlays/BlendOverlay';
import { type PanelFocus, useFocusStore } from '@ui/store/focusStore';
import { zoomToFocus } from './zoomToFocus';
import { FeatureSessionLayer } from './manipulators/FeatureSessionLayer';
import { CageEditLayer } from './cage/CageEditLayer';
import { FaceEditLayer } from './faceEdit/FaceEditLayer';
import { FaceEditBar } from './faceEdit/FaceEditBar';
import { AxisPickLayer } from './studyPick/AxisPickLayer';
import { StudyPickLayer } from './studyPick/StudyPickLayer';
import { NurbsNetLayer } from './nurbsNet/NurbsNetLayer';
import { NurbsNetBar } from './nurbsNet/NurbsNetBar';
import { RemotePreviewLayer } from './preview/RemotePreviewLayer';
import { FootprintPreviewLayer } from './preview/FootprintPreviewLayer';
import { CageEditBar } from './cage/CageEditBar';
import { ReviewViewportLayer } from './review/ReviewViewportLayer';
import { MarkupOverlay } from './review/MarkupOverlay';
import { SpaceMouseControl } from '@ui/input/SpaceMouseControl';

// Idempotent, StrictMode-safe.
ensureBvhSetup();

interface SceneContentsProps {
  /** False while a gizmo drag is in progress. */
  orbitEnabled: boolean;
  gizmoMode: GizmoMode;
  onDraggingChanged: (dragging: boolean) => void;
}

function SceneContents({ orbitEnabled, gizmoMode, onDraggingChanged }: SceneContentsProps): React.ReactElement {
  const renderOrigin = useStore((s) => s.renderOrigin);
  const orbiting = useNavigationStore((s) => s.mode === 'orbit');

  const quality = useRenderQuality();
  const edges = useEdgeLines();
  const ambientOcclusion = quality.ambientOcclusion;
  const effects = edges || ambientOcclusion;
  const palette = useViewportPalette();
  const flowDrawn = useFlowDrawn();
  // `doc.appearance.environment` (RV-M2): background colour / HDR; absent = today's palette background.
  const environment = useEnvironmentLook(palette.background);
  // An HDR backdrop is drawn with the effect chain on too (BackgroundOutputPass keeps an image background, tone-mapped with the scene).
  const hdrBackground = environment.hdr;

  // Initial camera only: CameraReactor applies later changes imperatively.
  const [initialCamera] = useState(() => {
    const cam = useStore.getState().document.camera;
    return {
      position: sphericalToCartesian(cam.target, cam.azimuth, cam.polar, cam.distance),
      target: new THREE.Vector3(cam.target[0], cam.target[1], cam.target[2]),
    };
  });

  // Small float32 positions (no jitter); raycasts resolve in world space through matrixWorld, so picking stays correct.
  const groupOffset = useMemo(() => new THREE.Vector3(-renderOrigin[0], -renderOrigin[1], -renderOrigin[2]), [renderOrigin]);

  return (
    <>
      {!hdrBackground && <color attach="background" args={[environment.look.background]} />}
      <SceneEnvironment look={environment.look} hdrBackground={hdrBackground} />

      {/* up={[0,0,1]}: world up is +Z (right-handed, Z-up document convention); OrbitControls
          orbits about the camera's up. */}
      <PerspectiveCamera makeDefault fov={VIEWPORT_FOV_DEGREES} near={0.01} far={1e8} position={initialCamera.position} up={[0, 0, 1]} />
      <OrbitControls
        makeDefault
        target={initialCamera.target}
        minDistance={0}
        maxDistance={Infinity}
        enableDamping={false}
        enableRotate={false}
        enableZoom={false}
        enablePan={false}
        enabled={orbitEnabled && orbiting}
      />
      {/* The gestures (orbit about the cursor, zoom to the cursor, grab pan, right-drag look) and the first-person keys: OrbitControls
          above only holds the target. */}
      <CadCameraControls />
      <CadKeyNavigation />
      <NavigationController />

      <CameraReactor />

      <StoreInvalidator />

      <ViewportStoreInvalidator />
      <ExplodePreviewInvalidator />

      <RenderOriginSyncer />
      <AdaptiveClipping />

      <CameraBridge />

      <LiveFxCamera />

      <ClippingPlane />

      <KeyframePlayer />
      <AnimationPlayer />
      <DynamicsPlayer />

      <SceneLighting
        quality={quality}
        contactShadowOpacity={palette.contactShadowOpacity}
        groundShadowOpacity={palette.groundShadowOpacity}
      />

      <SiteSky />

      <Grid
        visible={!flowDrawn}
        args={[40, 40]}
        cellSize={1}
        cellThickness={0.5}
        cellColor={palette.gridCell}
        sectionSize={5}
        sectionThickness={1}
        sectionColor={palette.gridSection}
        fadeDistance={80}
        fadeStrength={1.5}
        position={[0, 0, 0]}
        rotation={GROUND_PLANE_ROTATION}
        userData={{ noEdges: true, captureExclude: true }}
        infiniteGrid
      />

      <group position={groupOffset}>
        <group name={WALKABLE_GROUP_NAME}>
          <PlantCameraProvider>
            <Entities />
          </PlantCameraProvider>
        </group>
        <PointClouds />
        {/* Editing helpers, not the model: a capture_viewport frame leaves them out (capture/frameMask.ts). */}
        <group userData={{ captureExclude: true }}>
          <TransformGizmo mode={gizmoMode} onDraggingChanged={onDraggingChanged} />
          <FeatureSessionLayer />
          <CageEditLayer onDraggingChanged={onDraggingChanged} />
          <FaceEditLayer />
          <StudyPickLayer />
          <AxisPickLayer />
          <NurbsNetLayer />
          <RemotePreviewLayer />
          <FootprintPreviewLayer />
          <MeasureBBoxWireframe />
        </group>
        <MechanismOverlay />
        <DynamicsLoadsOverlay />
        <AeroOverlay />
        <FlightOverlay />
        <StructuralOverlay />
        <FindingsOverlay />
        <PortGlyphOverlay />
        <PipeMarkerOverlay />
        <PipeStressOverlay />
        <DimensionLens />
        <PmiLayer />
        <AnalysisOverlay />
        <CfdOverlay />
        <SweepFramesOverlay />
        <DeformOverlay />
        <ImplicitGpuPreview />
        <WrapOverlay />
        <BlendOverlay />
        <FocusOverlay />
        <ReviewViewportLayer />
      </group>

      {/* Last: its useFrame must run after every pose writer (see RenderRig). */}
      <RenderRig />
      <CaptureRig />
      {effects && <HighQualityEffects edges={edges} ambientOcclusion={ambientOcclusion} />}

      <ViewCubeSync />
    </>
  );
}

const zoomToHighlight = (focus: PanelFocus): void => zoomToFocus(useStore.getState().document, focus);

export function Viewport3D(): React.ReactElement {
  const clearSelection = useStore((s) => s.clearSelection);
  const gizmoMode = useToolStore((s) => s.gizmoMode);
  const viewOptionsOpen = useChromeStore((s) => s.viewOptionsOpen);

  const [orbitEnabled, setOrbitEnabled] = useState(true);

  const handleDraggingChanged = useCallback((dragging: boolean): void => {
    setOrbitEnabled(!dragging);
  }, []);

  const handlePointerMissed = useCallback((): void => {
    clearSelection();
    useFocusStore.getState().setFocus(null);
  }, [clearSelection]);

  return (
    <div className="viewport-3d-wrapper">
      <Canvas
        frameloop="demand"
        shadows
        gl={{ antialias: true, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.1 }}
        dpr={CANVAS_DPR_RANGE}
        style={{ width: '100%', height: '100%' }}
        onPointerMissed={handlePointerMissed}
      >
        <ViewActivity view="3d">
          <Suspense fallback={null}>
            <SceneContents orbitEnabled={orbitEnabled} gizmoMode={gizmoMode} onDraggingChanged={handleDraggingChanged} />
          </Suspense>
          <DocumentLoadSettled />
        </ViewActivity>
      </Canvas>

      <ScreenAnchorOverlay />
      <ViewCube />
      <MarkupOverlay />
      <div className="feature-chips">
        <CageEditBar />
        <FaceEditBar />
        <NurbsNetBar />
      </div>
      <SpaceMouseControl />
      <FocusBanner onZoom={zoomToHighlight} />
      <AnalysisLegend />
      <KeyframeTimeline />
      <CfdLegend />
      <ViewOptionsToggle />
      {viewOptionsOpen && (
        <>
          <ViewPresetsOverlay />
          <ViewportControls />
        </>
      )}
    </div>
  );
}
