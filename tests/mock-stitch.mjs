// Only the smoke binary knows this loopback endpoint. Test both versions of
// Stitch, multi-line event streams, project scope and a denied API request.
let attempts = 0;
export async function mockStitch(req, res) {
  const fail = (code = 400) => {
    res.writeHead(code);
    res.end("private-fixture-stitch-error");
  };
  if (
    req.method !== "POST" ||
    req.headers["x-goog-api-key"] !== "fixture-stitch-key"
  )
    return fail(401);
  let bytes = "";
  for await (const chunk of req) bytes += chunk;
  const { method, id, params } = JSON.parse(bytes);
  if (method === "initialize") {
    attempts++;
    if (attempts === 1) return fail(403);
    res.setHeader("mcp-session-id", "test-session-" + attempts);
    return res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
      }),
    );
  }
  if (
    req.headers["mcp-session-id"] !== "test-session-" + attempts ||
    req.headers["mcp-protocol-version"] !== "2025-06-18"
  )
    return fail();
  if (method === "notifications/initialized") {
    res.writeHead(202);
    return res.end();
  }
  const modern = attempts >= 3;
  const list = modern
    ? ["canvas_list", "file_get"]
    : ["list_screens", "get_screen", "download_file"];
  const send = (result) => {
    if (!modern) return res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    res.write(
      ': keepalive\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0",\r\n',
    );
    res.end(
      'data: "id":' + id + ',"result":' + JSON.stringify(result) + "}\r\n\r\n",
    );
  };
  if (method === "tools/list")
    return send({ tools: list.map((name) => ({ name })) });
  if (method !== "tools/call" || !list.includes(params.name)) return fail();
  const args = params.arguments;
  const sendValue = (v) =>
    send(
      modern
        ? { structuredContent: v }
        : { content: [{ type: "text", text: JSON.stringify(v) }] },
    );
  const nums = modern ? [1, 2, 3] : [1, 2];
  const key = "projects/64321/";
  const html = (n) =>
    "<html><title>Page " +
    n +
    "</title><p>private-fixture-export-" +
    n +
    "</p></html>";
  switch (params.name) {
    case "list_screens":
      if (args.projectId !== "64321") return fail();
      return sendValue({
        screens: [...nums, "reference"].map((n) => ({
          name: key + "screens/" + n,
          ...(n === 1
            ? {
                htmlCode: { name: key + "files/page_1" },
                screenshot: { name: key + "files/image_1" },
              }
            : {}),
        })),
      });
    case "get_screen": {
      if (!args.name.startsWith(key + "screens/")) return fail();
      const suffix = args.name.split("/").at(-1);
      if (suffix === "1") return fail();
      if (suffix === "reference")
        return sendValue({
          name: args.name,
          screenshot: { name: key + "files/image_ref" },
        });
      return sendValue({
        name: args.name,
        htmlCode: { name: key + "files/page_" + suffix },
        screenshot: { name: key + "files/image_" + suffix },
      });
    }
    case "download_file":
      if (!args.name.startsWith(key + "files/")) return fail();
      return sendValue(
        args.name.includes("page_")
          ? { html: html(args.name.at(-1)) }
          : {
              image:
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            },
      );
    case "canvas_list":
      if (args.projectId !== "64321") return fail();
      return sendValue({
        nodes: nums.map((n) => ({
          type: "SCREEN",
          sourceUri: "screens/" + n + "/index.html",
        })),
      });
    case "file_get":
      if (attempts === 4) {
        await new Promise((resolve) => setTimeout(resolve, 2600));
        if (res.destroyed) return;
      }
      if (
        args.projectId !== "64321" ||
        args.paths.length !== nums.length ||
        !args.paths.every((path) => path.startsWith("screens/"))
      )
        return fail();
      return sendValue({
        files: args.paths
          .toReversed()
          .map((path) => ({ path, content: html(path) })),
      });
    default:
      return fail();
  }
}
