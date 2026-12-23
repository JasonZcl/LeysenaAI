import assert from "node:assert/strict";
import test from "node:test";
import { connectionChange } from "../src/connection-events.ts";

test("connection mutations invalidate only their identity without exposing credentials", () => {
  assert.deepEqual(
    connectionChange("saveProfile", { id: "old", key: "secret" }, "saved"),
    { id: "saved" },
  );
  assert.deepEqual(
    connectionChange(
      "signInChatGPT",
      {},
      { id: "member", email: "private", token: "secret" },
    ),
    { id: "member" },
  );
  assert.deepEqual(connectionChange("removeProfile", { id: "removed" }, null), {
    id: "removed",
  });
  assert.deepEqual(
    connectionChange("memberLogout", { localProfile: "member" }, null),
    { id: "member" },
  );
  assert.deepEqual(connectionChange("login", { localProfile: "" }, {}), {
    id: undefined,
  });
});

test("billing and proxy changes invalidate globally while ordinary chat refreshes do not", () => {
  for (const id of ["billing", "services", "proxy"])
    assert.deepEqual(
      connectionChange("savePref", { id, value: { secret: "private" } }, null),
      {},
    );
  assert.deepEqual(connectionChange("import", {}, { added: 1 }), {});
  for (const [op, params, result] of [
    ["import", {}, null],
    ["setSelection", { id: "chat" }, null],
    ["savePref", { id: "currency" }, null],
    ["overview", {}, { profiles: [] }],
    ["modelChoices", { id: "member" }, {}],
  ])
    assert.equal(connectionChange(op, params, result), undefined);
});
