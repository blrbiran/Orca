import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const src = fileURLToPath(new URL("../../src/", import.meta.url));
const mutations = /\b(?:UPDATE(?:\s+OR\s+\w+)?|INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|DELETE\s+FROM)\s+(?:(?:\w+|"[^"]+"|`[^`]+`|\[[^\]]+\])\s*\.\s*)?(?:groups\b|"groups"|`groups`|\[groups\]|'groups')/gi;

function groupSqlWrites(file: string, source: string): Array<{ line: number; sql: string }> {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const writes: Array<{ line: number; sql: string }> = [];
  const visit = (node: ts.Node): void => {
    const text = ts.isStringLiteralLike(node) ? node.text
      : ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map(span => "?" + span.literal.text).join("")
      : null;
    if (text !== null) {
      const sql = text.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, " ").replace(/\s+/g, " ").trim();
      for (const match of sql.matchAll(mutations)) {
        const statement = sql.slice(match.index).split(";", 1)[0]!;
        writes.push({ line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1, sql: statement });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return writes;
}

it("only storage writes runtime groups; migration rewrites and the journal counter have separate owners", () => {
  const files = readdirSync(src, { recursive: true, withFileTypes: true });
  const violations = files.flatMap(entry => {
    if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name)) return [];
    const path = join(entry.parentPath, entry.name);
    const file = relative(src, path);
    if (file === "control/groupWrites.ts" || file === "control/migrations.ts") return [];
    return groupSqlWrites(file, readFileSync(path, "utf8"))
      .filter(({ sql }) => !(file === "control/projectionJournal.ts" && /^UPDATE groups SET projection_seq\s*=\s*\? WHERE id\s*=\s*\?$/i.test(sql)))
      .map(({ line, sql }) => `${file}:${line}: ${sql}`);
  });
  expect(violations.sort()).toEqual([]);
});

it("finds inserts and multiline updates regardless of SET order, but ignores reads and TypeScript comments", () => {
  expect(groupSqlWrites("other.ts", [
    '// db.prepare("UPDATE groups SET body=? WHERE id=?");',
    'db.prepare("SELECT body FROM groups WHERE id=?");',
    'db.prepare("UPDATE groups SET body=? WHERE id=?");',
    'const sql = `UPDATE\n main."groups"\n SET graph_version=1, body=${encoded}\n WHERE id=?`;',
    'db.prepare(`INSERT OR REPLACE\n INTO [groups](id, body) VALUES (?, ?)`);',
  ].join("\n"))).toEqual([
    { line: 3, sql: "UPDATE groups SET body=? WHERE id=?" },
    { line: 4, sql: 'UPDATE main."groups" SET graph_version=1, body=? WHERE id=?' },
    { line: 8, sql: "INSERT OR REPLACE INTO [groups](id, body) VALUES (?, ?)" },
  ]);
});
