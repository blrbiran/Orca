// #644/#650 qualification. Uses the production role expression and an in-memory synthetic store.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { flowRoleSql } from "../../src/flow/groups.js";

const db = new DatabaseSync(":memory:");
const arms = ["unindexed", "expression_index", "partial_index"] as const;
try {
  for (const table of arms) {
    db.exec(`CREATE TABLE ${table}(id TEXT PRIMARY KEY, body TEXT NOT NULL)`);
    const insert = db.prepare(`INSERT INTO ${table} VALUES (?, ?)`);
    db.exec("BEGIN");
    for (let i = 0; i < 2048; i++) insert.run(`group-${i}`, '{"status":"done"}');
    for (const [id, body] of Object.entries({
      bad: "{",
      child: '{"flow":{"role":"child"}}',
      parent: '{"flow":{"role":"parent"}}',
      nullrole: '{"flow":{"role":null}}',
      odd: '{"flow":{"role":1}}',
    })) insert.run(id, body);
    db.exec("COMMIT");
  }
  const role = flowRoleSql("g").replaceAll("g.body", "body");
  db.exec(`CREATE INDEX role_by_value ON expression_index (${role}, id)`);
  db.exec(`CREATE INDEX has_role ON partial_index (id) WHERE ${role} IS NOT NULL`);
  console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, ordinaryGroups: 2048 }));
  for (const predicate of ["IS NULL", "IS NOT NULL", "IS NOT 'child'", "= 'parent'"]) {
    const queries = arms.map(table => `SELECT g.id FROM ${table} g WHERE ${flowRoleSql("g")} ${predicate} ORDER BY g.id`);
    const [baseline, ...indexed] = queries.map(sql => db.prepare(sql).all());
    for (const rows of indexed) assert.deepEqual(rows, baseline);
    console.log(JSON.stringify({ predicate, resultRows: baseline!.length,
      plans: Object.fromEntries(queries.map((sql, i) => [arms[i], db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map(row => row.detail)])),
    }));
  }
} finally {
  db.close();
}
