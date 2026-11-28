/**
 * Core derivation guard LINK_READ_ONLY (RV1 RV-M5, architecture L8): a linked document is a snapshot of another file, so every command except the
 * link commands (and the whole-document / history replacements) is refused when its result changes a linked component, a link record, or removes
 * or redirects the link instance.
 * @invariant a guard is pure; the link instance's own transform (move, rotate, scale) and layer stay editable: placement is the instance's own data
 */

import type { CadDocument, Component, Entity } from '../../model/types';
import type { DerivationGuard, GuardRefusal } from '../derivation';
import { WHOLE_DOCUMENT_REPLACEMENTS } from '../derivation';
import { commandError } from '../noop';
import { LINK_REMEDIATION } from './refusal';

/** The commands that own the link slice. */
const LINK_COMMANDS: ReadonlySet<string> = new Set(['link_document', 'refresh_link', 'set_link_override', 'unlink_document', 'embed_link']);

/** History meta-commands regenerate the whole document by replaying link commands themselves. */
const HISTORY_COMMANDS: ReadonlySet<string> = new Set([
  'replay_history',
  'set_step_suppressed',
  'edit_step_params',
  'reorder_step',
  'delete_step',
  'insert_step',
  'squash_steps',
  'activate_configuration',
]);

/** Commands that run other commands as nested steps and are judged once, on the final document: the link commands they ran leave the transitions `composedViolation` accepts. */
const COMPOSER_COMMANDS: ReadonlySet<string> = new Set(['build_project']);

const sameJson = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

function refusal(reason: string, ids: readonly string[]): GuardRefusal {
  return { reason: `LINK_READ_ONLY — ${reason}`, error: commandError('LINK_READ_ONLY', LINK_REMEDIATION['LINK_READ_ONLY'] as string, ids) };
}

const linkedComponents = (doc: CadDocument): Component[] => Object.values(doc.components).filter((c) => c.linkId !== undefined);

function linkInstanceViolation(previous: CadDocument, next: CadDocument): GuardRefusal | null {
  for (const link of Object.values(previous.links ?? {})) {
    const before = previous.entities[link.instanceId];
    if (before === undefined) continue;
    const after: Entity | undefined = Object.hasOwn(next.entities, link.instanceId) ? next.entities[link.instanceId] : undefined;
    if (after === undefined)
      return refusal(
        `instance ${link.instanceId} places linked document '${link.name}' (${link.id}); use unlink_document to remove the link or embed_link to edit it`,
        [link.instanceId],
      );
    if (after.kind !== 'instance' || after.componentId !== link.componentId)
      return refusal(`instance ${link.instanceId} must keep showing linked component ${link.componentId}`, [link.instanceId]);
  }
  return null;
}

/** What a composer (`build_project`) may do to a link: add one, remove it whole (unlink / embed), change its overrides, or re-read its source (refresh). */
function composedViolation(previous: CadDocument, next: CadDocument): GuardRefusal | null {
  const unchanged = new Set<string>();
  for (const link of Object.values(previous.links ?? {})) {
    const after = Object.hasOwn(next.links ?? {}, link.id) ? next.links?.[link.id] : undefined;
    if (after === undefined) {
      const dangling = linkedComponents(next).find((component) => component.linkId === link.id);
      if (dangling !== undefined) return refusal(`component ${dangling.id} still belongs to removed link ${link.id}`, [dangling.id]);
      continue;
    }
    if (after.name !== link.name || after.componentId !== link.componentId || after.instanceId !== link.instanceId)
      return refusal(`link ${link.id} keeps its name, component and instance`, [link.id]);
    if (sameJson(link.source, after.source) && sameJson(link.tiles, after.tiles)) {
      unchanged.add(link.id);
      for (const component of linkedComponents(previous).filter((c) => c.linkId === link.id)) {
        const now = Object.hasOwn(next.components, component.id) ? next.components[component.id] : undefined;
        if (now === undefined || !sameJson(component, now))
          return refusal(`component ${component.id} belongs to linked document ${link.id} and cannot be edited or removed`, [component.id]);
      }
    }
    const violation = linkInstanceViolation({ ...previous, links: { [link.id]: link } }, next);
    if (violation !== null) return violation;
  }
  for (const component of linkedComponents(next)) {
    const known = component.linkId !== undefined && Object.hasOwn(next.links ?? {}, component.linkId);
    if (!known) return refusal(`component ${component.id} claims a link that does not exist`, [component.id]);
    if (unchanged.has(component.linkId as string) && previous.components[component.id]?.linkId !== component.linkId)
      return refusal(`component ${component.id} would claim to belong to a linked document`, [component.id]);
  }
  return null;
}

function check(
  previous: CadDocument,
  next: CadDocument,
  commandName: string,
  context?: { readonly replaying: boolean },
): GuardRefusal | null {
  if (LINK_COMMANDS.has(commandName) || WHOLE_DOCUMENT_REPLACEMENTS.has(commandName) || HISTORY_COMMANDS.has(commandName)) return null;
  if (context?.replaying === true) return null;
  if (previous.links === undefined && next.links === undefined && linkedComponents(next).length === 0) return null;
  if (COMPOSER_COMMANDS.has(commandName)) return composedViolation(previous, next);
  if (previous.links !== next.links && !sameJson(previous.links, next.links))
    return refusal('the link records are read-only', Object.keys(previous.links ?? {}));
  if (previous.linkOrder !== next.linkOrder && !sameJson(previous.linkOrder, next.linkOrder))
    return refusal('the link order is read-only', []);
  for (const component of linkedComponents(previous)) {
    const after = Object.hasOwn(next.components, component.id) ? next.components[component.id] : undefined;
    if (after === undefined || !sameJson(component, after))
      return refusal(`component ${component.id} belongs to linked document ${component.linkId ?? ''} and cannot be edited or removed`, [
        component.id,
      ]);
  }
  for (const component of linkedComponents(next))
    if (!Object.hasOwn(previous.components, component.id) || previous.components[component.id]?.linkId === undefined)
      return refusal(`component ${component.id} would claim to belong to a linked document`, [component.id]);
  return linkInstanceViolation(previous, next);
}

export const linkGuard: DerivationGuard = { domain: 'link', check };
