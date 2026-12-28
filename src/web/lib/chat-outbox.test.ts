import assert from "node:assert/strict";
import { ChatOutbox } from "./chat-outbox.ts";

const always = () => true;

// A line the daemon refuses must not hold back the ones behind it.
{
  const box = new ChatOutbox();
  box.push("alice", "refused");
  box.push("#nighthawk", "fine");
  const sent: string[] = [];
  const send = async (item: { wire: string }) => {
    if (item.wire === "refused") throw new Error("no key for alice");
    sent.push(item.wire);
  };
  assert.deepEqual(await box.flush(send, always, 0), []);
  assert.deepEqual(sent, ["fine"]);
  assert.equal(box.size, 1);

  // It is tried again after a growing wait, then reported once and dropped.
  let tries = 0;
  const count = async () => {
    tries += 1;
    throw new Error("no key for alice");
  };
  let given: { item: { wire: string }; error: unknown }[] = [];
  for (let now = 500; now <= 120_000; now += 500) {
    given = given.concat(await box.flush(count, always, now));
  }
  assert.equal(tries, 5);
  assert.deepEqual(given.map((g) => g.item.wire), ["refused"]);
  assert.equal(box.size, 0);
}

// Losing the connection keeps every line, in order, and counts against none.
{
  const box = new ChatOutbox();
  box.push("#a", "1");
  box.push("#a", "2");
  let online = true;
  const drop = async () => {
    online = false;
    throw new Error("not running");
  };
  for (let i = 0; i < 20; i++) {
    online = true;
    assert.deepEqual(await box.flush(drop, () => online, 0), []);
  }
  const sent: string[] = [];
  await box.flush(async (i) => void sent.push(i.wire), always, 0);
  assert.deepEqual(sent, ["1", "2"]);
}

// A renamed contact keeps what waits for it; a removed one takes it along.
{
  const box = new ChatOutbox();
  for (const name of ["Alice", "Bob"]) box.push(name, `for ${name}`);
  box.moveChannel("alice", "Ally");
  box.moveChannel("Bob", null);
  const sent: string[] = [];
  await box.flush(async (i) => void sent.push(`${i.channel}: ${i.wire}`), () => true, 0);
  assert.deepEqual(sent, ["Ally: for Alice"]);
}

// Removing a contact while another message is in flight must not still send its queued message.
{
  const box = new ChatOutbox();
  box.push("Alice", "m1");
  box.push("Bob", "secret-for-deleted-bob");
  const sent: string[] = [];
  await box.flush(
    async (item) => {
      sent.push(`${item.channel}:${item.wire}`);
      if (item.channel === "Alice") box.moveChannel("Bob", null);
    },
    always,
    0,
  );
  assert.deepEqual(sent, ["Alice:m1"]);
  assert.equal(box.size, 0);
}

console.log("chat-outbox.test.ts ok");
