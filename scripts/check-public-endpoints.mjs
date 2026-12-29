// Optional, never part of the default test suite. Only the public HTTPS
// preset roots receive HEAD. No account, API key, browser, body or redirects.
import { request } from "node:https";
import { providers } from "../src/providers.ts";
import { httpMeaning } from "../src/compatibility.ts";
const publicUrls = providers.filter((p) => p.url.startsWith("https://"));
function probe({ id, url }) {
  return new Promise((resolve) => {
    const start = performance.now();
    const address = new URL(url);
    if (
      address.username ||
      address.password ||
      address.search ||
      address.hash ||
      address.port
    )
      throw Error("Unexpected preset " + id);
    const done = (status, category) =>
      resolve({
        id,
        origin: address.origin,
        status,
        category,
        ms: Math.round(performance.now() - start),
      });
    const req = request(
      address,
      {
        method: "HEAD",
        agent: false,
        headers: { "user-agent": "LeysenaAI-ConnectionCheck" },
        signal: AbortSignal.timeout(15000),
      },
      (res) => {
        const status = res.statusCode;
        res.resume();
        done(status, httpMeaning(status));
      },
    );
    req.on("error", (error) => done(null, error.code || "network"));
    req.end();
  });
}
const results = [];
for (let i = 0; i < publicUrls.length; i += 4)
  results.push(...(await Promise.all(publicUrls.slice(i, i + 4).map(probe))));
if (process.argv.includes("--json"))
  console.log(
    JSON.stringify(
      { timestamp: new Date().toISOString(), method: "HEAD", results },
      null,
      2,
    ),
  );
else {
  console.table(results);
  console.log(
    results.filter((x) => x.status).length +
      " of " +
      results.length +
      " hosts returned HTTP. Login, quota and model generation were not tested.",
  );
}
