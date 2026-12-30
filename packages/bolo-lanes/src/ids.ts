import { isAbsolute } from 'node:path';
import type { AgentId, AudienceRef, Connector, PersonId, SourceRef, SpaceId } from './types.js';

// Ids begin with a letter or digit, so none can be "__proto__", and every
// record lookup goes through `own`, so an id such as "constructor" finds nothing inherited.
const NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const CONNECTOR = /^[a-z][a-z0-9_-]{0,31}$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const MAX_EXTERNAL_ID_CHARS = 256;
const MAX_FOLDER_CHARS = 4096;

export function personId(value: unknown): PersonId {
  const name = typeof value === 'string' ? value.trim().replace(/^@/, '').toLowerCase() : '';
  if (!NAME.test(name)) throw new TypeError(`Not a valid person handle: ${JSON.stringify(value)}`);
  return name;
}

export function agentId(value: unknown): AgentId {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!NAME.test(name)) throw new TypeError(`Not a valid agent id: ${JSON.stringify(value)}`);
  return name;
}

export function spaceId(value: unknown): SpaceId {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!NAME.test(name)) throw new TypeError(`Not a valid space name: ${JSON.stringify(value)}`);
  return name;
}

/** True for text shaped like the name of a person, an agent or a space. */
export function isName(value: unknown): value is string {
  return typeof value === 'string' && NAME.test(value);
}

/** True for text shaped like a reason or an action in the record, such as `lane_no_write` or `note.recall`. */
export function isCode(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z_.]{0,63}$/.test(value);
}

/** The shape of the ids given to notes and conversations. Anything else an agent passes as an id is just text. */
export const NOTE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A folder on this machine, as a full path. The caller resolves links before passing it in. */
export function folderPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FOLDER_CHARS || CONTROL_CHARACTERS.test(value) || !isAbsolute(value)) {
    throw new TypeError(`Not a full folder path: ${JSON.stringify(value)}`);
  }
  return value;
}

export function connectorId(value: unknown): Connector {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!CONNECTOR.test(name)) throw new TypeError(`Not a valid connector name: ${JSON.stringify(value)}`);
  return name;
}

/** An id another system chose. Kept exactly as given: connectors compare them byte for byte. */
export function externalId(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_EXTERNAL_ID_CHARS || CONTROL_CHARACTERS.test(value)) {
    throw new TypeError(`Not a valid ${what}: ${JSON.stringify(value)}`);
  }
  return value;
}

export function audienceKey(ref: AudienceRef): string {
  return `${connectorId(ref.connector)}:${encodeURIComponent(externalId(ref.audience, 'audience id'))}`;
}

export function sourceKey(ref: SourceRef): string {
  return `${audienceKey(ref)}:${encodeURIComponent(externalId(ref.id, 'source id'))}`;
}

export function connectionKey(connector: Connector, person: PersonId): string {
  return `${connector}:${person}`;
}

export function grantKey(grantor: PersonId, grantee: PersonId): string {
  return `${grantor}>${grantee}`;
}

/** The record's own entry for `key`, never something inherited from Object. */
export function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}
