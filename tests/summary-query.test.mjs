import assert from "node:assert/strict";
import test from "node:test";
import { createSummaryQuery } from "../src/summary-query.ts";

function fixture() {
  const requests = [];
  const states = [];
  const query = createSummaryQuery(
    () => {
      const request = Promise.withResolvers();
      requests.push(request);
      return request.promise;
    },
    (state) => states.push(state),
  );
  return { ...query, requests, states };
}

test("slow summaries publish progress while bursts coalesce into one trailing read", async () => {
  const { refresh, requests, states } = fixture();
  const pending = refresh();
  for (let n = 0; n < 100; n++) void refresh();
  assert.equal(requests.length, 1);
  requests[0].resolve("first step");
  await requests[0].promise;
  assert.deepEqual(states.at(-1), { data: "first step", loading: true });
  assert.equal(requests.length, 2);
  for (let n = 0; n < 100; n++) void refresh();
  requests[1].resolve("second step");
  await requests[1].promise;
  assert.deepEqual(states.at(-1), { data: "second step", loading: true });
  assert.equal(requests.length, 3);
  requests[2].resolve("finished");
  await pending;
  assert.deepEqual(states.at(-1), { data: "finished", loading: false });
});

test("closing the summary cancels queued reads and ignores late responses", async () => {
  const { refresh, requests, states, close } = fixture();
  const pending = refresh();
  void refresh();
  close();
  requests[0].resolve("old conversation");
  await pending;
  await refresh();
  assert.equal(requests.length, 1);
  assert.deepEqual(states, [{ loading: true }]);
});

test("a queued refresh preserves previous data through a transient error", async () => {
  const { refresh, requests, states } = fixture();
  const first = refresh();
  requests[0].resolve("previous");
  await first;
  const pending = refresh();
  void refresh();
  requests[1].reject("transient");
  await requests[1].promise.catch(() => {});
  assert.deepEqual(states.at(-1), { data: "previous", loading: true });
  requests[2].reject("unavailable");
  await pending;
  assert.deepEqual(states.at(-1), { error: "unavailable", loading: false });
  const retry = refresh();
  requests[3].resolve("new");
  await retry;
  assert.deepEqual(states.at(-1), { data: "new", loading: false });
});
