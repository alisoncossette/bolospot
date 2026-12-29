/**
 * What a bolo for memory can name. The strings follow Bolospot's own scope
 * style, so a grant made in Bolospot under the `memory` category means the same thing here.
 *
 *   notes:read                              every note
 *   notes:read:own                          notes that came from no outside source
 *   notes:read:source:<connector>           notes from that connector, e.g. notes:read:source:slack
 *   notes:read:source:<connector>:<id>      notes from one audience, e.g. one Slack channel
 *   *                                       everything
 *
 * A scope only ever widens what the grantor shares. It never lets the grantee
 * past a source's own audience: that check is separate and always applies.
 */
import { connectorId, externalId } from './ids.js';
import type { AudienceRef, Connector, Note, Source } from './types.js';

export const scope = {
  everything: '*',
  allNotes: 'notes:read',
  ownNotes: 'notes:read:own',
  connector: (connector: Connector): string => `notes:read:source:${connectorId(connector)}`,
  audience: (ref: AudienceRef): string =>
    `notes:read:source:${connectorId(ref.connector)}:${externalId(ref.audience, 'audience id')}`,
} as const;

/**
 * Do these scopes cover every part of the note? A note from several sources
 * needs each of them covered; a note from none needs `notes:read:own`.
 * A source the store no longer knows is not covered.
 */
export function scopesCover(
  scopes: readonly string[],
  note: Note,
  source: (key: string) => Source | undefined,
): boolean {
  if (scopes.includes(scope.everything) || scopes.includes(scope.allNotes)) return true;
  if (note.sources.length === 0) return scopes.includes(scope.ownNotes);
  for (const key of note.sources) {
    const found = source(key);
    if (!found) return false;
    const byConnector = `notes:read:source:${found.connector}`;
    if (!scopes.includes(byConnector) && !scopes.includes(`${byConnector}:${found.audience}`)) return false;
  }
  return true;
}
