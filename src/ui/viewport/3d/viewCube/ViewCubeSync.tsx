// In-Canvas half of the view cube: turns it with the camera on every rendered frame.

import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { orientCube } from './cubeElement';
import { cubeMatrix } from './viewCubeMath';

const right = new THREE.Vector3();
const up = new THREE.Vector3();
const back = new THREE.Vector3();

export function ViewCubeSync(): null {
  useFrame(({ camera }) => {
    camera.updateMatrixWorld();
    camera.matrixWorld.extractBasis(right, up, back);
    orientCube(cubeMatrix([right.x, right.y, right.z], [up.x, up.y, up.z], [back.x, back.y, back.z]));
  });
  return null;
}
