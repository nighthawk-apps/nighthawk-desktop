/**
 * DM contact helpers.
 *
 * Authoritative DM contacts & keypairs live in encrypted Rust storage
 * (`dm_contacts.sealed` / `dm_keypair.sealed`) and in-memory FFI (`DM_CONTACTS`).
 */

import { t } from "../i18n/index.ts";

export interface DmContact {
  id: string;
  label: string;
  publicB58: string;
  lastSeenAt: number;
  unread: number;
  ratchetCapable?: boolean;
  pqPublicB64?: string | null;
  signatureVerified?: boolean;
  capabilities?: string[];
}

/** True strictly when a contact has a verified signed card with `"omr4"` and a PQ ratchet key. */
export function contactSupportsWalletFrames(
  contact: DmContact | null | undefined,
): boolean {
  return Boolean(
    contact &&
      contact.signatureVerified &&
      contact.pqPublicB64 &&
      contact.capabilities?.includes("omr4"),
  );
}

export interface ParsedContactInput {
  publicB58: string;
  label?: string;
  ratchetCapable: boolean;
}

/** i18n key for rejecting unsigned `nighthawk://contact?` imports. */
export const UNSIGNED_CONTACT_URI_ERROR_KEY = "chat.unsigned_contact_uri";

/** Parse a raw base58 DarkIRC key. Signed cards pass through for Rust to verify. */
export function parseNighthawkContactInput(rawInput: string): ParsedContactInput {
  const trimmed = rawInput.trim();
  // Signed cards (`nighthawk://card?...` or JSON) are verified in Rust
  // (`dm_contact_card_verify`); never trust their `k=` from here.
  if (isSignedContactCard(trimmed)) {
    return { publicB58: trimmed, ratchetCapable: false };
  }
  if (/^nighthawk:\/\//i.test(trimmed)) {
    throw new Error(t(UNSIGNED_CONTACT_URI_ERROR_KEY));
  }
  return { publicB58: trimmed, ratchetCapable: false };
}

/** True for a signed Nighthawk contact card, which needs signature verification. */
export function isSignedContactCard(rawInput: string): boolean {
  const trimmed = rawInput.trim();
  return /^nighthawk:\/\/card/i.test(trimmed) || trimmed.startsWith("{");
}

export function upsertDmContact(
  contacts: DmContact[],
  input: { label: string; publicB58: string },
): DmContact[] {
  const publicB58 = input.publicB58.trim();
  const label = input.label.trim() || publicB58.slice(0, 12);
  if (!publicB58) return contacts;
  const idx = contacts.findIndex((c) => c.publicB58 === publicB58);
  if (idx >= 0) {
    const next = [...contacts];
    next[idx] = {
      ...next[idx],
      label,
      lastSeenAt: Date.now(),
    };
    return next;
  }
  return [
    {
      id: `dm-${Date.now()}`,
      label,
      publicB58,
      lastSeenAt: Date.now(),
      unread: 0,
    },
    ...contacts,
  ];
}

export function removeDmContact(
  contacts: DmContact[],
  id: string,
): DmContact[] {
  return contacts.filter((c) => c.id !== id);
}

export function bumpDmUnread(
  contacts: DmContact[],
  publicB58: string,
): DmContact[] {
  const idx = contacts.findIndex((c) => c.publicB58 === publicB58);
  if (idx < 0) return contacts;
  const next = [...contacts];
  next[idx] = {
    ...next[idx],
    unread: next[idx].unread + 1,
    lastSeenAt: Date.now(),
  };
  return next;
}

export function clearDmUnread(
  contacts: DmContact[],
  publicB58: string,
): DmContact[] {
  const idx = contacts.findIndex((c) => c.publicB58 === publicB58);
  if (idx < 0) return contacts;
  const next = [...contacts];
  next[idx] = { ...next[idx], unread: 0 };
  return next;
}
