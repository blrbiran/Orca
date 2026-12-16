import { createHash } from "node:crypto";
import { closeSync, openSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Two IPC peers for the offline witness. The parent deliberately holds the receiver's response.
const [role, destination] = process.argv.slice(2);
const root = realpathSync(process.cwd());
if (!process.send || !["producer", "receiver"].includes(role) || destination !== "example.invalid/fixture/corrections"
  || !basename(root).startsWith("correction-intent-") || process.env.HOME !== root || process.env.TMPDIR !== root) {
  throw new Error("Expected a private correction-intent fixture process");
}
const producerPath = join(root, "producer.sqlite");
const path = join(root, `${role}.sqlite`);
closeSync(openSync(path, "a", 0o600));
const db = new DatabaseSync(path);
const refuse = (reason) => ({ kind: "refused", reason });
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function receive(operation, producerPid) {
  const { id, sequence, verb, sha256, bytes } = operation;
  const wire = Buffer.from(bytes);
  const input = JSON.parse(wire.toString("utf8"));
  if (operation.destination !== destination || input.version !== 1 || input.id !== id || digest(wire) !== sha256
    || !(verb === "upsert" ? typeof input.content === "string" : verb === "withdraw" && input.content === undefined)) {
    return refuse("invalid-transmission");
  }
  if (producerPid !== null) {
    const reader = new DatabaseSync(producerPath, { readOnly: true });
    try {
      const pending = reader.prepare("SELECT * FROM intents WHERE id=? AND sequence=?").get(id, sequence);
      if (pending?.state !== "pending" || pending.receipt !== null || pending.destination !== destination || pending.verb !== verb
        || pending.sha256 !== sha256 || !wire.equals(Buffer.from(pending.bytes)) || pending.source !== JSON.stringify(operation.source)) {
        return refuse("no-committed-pending-intent");
      }
    } finally { reader.close(); }
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const previous = db.prepare(`SELECT memory_id, sha256, verb, bytes FROM deliveries
      WHERE destination=? AND id=? AND sequence=? ORDER BY rowid LIMIT 1`).get(destination, id, sequence);
    let memoryId, effect;
    if (previous !== undefined) {
      if (previous.sha256 !== sha256 || previous.verb !== verb || !wire.equals(Buffer.from(previous.bytes))) {
        db.exec("ROLLBACK");
        return refuse("receiver-conflict");
      }
      memoryId = previous.memory_id;
      effect = "unchanged";
    } else if (verb === "upsert") {
      const result = db.prepare("INSERT INTO memories (destination,id,content,active) VALUES (?,?,?,1)").run(destination, id, input.content);
      memoryId = Number(result.lastInsertRowid);
      effect = "inserted";
    } else {
      const row = db.prepare("UPDATE memories SET active=0 WHERE destination=? AND id=? AND active=1 RETURNING memory_id").get(destination, id);
      if (row === undefined) {
        db.exec("ROLLBACK");
        return refuse("nothing-to-withdraw");
      }
      memoryId = row.memory_id;
      effect = "withdrawn";
    }
    db.prepare(`INSERT INTO deliveries (destination,id,sequence,verb,sha256,bytes,producer_pid,memory_id)
      VALUES (?,?,?,?,?,?,?,?)`).run(destination, id, sequence, verb, sha256, wire, producerPid, memoryId);
    db.exec("COMMIT");
    return { kind: "committed", receiverPid: process.pid, receipt: { id, sequence, verb, destination, sha256, memoryId, effect } };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function receiver(message) {
  if (message.type === "deliver") return receive(message.transmission.operation, message.transmission.producerPid);
  if (message.type === "legacy") {
    const bytes = Buffer.from(message.bytes);
    const { id } = JSON.parse(bytes.toString("utf8"));
    return receive({ id, sequence: 0, destination: message.destination, verb: message.verb, bytes, sha256: digest(bytes) }, null);
  }
  return refuse("unknown-command");
}

const latestIntent = (id) => db.prepare("SELECT * FROM intents WHERE id=? ORDER BY sequence DESC LIMIT 1").get(id);
const intentAt = (id, sequence) => db.prepare("SELECT * FROM intents WHERE id=? AND sequence=?").get(id, sequence);

function emitIntent(row) {
  return { kind: "sent", producerPid: process.pid, operation: {
    id: row.id, sequence: row.sequence, destination: row.destination, verb: row.verb, sha256: row.sha256,
    source: JSON.parse(row.source), bytes: Buffer.from(row.bytes),
  } };
}

function submitIntent(operation) {
  const { id, sequence, source, verb, sha256, bytes } = operation;
  const current = latestIntent(id);
  if (current !== undefined && sequence < current.sequence) return refuse("stale-intent");
  if (current?.sequence === sequence) {
    if (current.destination !== operation.destination || current.verb !== verb || current.sha256 !== sha256
      || current.source !== JSON.stringify(source) || !Buffer.from(current.bytes).equals(bytes)) return refuse("intent-conflict");
    return current.state === "pending" ? emitIntent(current) : refuse("not-pending");
  }
  if (!Number.isSafeInteger(sequence) || sequence < 1 || !Buffer.isBuffer(bytes) || bytes.length > 4096 || bytes.length === 0
    || !["upsert", "withdraw"].includes(verb) || operation.destination !== destination || digest(bytes) !== sha256
    || source?.correctionId !== id || source.projectKey !== destination || typeof source.oid !== "string") return refuse("invalid-intent");
  if (verb === "withdraw" && current?.verb !== "upsert") return refuse("no-upsert-intent");
  // SQLite autocommits this insert before the IPC send. The receiver separately verifies it in a read-only connection.
  db.prepare(`INSERT INTO intents (id,sequence,destination,verb,sha256,bytes,source,state)
    VALUES (?,?,?,?,?,?,?,'pending')`).run(id, sequence, destination, verb, sha256, bytes, JSON.stringify(source));
  return emitIntent(intentAt(id, sequence));
}

function attachReceipt(receipt) {
  const row = latestIntent(receipt.id);
  if (row?.sequence !== receipt.sequence) return refuse("not-current");
  if (row.destination !== receipt.destination || row.verb !== receipt.verb || row.sha256 !== receipt.sha256
    || !Number.isSafeInteger(receipt.memoryId) || receipt.memoryId < 1
    || ![row.verb === "upsert" ? "inserted" : "withdrawn", "unchanged"].includes(receipt.effect)) return refuse("receipt-conflict");
  if (row.state !== "pending") return refuse("not-pending");
  db.prepare("UPDATE intents SET state='acknowledged', receipt=? WHERE id=? AND sequence=?")
    .run(JSON.stringify(receipt), row.id, row.sequence);
  return { kind: "acknowledged" };
}

function producer(message) {
  if (message.type === "submit") return submitIntent(message.operation);
  if (message.type === "receipt") return attachReceipt(message.receipt);
  const current = latestIntent(message.id);
  if (current?.sequence !== message.sequence) return refuse("stale-intent");
  if (current.state !== "pending") return refuse("not-pending");
  if (message.type === "retry") return emitIntent(current);
  if (message.type === "delivery-result" && ["unknown", "refused"].includes(message.disposition)) return { kind: "pending" };
  return refuse("unknown-command");
}

if (role === "receiver") {
  db.exec(`CREATE TABLE IF NOT EXISTS memories (
    memory_id INTEGER PRIMARY KEY, destination TEXT NOT NULL, id TEXT NOT NULL, content TEXT NOT NULL, active INTEGER NOT NULL,
    UNIQUE(destination, id)
  );
  CREATE TABLE IF NOT EXISTS deliveries (
    destination TEXT NOT NULL, id TEXT NOT NULL, sequence INTEGER NOT NULL, verb TEXT NOT NULL, sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL, producer_pid INTEGER, memory_id INTEGER NOT NULL
  )`);
} else {
  db.exec(`CREATE TABLE IF NOT EXISTS intents (
    id TEXT NOT NULL, sequence INTEGER NOT NULL, destination TEXT NOT NULL, verb TEXT NOT NULL, sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL, source TEXT NOT NULL, state TEXT NOT NULL, receipt TEXT,
    PRIMARY KEY(id, sequence)
  )`);
}
function sendProducerReply(reply) {
  if (reply.kind === "sent") {
    // Evidence captured at the IPC boundary, not after the parent receives it. A commit after send must not count.
    const reader = new DatabaseSync(producerPath, { readOnly: true });
    try {
      const { id, sequence, sha256 } = reply.operation;
      const row = reader.prepare("SELECT state, receipt, sha256 FROM intents WHERE id=? AND sequence=?").get(id, sequence);
      reply.pendingAtSend = row?.state === "pending" && row.receipt === null && row.sha256 === sha256;
    } finally { reader.close(); }
  }
  process.send(reply);
}

process.on("message", (message) => {
  if (role === "receiver") process.send(receiver(message));
  else sendProducerReply(producer(message));
});
process.on("disconnect", () => db.close());
