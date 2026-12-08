/**
 * DM contact helpers.
 *
 * Authoritative DM contacts & keypairs live in encrypted Rust storage
 * (`dm_contacts.sealed` / `dm_keypair.sealed`) and in-memory FFI (`DM_CONTACTS`).
 */

export interface DmContact {
  id: string;
  label: string;
  publicB58: string;
  lastSeenAt: number;
  unread: number;
  ratchetCapable?: boolean;
}

export interface ParsedContactInput {
  publicB58: string;
  label?: string;
  ratchetCapable: boolean;
}

/** Parse either a raw base58 DM public key or a `nighthawk://contact?k=...&name=...&dr=1` URI. */
export function parseNighthawkContactInput(rawInput: string): ParsedContactInput {
  const trimmed = rawInput.trim();
  // Signed cards (`nighthawk://card?...` or JSON) are verified in Rust
  // (`dm_contact_card_verify`); never trust their `k=` from here.
  if (isSignedContactCard(trimmed)) {
    return { publicB58: trimmed, ratchetCapable: false };
  }
  if (/^nighthawk:\/\//i.test(trimmed)) {
    try {
      const normalized = trimmed.replace(/^nighthawk:\/\//i, "https://");
      const url = new URL(normalized);
      const key =
        url.searchParams.get("k") ??
        url.searchParams.get("key") ??
        url.searchParams.get("pk") ??
        url.searchParams.get("dm") ??
        url.searchParams.get("pubkey") ??
        "";
      const name =
        url.searchParams.get("name") ??
        url.searchParams.get("nick") ??
        url.searchParams.get("label") ??
        undefined;
      const drRaw = url.searchParams.get("dr");
      if (key.trim()) {
        return {
          publicB58: key.trim(),
          label: name?.trim() || undefined,
          ratchetCapable: drRaw === "1" || drRaw?.toLowerCase() === "true",
        };
      }
    } catch {
      /* fall through to raw key */
    }
  }
  return { publicB58: trimmed, ratchetCapable: false };
}

/** True for a signed Nighthawk contact card, which needs signature verification. */
export function isSignedContactCard(rawInput: string): boolean {
  const trimmed = rawInput.trim();
  return /^nighthawk:\/\/card/i.test(trimmed) || trimmed.startsWith("{");
}

/** Format a Nighthawk DM contact URI advertising Double Ratchet support (`&dr=1`). */
export function formatNighthawkContactCard(publicB58: string, nick?: string): string {
  const params = new URLSearchParams({ k: publicB58.trim(), dr: "1" });
  if (nick && nick.trim()) {
    params.set("name", nick.trim());
  }
  return `nighthawk://contact?${params.toString()}`;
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
