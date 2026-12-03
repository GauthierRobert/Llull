import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseConstruction } from '../codes';
import { childrenOf, getConstruction, packageOf, withConstruction } from '../model';

const NAME = 'delete_work_package';

/**
 * @affects doc.systems.construction.packages[id] (removed with its place in the order); the objects it named are not touched
 * @failure unknown package -> CWP_UNKNOWN; a package with child packages -> CWP_HAS_CHILDREN
 */
export const deleteWorkPackage = defineCommand({
  name: NAME,
  description:
    'Delete a work package (its members stay in the model). A package that still has child packages is refused (CWP_HAS_CHILDREN): delete the children first. ' +
    'Returns data = { id }; affected = [id]. Next: work_package_report.',
  params: z.object({ id: z.string().min(1).describe('Package id (define_work_package).') }),
  run: (doc, { id }): CommandResult => {
    const slice = getConstruction(doc);
    if (packageOf(slice, id) === undefined) return refuseConstruction(doc, NAME, 'CWP_UNKNOWN', `no package "${id}"`, [id], ['id']);
    const children = childrenOf(slice, id).map((child) => child.id);
    if (children.length > 0)
      return refuseConstruction(
        doc,
        NAME,
        'CWP_HAS_CHILDREN',
        `${id} still has child packages (${children.join(', ')})`,
        [id, ...children],
        ['id'],
      );
    const { [id]: removed, ...packages } = slice.packages;
    void removed;
    return {
      document: withConstruction(doc, { ...slice, packages, order: slice.order.filter((entry) => entry !== id) }),
      summary: `${NAME}: deleted package ${id}.`,
      affected: [id],
      data: { id },
    };
  },
});
