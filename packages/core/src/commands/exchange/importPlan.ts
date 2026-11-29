/** The plan of an exchange import (glTF, USD): what to create, in scene order, before any id is minted or texture stored. */

import type { Appearance } from '../../model/appearance';
import type { CameraFields, LightFields } from '../../model/sceneKinds';
import type { Vec3 } from '../../model/types';

/** glTF texture coordinates (u', v') = (a u + c v + e, b u + d v + f). */
export type UvAffine = readonly [number, number, number, number, number, number];

/** One appearance of a file; texture references are placeholders `"<image>|<srgb|linear>"` resolved to document texture ids when the images are stored. */
export interface MaterialSpec {
  /** `#rrggbb` of the base colour (entity colour). */
  readonly color: string;
  readonly appearance: Appearance;
  readonly uv: UvAffine | null;
}

export interface MaterialWarning {
  readonly code: string;
  readonly message: string;
}

/** One triangle mesh to create: indexed, in the frame of its owner (world for a body, the prototype frame for a component child). */
export interface PlannedBody {
  readonly name: string;
  readonly color: string;
  readonly positions: number[];
  readonly indices: number[];
  /** 2 per vertex / 3 per vertex when the file has them. */
  readonly uvs?: number[];
  readonly normals?: number[];
  /** Index into `ScenePlan.materials`, or null. */
  readonly material: number | null;
}

/** A prototype shared by every instance of one mesh / prototype prim. */
export interface PlannedComponent {
  readonly name: string;
  readonly bodies: readonly PlannedBody[];
}

/** What the file places, in scene order. */
export type Placement =
  | { readonly kind: 'body'; readonly body: PlannedBody }
  | {
      readonly kind: 'instance';
      readonly component: PlannedComponent;
      readonly position: Vec3;
      readonly rotation: Vec3;
      readonly scale: Vec3;
    };

/** One prototype placed many times from a packed transform table (a USD PointInstancer): becomes a document instance array, not entities. */
export interface PlannedArray {
  readonly name: string;
  readonly component: PlannedComponent;
  /** Per-axis scale shared by every member. */
  readonly scale: Vec3;
  /** `count x INSTANCE_STRIDE` finite float64: position xyz, Euler XYZ rotation per member. */
  readonly table: Float64Array;
}

/** A named node with geometry below it: the placements `[from, to)` it holds (children's ranges nest inside). */
export interface PlannedGroup {
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

/** A light or camera of the file, placed in world space. */
export type PlannedObject =
  | {
      readonly kind: 'light';
      readonly name: string | undefined;
      readonly fields: LightFields;
      readonly position: Vec3;
      readonly rotation: Vec3;
    }
  | {
      readonly kind: 'camera';
      readonly name: string | undefined;
      readonly fields: CameraFields;
      readonly position: Vec3;
      readonly rotation: Vec3;
    };

export interface ScenePlan {
  readonly placements: readonly Placement[];
  readonly components: readonly PlannedComponent[];
  readonly groups: readonly PlannedGroup[];
  /** Instance arrays (not placements: no entity, no group membership). Absent = none. */
  readonly arrays?: readonly PlannedArray[];
  readonly materials: readonly MaterialSpec[];
  readonly objects: readonly PlannedObject[];
  readonly warnings: readonly MaterialWarning[];
  readonly triangleCount: number;
  /** Primitives that are not triangle lists (points, lines, strips, fans) and instances that cannot be placed (zero scale). */
  readonly skippedPrimitives: number;
  readonly skippedInstances: number;
}
