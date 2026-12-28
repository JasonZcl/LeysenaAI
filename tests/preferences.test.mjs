import test from "node:test";
import assert from "node:assert/strict";
import {
  isDarkAppearance,
  preference,
  readAppearance,
  readExpandedFolders,
  readFollowupMode,
  savePreference,
} from "../src/preferences.ts";

function installStorage(t, descriptor) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    ...descriptor,
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
}

function memoryStorage(t, initial = {}) {
  const values = new Map(Object.entries(initial));
  installStorage(t, {
    value: {
      getItem(key) {
        return values.get(key) ?? null;
      },
      setItem(key, value) {
        values.set(key, String(value));
      },
    },
  });
  return values;
}

test("missing preferences use safe startup defaults", (t) => {
  const values = memoryStorage(t);
  assert.equal(preference("model"), null);
  assert.equal(preference("replyDetails"), null);
  assert.equal(readAppearance(), "system");
  assert.deepEqual(readExpandedFolders(), []);
  assert.equal(values.size, 0);
});

test("steering is opt-in and corrupt preferences can only restore ordinary queueing", (t) => {
  const values = memoryStorage(t);
  assert.equal(readFollowupMode(), "queue");
  savePreference("projectFollowup", "steer");
  assert.equal(readFollowupMode(), "steer");
  for (const raw of ["interrupt", "", "true", "STEER", "queue"]) {
    values.set("projectFollowup", raw);
    assert.equal(readFollowupMode(), "queue");
  }
});

test("preferences preserve saved values and independent keys", (t) => {
  const values = memoryStorage(t);
  savePreference("model", "profile-1");
  savePreference("replyDetails", "true");
  savePreference("expandedFolders", JSON.stringify(["项目一", "分组二"]));
  assert.equal(preference("model"), "profile-1");
  assert.equal(preference("replyDetails"), "true");
  assert.deepEqual(readExpandedFolders(), ["项目一", "分组二"]);
  savePreference("replyDetails", "false");
  assert.equal(preference("replyDetails"), "false");
  assert.equal(values.get("model"), "profile-1");
  savePreference("model", "");
  assert.equal(preference("model"), "");
});

test("blocked access to the storage object cannot interrupt startup", (t) => {
  installStorage(t, {
    get() {
      throw new DOMException("Storage access denied", "SecurityError");
    },
  });
  assert.equal(preference("model"), null);
  assert.equal(readAppearance(), "system");
  assert.deepEqual(readExpandedFolders(), []);
  assert.doesNotThrow(() => savePreference("appearance", "dark"));
  assert.doesNotThrow(() => savePreference("expandedFolders", "[]"));
});

test("storage read failures fall back safely without overwriting preferences", (t) => {
  let writes = 0;
  installStorage(t, {
    value: {
      getItem() {
        throw new DOMException("Read unavailable", "SecurityError");
      },
      setItem() {
        writes++;
      },
    },
  });
  assert.equal(preference("replyDetails"), null);
  assert.equal(readAppearance(), "system");
  assert.deepEqual(readExpandedFolders(), []);
  assert.equal(writes, 0);
});

test("a full storage area does not throw or destroy readable settings", (t) => {
  const saved = new Map([
    ["appearance", "light"],
    ["expandedFolders", '["project-1"]'],
  ]);
  let attempts = 0;
  installStorage(t, {
    value: {
      getItem(key) {
        return saved.get(key) ?? null;
      },
      setItem() {
        attempts++;
        throw new DOMException("Storage full", "QuotaExceededError");
      },
    },
  });
  assert.doesNotThrow(() => savePreference("appearance", "dark"));
  assert.doesNotThrow(() => savePreference("expandedFolders", "[]"));
  assert.equal(attempts, 2);
  assert.equal(readAppearance(), "light");
  assert.deepEqual(readExpandedFolders(), ["project-1"]);
});

test("explicit appearance settings take precedence over legacy dark mode", (t) => {
  const values = memoryStorage(t);
  for (const appearance of ["system", "light", "dark"]) {
    values.set("appearance", appearance);
    for (const legacy of ["true", "false", "invalid"]) {
      values.set("dark", legacy);
      assert.equal(readAppearance(), appearance);
    }
  }
});

test("legacy dark mode remains compatible and invalid values follow the system", (t) => {
  const values = memoryStorage(t);
  for (const appearance of [undefined, "", "invalid", "null"]) {
    if (appearance === undefined) values.delete("appearance");
    else values.set("appearance", appearance);
    for (const [legacy, expected] of [
      ["true", "dark"],
      ["false", "light"],
      ["1", "system"],
      ["invalid", "system"],
      ["", "system"],
    ]) {
      values.set("dark", legacy);
      assert.equal(readAppearance(), expected);
    }
    values.delete("dark");
    assert.equal(readAppearance(), "system");
  }
});

test("only system appearance follows operating system theme changes", () => {
  for (const systemDark of [true, false]) {
    assert.equal(isDarkAppearance("system", systemDark), systemDark);
    assert.equal(isDarkAppearance("light", systemDark), false);
    assert.equal(isDarkAppearance("dark", systemDark), true);
  }
});

test("malformed and non-array folder preferences always return usable arrays", (t) => {
  const values = memoryStorage(t);
  for (const raw of ["", "{", "[broken", "null", "{}", "42", "true", '"folder"', "[]"]) {
    values.set("expandedFolders", raw);
    const folders = readExpandedFolders();
    assert.deepEqual(folders, []);
    assert.equal(folders.includes("project"), false);
    assert.deepEqual([...folders, "project"], ["project"]);
    assert.deepEqual(folders.filter(Boolean), []);
  }
});

test("folder recovery retains valid identifiers in order and removes duplicates", (t) => {
  const raw = JSON.stringify([
    "project-1",
    null,
    42,
    false,
    "",
    "   ",
    {},
    ["nested"],
    "分组二",
    "project-1",
    "project-3",
    "分组二",
  ]);
  const values = memoryStorage(t, { expandedFolders: raw });
  const folders = readExpandedFolders();
  assert.deepEqual(folders, ["project-1", "分组二", "project-3"]);
  folders.push("temporary");
  assert.deepEqual(readExpandedFolders(), ["project-1", "分组二", "project-3"]);
  assert.equal(values.get("expandedFolders"), raw);
});
