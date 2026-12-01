/** The PHY-06 contact and joint commands (plugin `cae`, toolset `analysis`). */

import { commandCatalog } from '@core/commands/schema';
import { contactField } from './contactField';
import { boltedJointCheck } from './boltedJointCommand';
import { hertzContact } from './hertzCommand';
import { jointFromFastenerStack } from './jointFromStack';
import { jointStiffnessFromFe } from './jointStiffnessCommand';
import { lugCheck } from './lugCommand';
import { pinBearingReport, pinInHole } from './pinInHole';
import { interferenceFit } from './interferenceCommand';
import { addContactPair, deleteContactPair, updateContactPair } from './pairCommands';
import { addBoltPretension, deleteBoltPretension } from './pretensionCommands';
import { checkContact, contactReport } from './queries';

export const contactCommands = commandCatalog(
  hertzContact,
  interferenceFit,
  boltedJointCheck,
  addContactPair,
  updateContactPair,
  deleteContactPair,
  addBoltPretension,
  deleteBoltPretension,
  jointFromFastenerStack,
  jointStiffnessFromFe,
  pinInHole,
  lugCheck,
  pinBearingReport,
  contactReport,
  checkContact,
  contactField,
);
