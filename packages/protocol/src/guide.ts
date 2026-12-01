/** The full `llull guide` text: the modeling conventions plus the contact / flow / flight, material selection and Smart 3D interop sections. */

import { CONVENTIONS_GUIDE as CONVENTIONS_CORE } from './conventions';
import { FLOW_GUIDE_SECTIONS } from './conventionsFlow';
import { INTEROP_GUIDE_SECTION } from './conventionsInterop';
import { MATERIALS_GUIDE_SECTION } from './conventionsMaterials';

export const CONVENTIONS_GUIDE: string = CONVENTIONS_CORE + FLOW_GUIDE_SECTIONS + MATERIALS_GUIDE_SECTION + INTEROP_GUIDE_SECTION;
