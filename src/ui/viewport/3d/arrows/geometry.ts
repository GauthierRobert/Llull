// Unit geometries of the arrow system, shared by every glyph (scaled per use, never rebuilt, never disposed). All point along +Y.

import * as THREE from 'three';

const SEGMENTS = 32;

/** Cone head of radius 1 and height 1, base at y = 0, tip exactly at y = 1, with a softened base edge. */
const headProfile = [
  [0, 0],
  [0.86, 0],
  [0.97, 0.025],
  [1, 0.07],
  [0.95, 0.12],
  [0.07, 0.965],
  [0.03, 0.99],
  [0, 1],
].map(([r, y]) => new THREE.Vector2(r, y));

export const HEAD_GEOMETRY: THREE.BufferGeometry = new THREE.LatheGeometry(headProfile, SEGMENTS);
/** Open cylinder of radius 1 from y = 0 to y = 1. */
export const SHAFT_GEOMETRY: THREE.BufferGeometry = new THREE.CylinderGeometry(1, 1, 1, 20, 1, true).translate(0, 0.5, 0);
/** Unit sphere: rounded tails, pins and dots. */
export const DOT_GEOMETRY: THREE.BufferGeometry = new THREE.SphereGeometry(1, 24, 16);
