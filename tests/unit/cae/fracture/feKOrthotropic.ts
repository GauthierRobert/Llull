/** Orthotropic-stiffness pieces of the feK fixture: the elastic_orthotropic default set and the Sih-Paris-Irwin near-tip field. */
import { execute } from '@core/commands/registry';
import type { OrthotropicConstants } from '@core/model/materialLaws/elastic';
import type { CadDocument } from '@core/model/types';
import { isIsotropic } from '@cae/fracture/orthotropicMaterial';
import { orthotropicPlane } from '@cae/fracture/orthotropicPlane';
import { westergaardDisplacement, orthotropicDisplacement, type Disp } from './ringFixtures';
import type { Material2D } from '@cae/fracture/williams';

const quantity = (value: number, unit: string): { value: number; unit: string } => ({ value, unit });

/** The steel gets the orthotropic law as its default constitutive set. */
export function withOrthotropicSet(doc: CadDocument, c: OrthotropicConstants): CadDocument {
  const added = execute(doc, 'add_material_model', {
    material: 'steel',
    id: 'ortho',
    model: {
      kind: 'elastic_orthotropic',
      E1: quantity(c.E1, 'MPa'),
      E2: quantity(c.E2, 'MPa'),
      E3: quantity(c.E3, 'MPa'),
      nu12: quantity(c.nu12, '1'),
      nu13: quantity(c.nu13, '1'),
      nu23: quantity(c.nu23, '1'),
      G12: quantity(c.G12, 'MPa'),
      G13: quantity(c.G13, 'MPa'),
      G23: quantity(c.G23, 'MPa'),
    },
    basis: 'company',
    source: { citation: 'synthetic test fixture' },
  }).document;
  return execute(added, 'define_constitutive_set', { material: 'steel', set: { id: 'oset', elastic: 'ortho' }, makeDefault: true })
    .document;
}

/** Westergaard (isotropic) or, for an orthotropic law, the Sih-Paris-Irwin near-tip field of K_I = sigma sqrt(pi) (a = 1 mm) and K_II = `orthotropicKII` in the crack frame (Westergaard when the constants are isotropic). */
export function mechanicalField(
  options: {
    readonly orthotropic?: OrthotropicConstants | undefined;
    readonly orthotropicKII?: number | undefined;
    readonly materialAngleDeg?: number | undefined;
    readonly grid?: { readonly angle?: number | undefined } | undefined;
  },
  sigma: number,
  material: Material2D,
): Disp {
  if (options.orthotropic === undefined || isIsotropic(options.orthotropic)) return westergaardDisplacement(sigma, 1, material);
  const psi = (((options.materialAngleDeg ?? 0) - ((options.grid?.angle ?? 0) * 180) / Math.PI) * Math.PI) / 180;
  const plane = orthotropicPlane(options.orthotropic, material.state, psi);
  if (typeof plane === 'string') return () => [0, 0];
  return orthotropicDisplacement(sigma * Math.sqrt(Math.PI), options.orthotropicKII ?? 0, plane);
}
