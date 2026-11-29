/** 2D modify: explode, offset, trim, extend, fillet, chamfer, vertex editing. */

import { commandCatalog } from '../schema';
import { explodePolyline, offset2D } from './basic';
import { trim, extend } from './trimExtend';
import { editVertices } from './editVertices';
import { fillet2D, chamfer2D } from './corners';

export const modify2dCommands = commandCatalog(explodePolyline, offset2D, trim, extend, fillet2D, chamfer2D, editVertices);
