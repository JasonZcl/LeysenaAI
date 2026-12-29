import { api, type Meta } from "./core";
import { providers, loginMethods, loginNames } from "./providers";
import { allConnections, compatibility } from "./compatibility";

export async function checkPilot({
  wait,
  set,
  changeSelect,
}: {
  wait: (
    check: () => boolean | Promise<boolean>,
    point: string,
  ) => Promise<void>;
  set: (node: HTMLInputElement | HTMLTextAreaElement, value: string) => void;
  changeSelect: (node: HTMLSelectElement, value: string) => void;
}) {
  const get = (s: string) => document.querySelector<HTMLElement>(s);
  const click = (s: string) => {
    const el = get(s);
    if (!el) throw Error("Missing " + s);
    el.click();
  };
  const select = (s: string, value: string) =>
    changeSelect(document.querySelector<HTMLSelectElement>(s)!, value);
  const field = (s: string, value: string) =>
    set(
      document.querySelector<HTMLInputElement>(".modelConfig form " + s)!,
      value,
    );
  const selectProvider = (id: string) => select(".providerFields select", id);
  const routes = allConnections();
  let count = 0;
  async function verify(name: string) {
    const route = routes.find((x) => x.name === name)!;
    const expected = compatibility(route.profile);
    if (!get(".connectionHealth dl")) click(".healthDisclosure");
    await wait(
      () =>
        Object.entries(expected).every(
          ([key, value]) =>
            get('[data-feature="' + key + '"]')?.dataset.support === value,
        ),
      "pilot-" + name,
    );
    if (
      document.querySelectorAll(".connectionHealth dl div").length !==
      Object.keys(expected).length
    )
      throw Error("Incomplete feature list " + name);
    if (
      [".appSettingsMain", ".connectionHealth", ".appSettingsNav button"].some(
        (selector) =>
          [...document.querySelectorAll(selector)].some(
            (el) => el.scrollWidth > el.clientWidth + 2,
          ),
      )
    )
      throw Error("Horizontal overflow " + name);
    count++;
  }
  await wait(
    () => !!get('.firstRun[data-step="connect"] [data-welcome-action]'),
    "welcome-first-connection",
  );
  click('.firstRun [data-language="en"]');
  await wait(
    () => get(".firstRun h2")?.textContent === "Connect your first model",
    "welcome-english",
  );
  click("[data-welcome-action]");
  await wait(() => !!get(".providerFields select"), "welcome-model-center");
  for (const provider of providers) {
    const { id } = provider;
    selectProvider(id);
    const methods = loginMethods(provider);
    await wait(
      () =>
        get(".providerFields select")
          ?.querySelector("option:checked")
          ?.getAttribute("value") === id,
      "pilot-choose-" + id,
    );
    for (const source of methods) {
      if (methods.length > 1) {
        const button = [
          ...document.querySelectorAll<HTMLButtonElement>(
            ".accountSources button",
          ),
        ].find((x) => x.textContent === loginNames[source])!;
        button.click();
        await wait(
          () => button.getAttribute("aria-pressed") === "true",
          "pilot-ready-" + source,
        );
      }
      await verify(id + "/" + source);
    }
    if (methods.length) click(".connectionModes button:nth-child(2)");
    await wait(
      () => !!get(".modelConfig form input[type=password]"),
      "pilot-api-" + id,
    );
    await verify(id);
  }
  for (const protocol of ["responses", "gemini", "claude"]) {
    select(".modelConfig form select", protocol);
    await wait(
      () =>
        !!get(
          ".modelConfig form select option:checked[value=" + protocol + "]",
        ),
      "pilot-protocol-" + protocol,
    );
    await verify("custom/" + protocol);
  }
  if (count !== routes.length) throw Error("Not all routes visited");
  select(".modelConfig form select", "chat");
  await wait(
    () =>
      !!get(
        '.connectionHealth [data-feature="automatic"][data-support="route"]',
      ),
    "pilot-custom-chat",
  );
  field(
    'input[placeholder="https://…/v1"]',
    "http://127.0.0.1:42971/pilot-health",
  );
  await wait(() => !!get("[data-probe]:enabled"), "pilot-local-probe-enabled");
  field("input[type=password]", "synthetic-no-send");
  click("[data-probe]");
  await wait(
    () =>
      !!get(".connectionHealth [role=status]")?.textContent?.includes(
        "HTTP 204",
      ),
    "pilot-head-without-credentials",
  );
  click(".healthDisclosure");
  field('input[placeholder="Enter the provider’s model name"]', "sample-model");
  await wait(
    () => !!get("[data-test-connection]:enabled"),
    "pilot-test-button",
  );
  click("[data-test-connection]");
  await wait(
    () =>
      get(".appConfirmMessage")?.textContent ===
      "Send an API test message to sample-model at http://127.0.0.1:42971/pilot-health? Charges may apply.",
    "pilot-cost-warning",
  );
  if (get(".appConfirm")?.textContent?.includes("synthetic-no-send"))
    throw Error("The cost warning disclosed a key");
  click('[data-confirm-action="cancel"]');
  await wait(
    () =>
      !get(".appConfirm") &&
      !get(".connectionTestResult") &&
      !!get("[data-test-connection]:enabled"),
    "pilot-test-cancelled",
  );
  const response = await api<{ status: number }>("probeEndpoint", {
    url: "http://127.0.0.1:42971/pilot-health",
  });
  if (response.status !== 204)
    throw Error("A generation request was sent before approval");
  field("input[type=password]", "");
  await wait(
    () => !!get(".modelConfig form button.primary:enabled"),
    "pilot-save-ready",
  );
  click(".modelConfig form button.primary");
  await wait(() => !!get(".firstRun[data-step=sample]"), "pilot-sample-ready");
  click("[data-welcome-action]");
  const composer = () =>
    document.querySelector<HTMLTextAreaElement>("#prompt")!;
  await wait(
    () => composer()?.value.startsWith("Make a table") && !get(".firstRun"),
    "pilot-draft-only",
  );
  const meta = await api<Meta>("overview");
  if (
    meta.profiles.length !== 1 ||
    meta.jobs.length ||
    get(".messages .message")
  )
    throw Error("Sample unexpectedly sent");
}
