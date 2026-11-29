const test = require("node:test"); const assert = require("node:assert");
const f = require("../db/seed/fixtures");
test("seed fixtures are clearly synthetic and cover every role", () => {
  assert.deepStrictEqual(f.users.map((u) => u.role).sort(), [...f.ROLES].sort());
  const all = JSON.stringify(f);
  const emails = all.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]+/g) || [];
  assert.ok(emails.length && emails.every((e) => e.endsWith("@example.test")));
  for (const i of f.inspectors) { assert.match(i.name, /^Sample Inspector [A-D]$/); assert.match(i.license_no, /^SEED-/); }
  for (const r of f.reports) assert.match(r.property_address, /Example St, Testville/);
  assert.ok(!/\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/.test(all));
});
