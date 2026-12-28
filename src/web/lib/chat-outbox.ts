/** Chat lines that wait until DarkIRC is connected, like the mobile outbox. */

export interface OutboxItem {
  channel: string;
  wire: string;
}

interface Waiting extends OutboxItem {
  attempts: number;
  notBefore: number;
}

/** Waits of 2, 4, 8, 16 and 32 seconds, about a minute in all. */
const MAX_ATTEMPTS = 6;

export class ChatOutbox {
  private items: Waiting[] = [];
  private flushing = false;

  get size(): number {
    return this.items.length;
  }

  push(channel: string, wire: string) {
    this.items.push({ channel, wire, attempts: 0, notBefore: 0 });
  }

  /** A contact has a new name, or is gone: then nothing may go to the next one with that name. */
  moveChannel(from: string, to: string | null) {
    const same = (i: Waiting) => i.channel.trim().toLowerCase() === from.trim().toLowerCase();
    if (to === null) this.items = this.items.filter((i) => !same(i));
    else for (const item of this.items.filter(same)) item.channel = to;
  }

  /**
   * Try each due line once, oldest first. A line that fails waits longer each time and
   * never holds back the others. Returns the lines given up on, with their last error.
   */
  async flush(
    send: (item: OutboxItem) => Promise<unknown>,
    ready: () => boolean,
    now: number = Date.now(),
  ): Promise<{ item: OutboxItem; error: unknown }[]> {
    if (this.flushing) return [];
    this.flushing = true;
    const failed: { item: OutboxItem; error: unknown }[] = [];
    try {
      for (const item of this.items.filter((i) => i.notBefore <= now)) {
        if (!ready()) break;
        if (!this.items.includes(item)) continue;
        try {
          await send(item);
          this.items = this.items.filter((i) => i !== item);
        } catch (error: unknown) {
          // A lost connection is not the fault of the line.
          if (!ready()) break;
          if (!this.items.includes(item)) continue;
          item.attempts += 1;
          item.notBefore = now + 1000 * 2 ** item.attempts;
          if (item.attempts >= MAX_ATTEMPTS) {
            this.items = this.items.filter((i) => i !== item);
            failed.push({ item, error });
          }
        }
      }
    } finally {
      this.flushing = false;
    }
    return failed;
  }
}
