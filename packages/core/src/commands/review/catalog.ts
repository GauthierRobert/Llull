/** Model review: interference intents, grounded parts, reviewer dispositions (checks in inspect/ and dynamics/); viewpoints, section boxes, markups, walkthroughs, issues, comments and the issue workflow (plant 09 VIS). */

import { commandCatalog } from '../schema';
import { setReviewDisposition } from './dispositions';
import { setPartGrounded } from './grounding';
import { addConnectionGroup, deleteConnectionGroup, setFastener } from './connections';
import { allowInterference, removeInterferenceIntent } from './intents';
import { deleteViewpoint, listViewpoints, saveViewpoint } from './viewpoints';
import { createWalkthrough, deleteWalkthrough } from './walkthroughs';
import { createReviewIssue, deleteReviewIssue } from './issues';
import { setIssueStatus, reviewActPayload } from './issueStatus';
import { addReviewComment } from './comments';
import { createClashIssues } from './clashIssues';
import { checkReview } from './checkReview';
import { compareToPhoto } from './compareToPhoto';
import { addMarkup, deleteMarkup } from './markups';
import { deleteSectionBox, sectionBoxReport, setActiveSectionBox, setSectionBox } from './sectionBoxes';
import { applyViewpoint, getViewpoint, updateViewpoint } from './viewpointEdit';

export const reviewCommands = commandCatalog(
  allowInterference,
  removeInterferenceIntent,
  setPartGrounded,
  addConnectionGroup,
  deleteConnectionGroup,
  setFastener,
  setReviewDisposition,
  saveViewpoint,
  listViewpoints,
  deleteViewpoint,
  createWalkthrough,
  deleteWalkthrough,
  createReviewIssue,
  deleteReviewIssue,
  getViewpoint,
  updateViewpoint,
  applyViewpoint,
  setSectionBox,
  setActiveSectionBox,
  deleteSectionBox,
  sectionBoxReport,
  addMarkup,
  deleteMarkup,
  addReviewComment,
  setIssueStatus,
  reviewActPayload,
  checkReview,
  createClashIssues,
  compareToPhoto,
);
