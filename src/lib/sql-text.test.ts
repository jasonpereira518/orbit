import assert from "node:assert/strict";
import { test } from "node:test";
import { sql as drizzleSql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql, toSql } from "@/lib/sql-text";

const sent = (piece: ReturnType<typeof sql>) => {
  const { sql: text, params } = new PgDialect().sqlToQuery(toSql(piece));
  return { text, params };
};

test("pieces in pieces make one statement, with the values in order", () => {
  const name = sql`lower(name) = ${"ann"}`;
  const either = sql.join([name, sql`age > ${30}`, sql`true`], sql` or `);
  assert.deepEqual(sent(sql`select 1 from people where user_id = ${"me"} and (${either}) limit ${5}`), {
    text: "select 1 from people where user_id = $1 and (lower(name) = $2 or age > $3 or true) limit $4",
    params: ["me", "ann", 30, 5],
  });
  assert.deepEqual(sent(name), { text: "lower(name) = $1", params: ["ann"] }, "a piece can be used again");
});

test("whatever is no piece is a parameter, and never text", () => {
  const typed = "'; drop table contacts; --";
  assert.deepEqual(sent(sql`${typed}${null}`), { text: "$1$2", params: [typed, null] });
  assert.deepEqual(sent(sql`${{ text: [typed], values: [] }}`).text, "$1");
});

test("text gets into a piece as it is written, and in no other way", () => {
  const piece = sql`a = ${1}`;
  // The type checker looks at these: where one were open, the comment above it would be an error.
  // @ts-expect-error closed
  assert.ok(piece.text);
  // @ts-expect-error closed
  assert.ok(piece.values);
  // @ts-expect-error closed
  assert.ok(piece.add);
});

test("a condition of Drizzle's own keeps its parameters", () => {
  const filter = drizzleSql`company like ${"acme%"}`;
  assert.deepEqual(sent(sql`a = ${1} and (${filter}) and b = ${2}`), { text: "a = $1 and (company like $2) and b = $3", params: [1, "acme%", 2] });
});

test("nothing joined is nothing", () => {
  assert.deepEqual(sent(sql`(${sql.join([], sql`, `)})`), { text: "()", params: [] });
  assert.deepEqual(sent(sql.raw("now()")), { text: "now()", params: [] });
});
