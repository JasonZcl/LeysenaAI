import { feedback } from "./native-feedback";
import { ConnectionHealth } from "./ConnectionHealth";
import { uiText } from "./language";
import {
  plannedSearchRestriction,
  toolVendor,
  toolRestriction,
  usesRetrieval,
} from "./tool-services";
import { scheduleDraft } from "./timing";
import { Activity, track } from "./activity";
import { TaskCleanupButton, TaskPinButton } from "./TaskCleanup";
import { Catalog } from "./control";
import { AccountLogin } from "./AccountLogin";
import {
  connectionLabel,
  fresh,
  localService,
  loginMethods,
  loginNames,
  providers,
  serviceOf,
  type Login,
} from "./providers";
import { toolLabels } from "./tools";
import {
  Dest,
  ProjectOptions,
  Runs,
  PlanBatch,
  Organize,
  ArtifactFolders,
  unfiledCategory,
} from "./organize";
import { ResultPreview } from "./preview";
import { confirm, Modal } from "./dialogs";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  KeyRound,
  LogIn,
  UserRound,
  Plus,
  Play,
  Trash2,
  Pause,
  Pencil,
  ArrowUpRight,
  Bookmark,
  FileText,
  Cpu,
  Paperclip,
  Download,
  Search,
  Folder,
  Check,
} from "lucide-react";
import {
  api,
  presets,
  copy,
  workflows,
  formats,
  when,
  labels,
  repeats,
  readFile,
  docsAccept,
  type Profile,
  type Meta,
  type Folder as FolderT,
  type Job,
  type Attachment,
  type Doc,
  type Task,
  type Chat,
} from "./core";
import { useRows } from "./use-rows";
import { ListFooter } from "./list-footer";
export { Message } from "./deferred-ui";

export type Shared = {
  meta: Meta;
  refresh: () => void;
  close: () => void;
  info: (s: string) => void;
  open: (id: string) => void;
  tick: number;
};
function MemberConnection({
  profile,
  signIn,
  manage,
  choose,
  close,
  refresh,
  remove,
}: Pick<Shared, "close" | "refresh"> & {
  profile?: Profile;
  signIn: () => void;
  manage: () => void;
  choose: (id: string) => void;
  remove: (p: Profile) => void;
}) {
  const [pending, wait] = useState(false);
  const [status, setStatus] = useState<{ email: string; models: string[] }>();
  const [error, fail] = useState("");
  const [model, select] = useState(profile?.model || "");
  async function check() {
    if (!profile) return;
    wait(true);
    setStatus(undefined);
    fail("");
    try {
      setStatus(
        await api<{ email: string; models: string[] }>("checkMember", {
          id: profile.id,
        }),
      );
    } catch (e) {
      fail(feedback(String(e)));
    } finally {
      wait(false);
    }
  }
  async function useMember() {
    if (!profile) return;
    wait(true);
    try {
      if (model !== profile.model) {
        await api("saveProfile", {
          ...profile,
          model,
          remember: !!profile.remember,
        });
        refresh();
      }
      choose(profile.id);
      close();
    } catch (e) {
      fail(feedback(String(e)));
    } finally {
      wait(false);
    }
  }
  const missing = status && !status.models.includes(model);
  return (
    <section className="memberConnection" aria-label={uiText("ChatGPT 账号")}>
      <div className="memberIntro">
        <div className="memberIcon">
          <UserRound />
        </div>
        <h3>{profile?.name || uiText("登录 ChatGPT")}</h3>
        <p>
          {profile
            ? uiText("此连接使用 ChatGPT 额度，无需 API 密钥。")
            : uiText(
                "在浏览器中完成授权，即可使用 ChatGPT 账号额度。无需填写 API 密钥或模型 ID。",
              )}
        </p>
        {!profile && (
          <button className="primary" onClick={signIn}>
            <LogIn />
            {uiText("使用 ChatGPT 登录")}
          </button>
        )}
      </div>
      {!profile ? (
        <div className="memberDetails">
          <b>{uiText("授权后可在聊天区选择模型")}</b>
          <small>
            {uiText(
              "登录由本机 Codex CLI 处理，账号独立保存。聊天区可切换账号支持的 Codex 模型、速度和思考强度。支持文字对话和单独搜索，绘图和实时语音需另配 API 服务。",
            )}
          </small>
        </div>
      ) : (
        <>
          <label>
            {uiText("会员模型")}
            {status ? (
              <select
                aria-label={uiText("会员模型")}
                value={model}
                onChange={(e) => select(e.target.value)}
              >
                {missing && (
                  <option disabled value={model}>
                    {model}
                    {uiText("（不可用）")}
                  </option>
                )}
                {status.models.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            ) : (
              <b>{model}</b>
            )}
          </label>
          {status && (
            <small role="status" className="feedback">
              {missing
                ? uiText("账号已登录，请选择可用模型")
                : uiText("会员连接正常")}{" "}
              · {status.email} · {status.models.length} {uiText("个可用模型")}
            </small>
          )}
          {error && (
            <small role="alert" className="danger">
              {error}
            </small>
          )}
          <small>{uiText("测试只核对账号和可用模型，不发送对话消息。")}</small>
          <div className="bar">
            <button
              className="outline"
              disabled={pending}
              onClick={() => void check()}
            >
              {pending ? uiText("处理中…") : uiText("测试连接")}
            </button>
            <button disabled={pending} onClick={manage}>
              {uiText("余额与会员")}
            </button>
            <div className="grow" />
            <button
              disabled={pending || !!missing || !!error}
              className="primary"
              onClick={() => void useMember()}
            >
              <Check />
              {model === profile.model
                ? uiText("使用此连接")
                : uiText("保存并使用")}
            </button>
          </div>
          <div className="bar">
            <button disabled={pending} onClick={signIn}>
              <LogIn />
              {uiText("使用 ChatGPT 登录")}
            </button>
            <div className="grow" />
            <button
              className="danger"
              disabled={pending}
              onClick={() => remove(profile)}
            >
              <Trash2 />
              {uiText("移除连接")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export function Settings({
  meta,
  refresh,
  close,
  info,
  choose,
  manage,
  signIn,
  active,
  embedded = false,
}: Shared & {
  active: string;
  embedded?: boolean;
  manage: (id?: string) => void;
  choose: (id: string) => void;
  signIn: (id: string) => void;
}) {
  const initial =
    meta.profiles.find((x) => x.id === active) ?? fresh(providers[0]);
  const [p, set] = useState(initial);
  const provider = serviceOf(p);
  const methods = loginMethods(provider);
  const [login, selectLogin] = useState<Login | undefined>(
    initial.member ? "chatgpt" : initial.id ? initial.access : methods[0],
  );
  const local = localService(provider);
  const [key, secret] = useState(""),
    [clear, erase] = useState(false),
    [busy, wait] = useState(false);
  const [testResult, setTestResult] = useState<{
    scope: string;
    state: "confirming" | "loading" | "success" | "error";
    message: string;
  }>();
  const testSequence = useRef(0);
  const testActive = useRef<string | null>(null);
  const testFeedback = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  // This signature is kept in memory only; credentials are never logged or cached.
  const testScope = JSON.stringify([
    p.id,
    p.url,
    p.protocol,
    p.model,
    p.envKey,
    p.member,
    p.access,
    login,
    key,
    clear,
  ]);
  const currentTestScope = useRef(testScope);
  currentTestScope.current = testScope;
  const shownTest = testResult?.scope === testScope ? testResult : undefined;
  const testing =
    shownTest?.state === "confirming" || shownTest?.state === "loading";
  useLayoutEffect(() => {
    const result = testFeedback.current;
    if (!result || !shownTest || shownTest.state === "confirming") return;
    const viewport = result.closest<HTMLElement>(".appSettingsMain, .dialog");
    if (!viewport) return;
    const box = result.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    const top = bounds.top + viewport.clientTop + 8;
    const bottom = bounds.top + viewport.clientTop + viewport.clientHeight - 8;
    // Match block:nearest within this pane only. A long result keeps its heading
    // visible; no focus change or outer/background scrolling is needed.
    if (box.height > bottom - top || box.top < top)
      viewport.scrollTop += box.top - top;
    else if (box.bottom > bottom) viewport.scrollTop += box.bottom - bottom;
  }, [shownTest?.scope, shownTest?.state, shownTest?.message]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      testSequence.current++;
      testActive.current = null;
    };
  }, []);
  useEffect(() => {
    testSequence.current++;
    testActive.current = null;
    setTestResult(undefined);
  }, [testScope]);
  async function testConnection() {
    if (busy || testActive.current === testScope) return;
    if (!p.id && p.url === presets[0][2] && !key.trim() && !p.envKey) {
      setTestResult({
        scope: testScope,
        state: "error",
        message: uiText(
          "尚未填写 API 密钥。使用会员额度请切换到「账号登录」。",
        ),
      });
      return;
    }
    const request = ++testSequence.current;
    const scope = testScope;
    testActive.current = scope;
    const isCurrent = () =>
      mounted.current &&
      testSequence.current === request &&
      currentTestScope.current === scope;
    setTestResult({ scope, state: "confirming", message: "" });
    try {
      const accepted = await confirm(
        uiText(
          "向 {0} 的 {1} 发送一条 API 测试消息？可能产生费用。",
          p.url,
          p.model,
        ),
        {
          title: local ? uiText("测试本地连接") : uiText("测试 API 连接"),
          confirmLabel: uiText("发送测试"),
        },
      );
      if (!isCurrent()) return;
      if (!accepted) {
        setTestResult(undefined);
        return;
      }
      setTestResult({
        scope,
        state: "loading",
        message: uiText("正在等待服务返回…"),
      });
      const reply = await api<string>("testModel", { ...p, key, clear });
      if (isCurrent())
        setTestResult({ scope, state: "success", message: reply });
    } catch (error) {
      if (isCurrent())
        setTestResult({
          scope,
          state: "error",
          message: feedback(String(error)),
        });
    } finally {
      if (testSequence.current === request) testActive.current = null;
    }
  }
  const edit = (next: Profile) => {
    set(next);
    selectLogin(
      next.member
        ? "chatgpt"
        : next.id
          ? next.access
          : loginMethods(serviceOf(next))[0],
    );
    secret("");
    erase(false);
  };
  function changeMethod(method?: Login) {
    if (p.id || login === method) return;
    secret("");
    erase(false);
    selectLogin(method);
  }
  const add = () => edit(fresh(providers[0]));
  const save = async () => {
    wait(true);
    try {
      const id = await api<string>("saveProfile", {
        ...p,
        key,
        remember: !!p.remember,
        clear,
      });
      choose(id);
      refresh();
      close();
      info(uiText("已保存并选用 ") + p.model);
    } finally {
      wait(false);
    }
  };
  async function remove(profile: Profile) {
    if (
      !(await confirm(
        profile.member
          ? uiText(
              "移除这个 ChatGPT 连接？需要注销独立账号时，请先在余额与会员中退出。",
            )
          : profile.access
            ? uiText(
                "移除此连接及其在应用中保存的凭据？服务商端的授权仍需自行撤销。",
              )
            : uiText("移除该连接和保存的密钥？"),
        {
          title: uiText("移除模型连接"),
          confirmLabel: uiText("移除连接"),
          tone: "danger",
        },
      ))
    )
      return;
    await api("removeProfile", { id: profile.id });
    refresh();
    add();
  }
  const content = (
    <div className="settings">
      <aside>
        <button className="outline full" disabled={busy} onClick={add}>
          <Plus />
          {uiText("添加连接")}
        </button>
        {meta.profiles.map((x) => (
          <button
            className={"full " + (x.id === p.id ? "active" : "")}
            key={x.id}
            onClick={() => edit(x)}
          >
            {x.member || x.access ? <UserRound /> : <Cpu />}
            <span className="truncate">
              {x.name}
              <small>
                {connectionLabel(x)} · {x.model}
              </small>
            </span>
          </button>
        ))}
        <div className="grow" />
        <button className="full" onClick={() => manage(p.id || undefined)}>
          {uiText("余额与会员")}
        </button>
      </aside>
      <div className="modelConfig">
        <div className="providerFields">
          <label>
            {uiText("模型服务商")}
            <select
              aria-label={uiText("模型服务商")}
              disabled={!!p.id || busy}
              value={provider.id}
              onChange={(e) =>
                edit(fresh(providers.find((x) => x.id === e.target.value)!))
              }
            >
              {providers.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
          {!p.id && methods.length > 0 ? (
            <div>
              {uiText("连接方式")}
              <div
                className="connectionModes"
                role="group"
                aria-label={uiText("连接方式")}
              >
                <button
                  aria-pressed={!!login}
                  disabled={busy}
                  onClick={() => changeMethod(login || methods[0])}
                >
                  <UserRound />
                  {uiText("账号登录")}
                </button>
                <button
                  aria-pressed={!login}
                  disabled={busy}
                  onClick={() => changeMethod()}
                >
                  <KeyRound />
                  {uiText("API 密钥")}
                </button>
              </div>
            </div>
          ) : (
            <div>
              {uiText("连接方式")}
              <div className="methodSummary">
                {login ? <UserRound /> : local ? <Cpu /> : <KeyRound />}
                {login
                  ? loginNames[login] + uiText(" 账号")
                  : local
                    ? uiText("本地服务 · 密钥可选")
                    : provider.id === "custom"
                      ? uiText("自定义 API")
                      : uiText("API 密钥")}
              </div>
            </div>
          )}
        </div>
        {p.id && (
          <small className="connectionHint">
            {uiText("如需更换服务商或连接方式，请点击左侧「添加连接」。")}
          </small>
        )}
        {!p.id && login && methods.length > 1 && (
          <div
            className="accountSources"
            role="group"
            aria-label={uiText("授权来源")}
          >
            <span>{uiText("授权来源")}</span>
            {methods.map((m) => (
              <button
                key={m}
                aria-pressed={login === m}
                onClick={() => changeMethod(m)}
              >
                {loginNames[m]}
              </button>
            ))}
          </div>
        )}
        <ConnectionHealth
          key={JSON.stringify([p.id, provider.id, login])}
          profile={p}
          login={login}
          hasKey={!!key.trim() && !clear}
        />
        {login === "chatgpt" ? (
          <MemberConnection
            key={p.id || "new"}
            profile={p.id ? p : undefined}
            signIn={() => signIn(p.id)}
            manage={() => manage(p.id || undefined)}
            choose={choose}
            close={close}
            refresh={refresh}
            remove={remove}
          />
        ) : login ? (
          <AccountLogin
            key={[provider.id, login, p.id].join("/")}
            profile={p.id ? p : undefined}
            provider={provider}
            source={login}
            remove={remove}
            onSaved={(id) => {
              choose(id);
              refresh();
              close();
              info(uiText("已连接 ") + loginNames[login]);
            }}
          />
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="two">
              <label>
                {uiText("连接名称")}
                <input
                  required
                  maxLength={120}
                  value={p.name}
                  onChange={(e) => set({ ...p, name: e.target.value })}
                />
              </label>
              <label>
                {uiText("协议")}
                <select
                  value={p.protocol}
                  disabled={!!p.id}
                  onChange={(e) => {
                    secret("");
                    set({ ...p, envKey: 0, protocol: e.target.value });
                  }}
                >
                  <option value="chat">Chat Completions</option>
                  <option value="responses">OpenAI Responses</option>
                  <option value="claude">Claude Messages</option>
                  <option value="gemini">Gemini</option>
                </select>
              </label>
            </div>
            <label>
              {uiText("API 基础地址")}
              <input
                required
                disabled={!!p.id}
                value={p.url}
                placeholder="https://…/v1"
                onBlur={() => {
                  if (!p.id)
                    set((old) => ({
                      ...old,
                      url: old.url
                        .trim()
                        .replace(
                          /\/(?:chat\/completions|responses|messages)\/?$/,
                          "",
                        ),
                    }));
                }}
                onChange={(e) => {
                  set({ ...p, envKey: 0, url: e.target.value });
                  secret("");
                }}
              />
            </label>
            <label>
              {uiText("模型 ID")}
              <input
                required
                value={p.model}
                placeholder={uiText("填写服务商提供的模型名称")}
                onChange={(e) => set({ ...p, model: e.target.value })}
              />
            </label>
            <small>
              {uiText("连接后，可在聊天区选择模型及其支持的思考强度、速度。")}
            </small>
            {(p.reasoningEffort || p.serviceTier) && (
              <div className="bar">
                <small>
                  {uiText("连接默认设置：")}
                  {[p.reasoningEffort, p.serviceTier]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
                <button
                  type="button"
                  onClick={() =>
                    set({ ...p, reasoningEffort: "", serviceTier: "" })
                  }
                >
                  {uiText("恢复默认生成设置")}
                </button>
              </div>
            )}
            {["chat", "responses"].includes(p.protocol) && (
              <>
                {p.protocol === "chat" && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={
                        !!p.requestStreamUsage || p.url === presets[0][2]
                      }
                      disabled={p.url === presets[0][2]}
                      onChange={(e) =>
                        set({ ...p, requestStreamUsage: +e.target.checked })
                      }
                    />
                    {uiText("请求返回流式用量")}
                  </label>
                )}
                <small>
                  {uiText("请按模型支持的选项设置，部分网关不支持额外参数。")}
                </small>
              </>
            )}
            <Catalog
              key={[p.id, p.url, p.protocol].join("/")}
              p={p}
              secret={key}
              onSelect={(model) => set({ ...p, model })}
            />
            <label>
              {uiText("API 密钥")}
              <input
                type="password"
                autoComplete="off"
                value={key}
                disabled={clear}
                placeholder={
                  p.id
                    ? uiText("留空沿用原密钥")
                    : local || provider.id === "custom"
                      ? uiText("无需认证时可留空")
                      : uiText("填写服务商提供的 API 密钥")
                }
                onChange={(e) => secret(e.target.value)}
              />
            </label>
            <div className="row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!p.remember}
                  disabled={clear}
                  onChange={(e) =>
                    set({ ...p, remember: Number(e.target.checked) })
                  }
                />
                {uiText("在系统凭据库记住密钥")}
              </label>
              {p.id && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={clear}
                    onChange={(e) => erase(e.target.checked)}
                  />
                  {uiText("清除密钥")}
                </label>
              )}
            </div>
            {(presets.slice(0, 14).some((x) => x[2] === p.url) ||
              ["qwen", "grok"].includes(toolVendor(p.url))) && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!p.envKey}
                  onChange={(e) => set({ ...p, envKey: +e.target.checked })}
                />
                {uiText("无密钥时读取官方服务的环境变量")}
              </label>
            )}
            <button
              type="button"
              data-test-connection
              disabled={busy || testing || !p.model}
              onClick={() => void testConnection()}
            >
              {shownTest?.state === "loading"
                ? uiText("正在测试…")
                : local
                  ? uiText("测试本地连接")
                  : uiText("测试 API 连接")}
            </button>
            {shownTest && shownTest.state !== "confirming" && (
              <div
                ref={testFeedback}
                className="connectionTestResult"
                data-state={shownTest.state}
                role={shownTest.state === "error" ? "alert" : "status"}
                aria-live={shownTest.state === "error" ? "assertive" : "polite"}
                aria-busy={shownTest.state === "loading"}
              >
                <strong>
                  {shownTest.state === "loading"
                    ? uiText("正在测试连接")
                    : shownTest.state === "success"
                      ? uiText("连接成功 · 测试回复")
                      : uiText("连接测试未完成")}
                </strong>
                <p>{shownTest.message}</p>
              </div>
            )}
            <small>
              {p.id
                ? uiText("更换地址或协议请另建连接。")
                : uiText("仅将对话和本轮附件发送到选定的模型地址。")}{" "}
              {uiText("未勾选时，密钥仅本次运行有效。")}
            </small>
            <div className="bar">
              {p.id && (
                <button
                  type="button"
                  className="danger"
                  onClick={() => void remove(p)}
                >
                  <Trash2 />
                  {uiText("移除连接")}
                </button>
              )}
              <div className="grow" />
              <button
                disabled={busy || testing}
                className="primary"
                type="submit"
              >
                <Check />
                {uiText("保存并使用")}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
  return embedded ? (
    content
  ) : (
    <Modal title={uiText("模型中心")} close={close} wide>
      {content}
    </Modal>
  );
}
export function FolderEdit({
  folder,
  close,
  refresh,
}: Shared & { folder: FolderT }) {
  const [f, set] = useState(folder);
  return (
    <Modal
      title={
        (f.id ? uiText("编辑") : uiText("新建")) +
        (f.kind === "project" ? uiText("项目") : uiText("分组"))
      }
      close={close}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await api("folder", f);
          refresh();
          close();
        }}
      >
        <label>
          {uiText("名称")}
          <input
            autoFocus
            required
            value={f.name}
            onChange={(e) => set({ ...f, name: e.target.value })}
            maxLength={60}
          />
        </label>
        {f.kind === "project" && (
          <label>
            {uiText("项目指令")}
            <textarea
              rows={5}
              value={f.instructions}
              maxLength={4000}
              onChange={(e) => set({ ...f, instructions: e.target.value })}
              placeholder={uiText("将随项目内每次请求一起发送")}
            />
          </label>
        )}
        {f.kind === "project" && (
          <ProjectOptions f={f} set={set} refresh={refresh} />
        )}
        <div className="bar">
          {f.id && (
            <button
              type="button"
              className="danger"
              onClick={async () => {
                if (await confirm(uiText("解除归类并保留全部会话？"))) {
                  await api("ungroup", f);
                  refresh();
                  close();
                }
              }}
            >
              {uiText("解散并保留会话")}
            </button>
          )}
          <div className="grow" />
          <button type="submit" className="primary">
            {uiText("保存")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function ChatEdit({
  chat,
  meta,
  refresh,
  close,
  removed,
  onModelSaved,
}: Shared & { chat: Chat; removed: () => void; onModelSaved?: () => void }) {
  const [fixed, model] = useState(chat.fixedModel || "");
  const [name, set] = useState(chat.title),
    [folder, move] = useState(chat.folder || ""),
    [secondary, group] = useState(chat.secondary || "");
  return (
    <Modal title={uiText("管理会话")} close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const modelChanged = fixed.trim() !== (chat.fixedModel || "");
          const moved =
            folder !== (chat.folder || "") ||
            secondary !== (chat.secondary || "");
          const changes = {
            ...(name !== chat.title && { name }),
            ...(modelChanged && { profile: chat.profile, model: fixed.trim() }),
            ...(moved && {
              folder,
              secondary:
                meta.folders.find((f) => f.id === folder)?.kind === "project"
                  ? secondary
                  : "",
            }),
          };
          if (Object.keys(changes).length) {
            await api("editChat", { id: chat.id, ...changes });
            if (modelChanged) onModelSaved?.();
            refresh();
          }
          close();
        }}
      >
        <label>
          {uiText("会话标题")}
          <input
            autoFocus
            required
            maxLength={100}
            value={name}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        {chat.profile && (
          <label>
            {uiText("此会话使用的模型 ID")}
            <input
              value={fixed}
              placeholder={
                meta.profiles.find((p) => p.id === chat.profile)?.model
              }
              onChange={(e) => model(e.target.value)}
            />
          </label>
        )}
        <label>
          {uiText("所属项目或分组")}
          <select value={folder} onChange={(e) => move(e.target.value)}>
            <option value="">{uiText("未分组")}</option>
            {meta.folders.map((f) => (
              <option value={f.id} key={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        {meta.folders.find((f) => f.id === folder)?.kind === "project" && (
          <label>
            {uiText("同时加入分组")}
            <select value={secondary} onChange={(e) => group(e.target.value)}>
              <option value="">{uiText("不加入分组")}</option>
              {meta.folders
                .filter((f) => f.kind === "group")
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        <div className="bar">
          <button
            type="button"
            className="danger"
            onClick={async () => {
              if (
                await confirm(uiText("永久删除新版中的这段会话和关联成果？"), {
                  title: uiText("删除会话"),
                  confirmLabel: uiText("永久删除"),
                  tone: "danger",
                })
              ) {
                await api("deleteChat", chat);
                removed();
                refresh();
                close();
              }
            }}
          >
            {uiText("删除会话")}
          </button>
          <button
            type="button"
            onClick={async () => {
              await api("pin", chat);
              refresh();
              close();
            }}
          >
            {chat.pinned ? uiText("取消置顶") : uiText("置顶会话")}
          </button>
          <div className="grow" />
          <button className="primary">{uiText("保存")}</button>
        </div>
      </form>
    </Modal>
  );
}
const librarySections = [
  ["all", "全部"],
  ["documents", "导入资料"],
  ["artifacts", "生成成果"],
  ["favorites", "我的收藏"],
] as const;
type LibrarySection = (typeof librarySections)[number][0];

export function Library({
  attach,
  show,
  ...shared
}: Shared & {
  attach: (v: Attachment) => void;
  show: (id: number) => void;
}) {
  const { tick, refresh, info } = shared;
  const [section, setSection] = useState<LibrarySection>("all");
  const [q, search] = useState(""),
    [doc, select] = useState<(Attachment & { id: string }) | null>(null),
    [busy, wait] = useState(false);
  async function previewDocument(d: Doc) {
    const [item] = await api<(Attachment & { id: string })[]>("document", {
      id: d.id,
    });
    if (!item) {
      info(uiText("这份资料已不存在，请刷新后重试"));
      refresh();
      return;
    }
    select(item);
  }
  return (
    <div className="page libraryPage">
      <div
        className="tabs libraryTabs"
        role="group"
        aria-label={uiText("资料分类")}
      >
        {librarySections.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={section === key ? "active" : ""}
            aria-pressed={section === key}
            onClick={() => setSection(key)}
          >
            {uiText(label)}
          </button>
        ))}
      </div>
      <div className="toolbar libraryToolbar">
        <Search />
        <input
          type="search"
          aria-label={uiText("搜索资料和成果")}
          placeholder={
            section === "all"
              ? uiText("搜索资料、成果、正文或会话")
              : section === "documents"
                ? uiText("搜索资料名称或正文")
                : uiText("搜索成果、正文、会话或模型")
          }
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        <div className="grow" />
        <label className="primary button">
          <Plus />
          {busy ? uiText("正在提取…") : uiText("导入资料")}
          <input
            hidden
            type="file"
            multiple
            disabled={busy}
            accept={docsAccept}
            onChange={async (e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = "";
              wait(true);
              try {
                await track(
                  uiText("批量导入 · ") + files.length + uiText(" 份资料"),
                  async (stopped) => {
                    let count = 0;
                    for (const f of files) {
                      if (stopped()) break;
                      const doc = await readFile(f);
                      if (stopped()) break;
                      await api("addDoc", doc);
                      count++;
                    }
                    if (count > 0) {
                      search("");
                      setSection("documents");
                    }
                    info(uiText("已导入 ") + count + uiText(" 份资料"));
                  },
                  true,
                );
              } finally {
                wait(false);
                refresh();
              }
            }}
          />
        </label>
      </div>
      {section === "all" || section === "documents" ? (
        <LibraryGrid
          section={section}
          tick={tick}
          q={q}
          onDocument={previewDocument}
          onArtifact={show}
        />
      ) : (
        <Tasks
          key={section}
          {...shared}
          artifacts
          show={show}
          libraryQuery={q}
          favoritesOnly={section === "favorites"}
        />
      )}
      {doc && (
        <Modal title={uiText("资料预览")} close={() => select(null)} wide>
          <input
            value={doc.name}
            onChange={(e) => select({ ...doc, name: e.target.value })}
          />
          <pre className="preview">{doc.text}</pre>
          <div className="bar">
            <button
              className="danger"
              onClick={async () => {
                if (
                  await confirm(uiText("从资料库删除这份资料？"), {
                    title: uiText("删除资料"),
                    confirmLabel: uiText("删除资料"),
                    tone: "danger",
                  })
                ) {
                  await api("deleteDoc", { id: doc.id });
                  refresh();
                  select(null);
                }
              }}
            >
              {uiText("删除")}
            </button>
            <button
              onClick={async () => {
                await api("renameDoc", { id: doc.id, name: doc.name });
                refresh();
                select(null);
              }}
            >
              {uiText("保存名称")}
            </button>
            <div className="grow" />
            <button
              className="primary"
              onClick={() => {
                attach(doc);
              }}
            >
              <Paperclip />
              {uiText("引用到对话")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

type LibraryEntry =
  | (Doc & { entryType?: "document" })
  | (Pick<Doc, "name" | "created" | "preview"> & {
      entryType: "artifact";
      id: number;
      favorite: number;
      tool: string | null;
    });

function LibraryGrid({
  section,
  tick,
  q,
  onDocument,
  onArtifact,
}: {
  section: "all" | "documents";
  tick: number;
  q: string;
  onDocument: (doc: Doc) => Promise<void>;
  onArtifact: (mid: number) => void;
}) {
  const { rows, more, load, loading, error } = useRows<LibraryEntry>(
    section === "all" ? "libraryFeed" : "library",
    { q },
    tick,
  );
  return (
    <>
      <div className="docgrid" aria-busy={loading}>
        {rows.map((row) => {
          const artifact = row.entryType === "artifact";
          const source = !artifact
            ? uiText("导入资料")
            : row.tool === "snippet"
              ? uiText("代码片段")
              : row.tool === "analysisFile"
                ? uiText("分析文件")
                : uiText("生成成果");
          return (
            <button
              key={`${row.entryType ?? "document"}:${row.id}`}
              data-source={row.entryType ?? "document"}
              title={row.name}
              onClick={() => {
                if (row.entryType === "artifact") onArtifact(row.id);
                else void onDocument(row);
              }}
            >
              <small className="librarySource">
                {artifact && row.favorite ? <Bookmark /> : <FileText />}
                {source}
                {artifact && !!row.favorite && uiText(" · 已收藏")}
              </small>
              <b>{row.name || uiText("未命名成果")}</b>
              <span>{row.preview}</span>
              <small className="libraryDate">
                {when(row.created)}
                {!artifact && uiText(" · {0} 字", row.length)}
              </small>
            </button>
          );
        })}
      </div>
      {!rows.length && !loading && !error && (
        <Empty
          icon={<Folder />}
          title={
            q.trim()
              ? uiText("没有匹配的结果")
              : section === "all"
                ? uiText("资料库还是空的")
                : uiText("还没有导入资料")
          }
          body={
            q.trim()
              ? uiText("试试其他关键词或切换分类。")
              : section === "all"
                ? uiText("导入的资料、生成的文档和收藏的回复都会显示在这里。")
                : uiText(
                    "导入 Word、Excel、PPT、PDF、文本或 CSV，在对话中引用正文。",
                  )
          }
        />
      )}
      <ListFooter
        label={uiText("资料")}
        hasRows={rows.length > 0}
        {...{ loading, error, more, load }}
      />
    </>
  );
}

export function Empty({
  title,
  body,
  icon,
}: {
  title: string;
  body: string;
  icon: ReactNode;
}) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      <p>{body}</p>
    </div>
  );
}

type TaskViewProps = Shared & { show: (id: number) => void } & (
    | { artifacts: false; start: () => void }
    | { artifacts: true; libraryQuery: string; favoritesOnly: boolean }
  );

export function Tasks(props: TaskViewProps) {
  const { artifacts, meta, open, tick, show, refresh, info } = props;
  const [taskQuery, search] = useState(""),
    [id, filter] = useState("");
  const [filterKind, type] = useState(""),
    [category, categorize] = useState(""),
    [project, group] = useState(""),
    [trash, bin] = useState(false),
    [selected, pick] = useState<number[]>([]),
    [batch, manage] = useState(false),
    [folderManager, manageFolders] = useState(false),
    [categories, folders] = useState<string[]>([]),
    [from, since] = useState(""),
    [to, until] = useState(""),
    [model, byModel] = useState(""),
    [chat, byChat] = useState(""),
    [chats, options] = useState<Chat[]>([]);
  const q = props.artifacts ? props.libraryQuery : taskQuery;
  const favoritesOnly = props.artifacts && props.favoritesOnly;
  const kind = favoritesOnly ? "favorites" : filterKind;
  useEffect(() => {
    if (!artifacts) return;
    let active = true;
    void api<{ category: string }[]>("categories")
      .then((items) => {
        if (active) folders(items.map((item) => item.category));
      })
      .catch((error) => {
        if (active)
          info(uiText("文件夹列表加载失败 · ") + feedback(String(error)));
      });
    void api<Chat[]>("choices")
      .then((items) => {
        if (active) options(items);
      })
      .catch((error) => {
        if (active)
          info(uiText("会话筛选选项加载失败 · ") + feedback(String(error)));
      });
    return () => {
      active = false;
    };
  }, [tick, artifacts, info]);
  useEffect(
    () => pick([]),
    [kind, category, project, trash, q, from, to, model, chat],
  );
  const { rows, more, load, loading, error } = useRows<Task>(
    artifacts ? "artifacts" : "tasks",
    {
      q,
      id,
      kind,
      paused: meta.paused,
      category: category === unfiledCategory ? "" : category,
      unfiled: category === unfiledCategory,
      project,
      trash,
      model,
      chat,
      from: from ? +new Date(from + "T00:00") : undefined,
      to: to ? +new Date(to + "T23:59:59.999") + 1 : undefined,
    },
    tick,
  );
  useEffect(() => {
    if (!artifacts || !batch || loading || error) return;
    const visibleIds = new Set(rows.map((row) => row.id));
    pick((ids) => {
      const retained = ids.filter((id) => visibleIds.has(id));
      return retained.length === ids.length ? ids : retained;
    });
  }, [artifacts, batch, loading, error, rows]);
  return (
    <div className={artifacts ? "libraryResults" : "page"}>
      <div className="toolbar">
        {!artifacts && (
          <>
            <Search />
            <input
              value={q}
              onChange={(e) => search(e.target.value)}
              placeholder={uiText("搜索任务、模型或文件名")}
            />
          </>
        )}
        {!favoritesOnly && (
          <select
            aria-label={artifacts ? uiText("成果类型") : uiText("任务类型")}
            value={kind}
            onChange={(e) => type(e.target.value)}
          >
            <option value="">{uiText("所有类型")}</option>
            {artifacts ? (
              <>
                <option value="snippet">{uiText("代码片段")}</option>
                <option value="analysisFile">{uiText("分析文件")}</option>
              </>
            ) : (
              <>
                <option value="special">{uiText("隐藏普通对话")}</option>
                <option value="scheduled">{uiText("定时任务")}</option>
                <option value="files">{uiText("含文件")}</option>
              </>
            )}
            <option value="docs">{uiText("文档")}</option>
            {Object.entries(toolLabels)
              .filter(([k]) => k !== "voice")
              .map(([k, s]) => (
                <option key={k} value={k}>
                  {s}
                </option>
              ))}
          </select>
        )}
        {artifacts ? (
          <>
            <button
              onClick={() => {
                manage(!batch);
                pick([]);
              }}
            >
              {batch ? uiText("结束管理") : uiText("批量管理")}
            </button>
            <button onClick={() => bin(!trash)}>
              {trash
                ? favoritesOnly
                  ? uiText("返回收藏")
                  : uiText("返回成果")
                : uiText("回收站")}
            </button>
            <button onClick={() => manageFolders(true)}>
              {uiText("管理文件夹")}
            </button>
          </>
        ) : (
          <>
            <button className="primary" onClick={props.start}>
              {uiText("新建任务")}
            </button>
            <TaskCleanupButton refresh={refresh} info={info} />
          </>
        )}
        <div className="grow" />
        {!artifacts && (q || id || kind) && (
          <button
            onClick={() => {
              search("");
              type("");
              filter("");
            }}
          >
            {uiText("重置筛选")}
          </button>
        )}
        {!artifacts && (
          <select value={id} onChange={(e) => filter(e.target.value)}>
            <option value="">{uiText("全部状态")}</option>
            {Object.entries(labels).map(([v, n]) => (
              <option value={v} key={v}>
                {n}
              </option>
            ))}
          </select>
        )}
      </div>
      {!artifacts && <Activity />}
      {artifacts && (
        <details className="filters">
          <summary>{uiText("筛选 · 文件夹、项目、会话、模型和日期")}</summary>
          <div className="metrics">
            <select
              value={category}
              onChange={(e) => categorize(e.target.value)}
            >
              <option value="">{uiText("所有文件夹")}</option>
              <option value={unfiledCategory}>{uiText("未分类")}</option>
              {categories.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            <select value={project} onChange={(e) => group(e.target.value)}>
              <option value="">{uiText("所有项目")}</option>
              {meta.folders.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <select value={chat} onChange={(e) => byChat(e.target.value)}>
              <option value="">{uiText("所有会话")}</option>
              {chats.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title}
                </option>
              ))}
            </select>
            <input
              placeholder={uiText("模型 ID")}
              value={model}
              onChange={(e) => byModel(e.target.value)}
            />
            <input
              type="date"
              aria-label={uiText("起始日期")}
              value={from}
              onChange={(e) => since(e.target.value)}
            />
            <input
              type="date"
              aria-label={uiText("结束日期")}
              value={to}
              onChange={(e) => until(e.target.value)}
            />
          </div>
        </details>
      )}
      {artifacts && batch && (
        <Organize
          rows={rows}
          ids={selected}
          select={pick}
          refresh={refresh}
          trash={trash}
          info={info}
          categories={categories}
        />
      )}
      {artifacts && folderManager && (
        <ArtifactFolders
          categories={categories}
          current={category}
          changed={(_, next) => {
            categorize(next);
            refresh();
          }}
          close={() => manageFolders(false)}
          info={info}
        />
      )}
      {!rows.length && !loading && !error && (
        <Empty
          icon={<Bookmark />}
          title={
            q.trim() ||
            id ||
            filterKind ||
            category ||
            project ||
            from ||
            to ||
            model ||
            chat
              ? uiText("没有匹配的结果")
              : trash
                ? uiText("回收站为空")
                : favoritesOnly
                  ? uiText("还没有收藏")
                  : artifacts
                    ? uiText("还没有成果")
                    : uiText("还没有任务")
          }
          body={
            q.trim() ||
            id ||
            filterKind ||
            category ||
            project ||
            from ||
            to ||
            model ||
            chat
              ? uiText("试试其他关键词或调整筛选条件。")
              : trash
                ? uiText("移入回收站的成果会显示在这里。")
                : favoritesOnly
                  ? uiText("收藏的回复和成果会显示在这里。")
                  : artifacts
                    ? uiText("生成的文档和收藏的回复会显示在这里。")
                    : uiText("发起对话后，在这里查看进度、耗时和模型用量。")
          }
        />
      )}
      {rows.map((t) => (
        <div className="task" key={t.id}>
          {batch && (
            <input
              type="checkbox"
              checked={selected.includes(t.id)}
              onChange={(e) =>
                pick(
                  e.target.checked
                    ? [...selected, t.id]
                    : selected.filter((k) => k !== t.id),
                )
              }
            />
          )}
          <div className="badge">
            {t.favorite ? <Bookmark /> : <FileText />}
          </div>
          <button
            className="taskbody"
            disabled={!t.chat}
            onClick={() => (artifacts ? show(t.id) : open(t.chat))}
          >
            <b>{t.title}</b>
            <span>
              {(t.run && t.state !== "done" && t.notice) ||
                t.preview ||
                t.notice ||
                uiText("正在等待回复…")}
            </span>
            {t.fileNames && <small>{t.fileNames}</small>}
            <small>
              {when(t.created)} · {t.category ? t.category + " · " : ""}
              {t.run ? uiText("定时任务 · ") : ""}
              {t.tool
                ? t.tool === "snippet"
                  ? uiText("代码片段")
                  : t.tool === "analysisFile"
                    ? uiText("分析文件")
                    : toolLabels[t.tool]
                : t.workflow == null
                  ? uiText("对话")
                  : uiText(workflows[t.workflow] || "")}{" "}
              · {t.model}
              {t.elapsed != null
                ? " · " + (t.elapsed / 1000).toFixed(1) + uiText(" 秒")
                : ""}
              {t.input != null
                ? " · " + (t.input + (t.output || 0)) + " tokens"
                : ""}
            </small>
          </button>
          <span className={"status " + t.state}>
            {t.state === "running" && meta.paused.includes(t.chat)
              ? uiText("已暂停")
              : labels[t.state]}
          </span>
          {!artifacts && (
            <TaskPinButton task={t} refresh={refresh} info={info} />
          )}
          {!artifacts && !!t.chat && t.state === "running" && (
            <>
              <button
                onClick={() =>
                  api(meta.paused.includes(t.chat) ? "resume" : "pause", {
                    id: t.chat,
                    mid: t.id,
                  })
                }
              >
                {meta.paused.includes(t.chat) ? uiText("继续") : uiText("暂停")}
              </button>
              <button onClick={() => api("stop", { id: t.chat, mid: t.id })}>
                {uiText("停止")}
              </button>
            </>
          )}
          {!artifacts &&
            !!t.latest &&
            meta.jobs
              .filter((j) => j.id === t.job)
              .map((j) => (
                <button
                  key={j.id}
                  disabled={
                    !!j.locked ||
                    (!j.enabled && j.repeat === "once" && j.at <= Date.now())
                  }
                  onClick={async () => {
                    if (
                      !j.enabled &&
                      !(await confirm(
                        uiText(
                          "启用计划后仅执行未来的任务，可能产生费用。继续？",
                        ),
                      ))
                    )
                      return;
                    await api("toggleJob", {
                      id: j.id,
                      expected: j.enabled,
                      run: t.run,
                    });
                    refresh();
                  }}
                >
                  {j.enabled ? uiText("暂停计划") : uiText("启用计划")}
                </button>
              ))}
          {!artifacts &&
            t.workflow != null &&
            t.chat &&
            (t.state === "done" || t.state === "partial") && (
              <button onClick={() => show(t.id)}>{uiText("查看成果")}</button>
            )}
          {!artifacts &&
            t.tool !== "code" &&
            (!t.run || meta.jobs.some((j) => j.id === t.job && !j.locked)) &&
            (t.state === "failed" ||
              t.state === "stopped" ||
              t.state === "skipped") && (
              <button
                onClick={async () => {
                  if (t.job) {
                    if (
                      await confirm(
                        jobConfirmation(
                          meta.jobs.find((j) => j.id === t.job),
                          meta,
                        ),
                      )
                    )
                      open(
                        (await api<{ id: string }>("runJob", { id: t.job })).id,
                      );
                    return;
                  }
                  if (t.tool) {
                    open(t.chat);
                    info(uiText("请在原会话重新选择工具并核对附件"));
                    return;
                  }
                  if (
                    await confirm(
                      uiText(
                        "使用当前会话模型，按原模式重试请求（含附件）？自动模式下，AI 可在当前授权范围内使用工具。",
                      ),
                      { confirmLabel: uiText("重试") },
                    )
                  ) {
                    await api("retry", { mid: t.id });
                    open(t.chat);
                  }
                }}
              >
                {uiText("重试")}
              </button>
            )}
          <button
            disabled={!t.chat}
            title={uiText("打开会话")}
            onClick={() => open(t.chat)}
          >
            <ArrowUpRight />
          </button>
        </div>
      ))}
      <ListFooter
        label={artifacts ? uiText("成果") : uiText("任务")}
        hasRows={rows.length > 0}
        {...{ loading, error, more, load }}
      />
    </div>
  );
}
type Revision = { revision: number; body: string; created: number };
export function Result({
  mid,
  tick,
  refresh,
  info,
  close,
  open,
}: Shared & { mid: number }) {
  const [fileVersions, showFiles] = useState<Revision[]>([]);
  const [request, ask] = useState(""),
    [expanded, expand] = useState(false),
    [ai, modify] = useState(false);
  const [msg, set] = useState<Task>(),
    [versions, history] = useState<Revision[]>([]),
    [index, select] = useState(0);
  const [edit, editing] = useState(false),
    [draft, write] = useState(""),
    [ext, format] = useState("md"),
    [busy, wait] = useState(false);
  useEffect(() => {
    void Promise.all([
      api<Task[]>("result", { mid }),
      api<Revision[]>("versions", { mid }),
    ]).then(([[v], items]) => {
      set(v);
      if (v?.tool === "analysisFile")
        void api<Revision[]>("fileVersions", { mid }).then(showFiles);
      history(items);
      select(0);
      if (v)
        format(
          v.original && !items.length
            ? "original"
            : formats[v.workflow ?? 0] || "md",
        );
    });
  }, [mid, tick]);
  if (!msg) return null;
  const body = versions[index]?.body ?? msg.body;
  const title =
    msg.title ||
    body
      .split("\n")[0]
      .replace(/^#+\s*/, "")
      .slice(0, 45) ||
    uiText("工作文档");
  if (msg.tool === "analysisFile" && msg.original) {
    const name = msg.original,
      suffix = name.split(".").pop()!.toLowerCase();
    return (
      <Modal title={title} close={close} wide>
        <div className="bar wrap">
          <label>
            {uiText("导入同格式新版本")}
            <input
              type="file"
              accept={"." + suffix}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                if (
                  f.name.split(".").pop()?.toLowerCase() !== suffix ||
                  f.size > 32 * 1024 * 1024
                )
                  throw Error(uiText("请选同格式且不超过 32 MB 的文件"));
                await api("replaceFile", {
                  mid,
                  name,
                  encoded: await (
                    await import("./export")
                  ).base64(new Uint8Array(await f.arrayBuffer())),
                });
                refresh();
              }}
            />
          </label>
          <select
            value=""
            onChange={async (e) => {
              const revision = +e.target.value;
              if (
                revision &&
                (await confirm(uiText("将此版本恢复为新的当前版本？")))
              ) {
                await api("restoreFile", { mid, revision });
                refresh();
              }
            }}
          >
            <option value="">
              {uiText("版本")} {fileVersions.length} {uiText("· 恢复旧版")}
            </option>
            {fileVersions.slice(1).map((v) => (
              <option key={v.revision} value={v.revision}>
                {uiText("版本")} {v.revision} · {when(v.created)}
              </option>
            ))}
          </select>
          <button onClick={() => api("bookmark", { mid }).then(refresh)}>
            {msg.favorite ? uiText("取消收藏") : uiText("收藏")}
          </button>
          <button onClick={() => save()}>{uiText("导出原件")}</button>
        </div>
        <div className="preview">
          <ResultPreview
            key={fileVersions.length}
            msg={msg}
            body={body}
            ext="original"
          />
        </div>
      </Modal>
    );
  }
  if (msg.tool === "snippet") {
    const perform = async (fn: () => Promise<void>) => {
      wait(true);
      try {
        await fn();
      } catch (e) {
        info(feedback(String(e)));
      } finally {
        wait(false);
      }
    };
    return (
      <Modal title={title} close={close} wide>
        <div className="bar wrap">
          <small>
            {msg.filename} · {body.length.toLocaleString()} {uiText("字符")}
          </small>
          <div className="grow" />
          <button disabled={busy} onClick={() => open(msg.chat)}>
            {uiText("打开会话")}
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await api("bookmark", { mid });
                refresh();
              })
            }
          >
            {msg.favorite ? uiText("取消收藏") : uiText("收藏片段")}
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await copy(body);
                info(uiText("已复制代码"));
              })
            }
          >
            {uiText("复制代码")}
          </button>
          <button
            disabled={busy}
            className="primary"
            onClick={() =>
              void perform(async () => {
                if (await (await import("./export")).save(body, "txt", title))
                  info(uiText("已保存为纯文本"));
              })
            }
          >
            {uiText("导出 TXT")}
          </button>
        </div>
        <div className="bar">
          {!!versions.length && (
            <select
              value={index}
              disabled={edit}
              onChange={(e) => select(+e.target.value)}
            >
              {versions.map((v, i) => (
                <option key={v.revision} value={i}>
                  {uiText("版本")} {v.revision} · {when(v.created)}
                </option>
              ))}
            </select>
          )}
          {index > 0 && !edit && (
            <button
              onClick={() =>
                perform(async () => {
                  await api("revise", { mid, body });
                  refresh();
                })
              }
            >
              {uiText("恢复此版本")}
            </button>
          )}
          <button
            onClick={() => {
              write(body);
              editing(!edit);
            }}
          >
            {edit ? uiText("取消") : uiText("编辑片段")}
          </button>
          {edit && (
            <button
              disabled={busy}
              onClick={() =>
                perform(async () => {
                  await api("revise", { mid, body: draft });
                  editing(false);
                  refresh();
                })
              }
            >
              {uiText("保存新版本")}
            </button>
          )}
        </div>
        {edit ? (
          <textarea
            rows={18}
            value={draft}
            onChange={(e) => write(e.target.value)}
          />
        ) : (
          <pre className="snippetText">
            <code>{body}</code>
          </pre>
        )}
      </Modal>
    );
  }
  async function save(openFile = false) {
    wait(true);
    try {
      if (ext === "original" && msg?.original) {
        const encoded = await api<string>("original", { mid });
        if (openFile) {
          if (
            await confirm(
              uiText("使用系统默认软件打开原件副本？请确认文件来源可信。"),
            )
          )
            await api("openDocument", {
              encoded,
              ext: msg.original.split(".").pop()?.toLowerCase(),
            });
          return;
        }
        if (
          await api<boolean>("export", {
            name: msg.original.replace(/\.[^.]+$/, ""),
            ext: msg.original.split(".").pop()?.toLowerCase(),
            encoded,
          })
        )
          info(uiText("原件已导出"));
        return;
      }
      if (await (await import("./export")).save(body, ext, title, openFile))
        info(uiText("文件已导出"));
    } finally {
      wait(false);
    }
  }
  return (
    <Modal title={msg.title || uiText("查看成果")} close={close} wide>
      <div className={expanded ? "extended" : ""}>
        <div className="bar noPrint wrap">
          <button onClick={() => expand(!expanded)}>
            {expanded ? uiText("收起") : uiText("展开阅读")}
          </button>
          {!edit && (
            <button onClick={() => modify(!ai)}>{uiText("AI 修改")}</button>
          )}
          {index > 0 && (
            <button
              onClick={async () => {
                await api("revise", { mid, body });
                refresh();
                info(uiText("已恢复为新版本"));
              }}
            >
              {uiText("恢复此版本")}
            </button>
          )}
          {msg.original && (
            <button onClick={() => format("original")}>
              {uiText("查看原件")}
            </button>
          )}
          {expanded && <button onClick={close}>{uiText("关闭")}</button>}
        </div>
        {ai && (
          <div className="bar noPrint">
            <input
              value={request}
              onChange={(e) => ask(e.target.value)}
              placeholder={uiText("输入修改要求，例如精简第二段并保留数字")}
            />
            <button
              disabled={!request.trim()}
              onClick={async () => {
                const [c] = await api<Chat[]>("chat", { id: msg.chat });
                if (!c?.profile)
                  throw Error(uiText("先在原会话选择模型并完成一次对话"));
                if (
                  await confirm(
                    uiText(
                      "将当前版本正文和修改要求发送到原会话模型？完成后会自动保存为新版本。",
                    ),
                  )
                ) {
                  await api("send", {
                    id: msg.chat,
                    profile: c.profile,
                    revision: mid,
                    body: "修改要求：" + request,
                    files: [{ name: "待修改正文", text: body }],
                    workflow: msg.workflow,
                  });
                  close();
                  open(msg.chat);
                }
              }}
            >
              {uiText("发送修改")}
            </button>
          </div>
        )}
        <div className="bar noPrint">
          {versions.length > 0 && (
            <select
              value={index}
              onChange={(e) => select(+e.target.value)}
              disabled={edit}
            >
              {versions.map((v, i) => (
                <option value={i} key={v.revision}>
                  V{v.revision} · {when(v.created)}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={() => {
              close();
              open(msg.chat);
            }}
          >
            {uiText("回到会话")}
          </button>
          <div className="grow" />
          {!edit && (
            <button
              onClick={() => {
                write(body);
                editing(true);
              }}
            >
              <Pencil />
              {uiText("编辑正文")}
            </button>
          )}
        </div>
        {edit ? (
          <textarea
            className="editor"
            value={draft}
            onChange={(e) => write(e.target.value)}
            onKeyDown={async (e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                await api("revise", { mid, body: draft });
                editing(false);
                refresh();
              }
            }}
          />
        ) : (
          <div className="preview print">
            <ResultPreview msg={msg} body={body} ext={ext} />
          </div>
        )}
        {edit ? (
          <div className="bar">
            <div className="grow" />
            <button onClick={() => editing(false)}>{uiText("取消")}</button>
            <button
              className="primary"
              onClick={async () => {
                await api("revise", { mid, body: draft });
                editing(false);
                refresh();
              }}
            >
              {uiText("保存为新版本")}
            </button>
          </div>
        ) : (
          <div className="bar noPrint">
            <button
              onClick={async () => {
                await api("addDoc", { name: title + ".md", text: body });
                info(uiText("已存入资料库"));
                refresh();
              }}
            >
              {uiText("存入资料库")}
            </button>
            <div className="grow" />
            <select value={ext} onChange={(e) => format(e.target.value)}>
              {msg.original && (
                <option value="original">{uiText("原件")}</option>
              )}
              {["md", "txt", "docx", "xlsx", "pptx", "csv", "pdf"].map((e) => (
                <option key={e} value={e}>
                  {e.toUpperCase()}
                </option>
              ))}
            </select>
            {ext === "pdf" && (
              <button disabled={busy} onClick={() => window.print()}>
                {uiText("系统打印")}
              </button>
            )}
            <>
              <button
                disabled={busy}
                onClick={() =>
                  void track(uiText("打开文档 · ") + title, () => save(true))
                }
              >
                {uiText("打开副本")}
              </button>
            </>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void track(uiText("导出 · ") + title, () => save())
              }
            >
              <Download />
              {uiText("导出")}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
function localDate(at: number) {
  if (!Number.isSafeInteger(at) || at <= 0) return "";
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join("-");
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function jobConfirmation(job: Job | undefined, meta: Meta) {
  if (job?.quoteJob === 1) return uiText("确认本次访问行情服务？");
  if (job?.tool !== "search") return uiText("使用当前计划重新执行一次？");
  const service = meta.profiles.find((p) => p.id === job.service);
  if (service && usesRetrieval(service)) {
    return (
      uiText("仅将以下检索词发给 ") +
      service.url +
      uiText(
        "。主模型将收到完整任务要求、引用资料和检索结果，可能分别计费。\n\n",
      ) +
      (job.searchQuery || job.prompt)
    );
  }
  return (
    uiText("确认本次按计划将任务要求和引用资料发送给搜索服务") +
    (service ? " " + service.url : "") +
    "？"
  );
}
export function Jobs({
  meta,
  refresh,
  open,
  info,
  tick,
  initial,
  consumed,
  saved,
}: Shared & { initial: Job | null; consumed: () => void; saved: () => void }) {
  const [fromChat, from] = useState(!!initial);
  useEffect(() => {
    consumed();
  }, []);
  const [history, runs] = useState(false),
    [batch, manage] = useState(false),
    [checkedIds, pick] = useState<string[]>([]);
  const [editing, edit] = useState<Job | null>(initial);
  const add = () => {
    const eligible = meta.profiles.find((p) => p.protocol !== "acp");
    if (!eligible) {
      info(uiText("请先添加支持定时任务的 API 或 ChatGPT 会员连接"));
      return;
    }
    edit({
      id: "",
      name: "",
      at: Date.now() + 3600000,
      prompt: "",
      repeat: "daily",
      profile: eligible.id,
      workflow: null,
      last_chat: "",
      enabled: 1,
    });
  };
  const [query, search] = useState(""),
    [status, filter] = useState("");
  const [timing, clarify] = useState("");
  const stateLabels: Record<string, string> = {
    enabled: uiText("已启用"),
    ended: uiText("已结束"),
    paused: uiText("已暂停"),
  };
  const state = (t: Job) =>
    t.enabled
      ? "enabled"
      : !t.at || (t.repeat === "once" && t.at <= Date.now())
        ? "ended"
        : "paused";
  const keyword = query.trim().toLowerCase();
  const shown = meta.jobs.filter(
    (t) =>
      (!status || state(t) === status) &&
      t.name.toLowerCase().includes(keyword),
  );
  const visibleIds = new Set(shown.map((job) => job.id));
  const selected = checkedIds.filter((id) => visibleIds.has(id));
  useEffect(() => {
    if (selected.length !== checkedIds.length) pick(selected);
  }, [checkedIds, selected]);
  const j = editing;
  const searchService =
    j?.tool === "search"
      ? j.service || meta.searchService || j.profile
      : undefined;
  const searchProfile = meta.profiles.find((p) => p.id === searchService);
  const searchError =
    j?.tool === "search"
      ? plannedSearchRestriction(
          meta.profiles.find((p) => p.id === j.profile),
          searchProfile,
          j,
          meta,
        )
      : "";
  const retrieval = searchProfile && usesRetrieval(searchProfile);
  const queryLength =
    retrieval && j
      ? Array.from(j.searchQuery?.trim() || j.prompt.trim()).length
      : 0;
  const invalidQuery = !!retrieval && (queryLength < 1 || queryLength > 240);
  return (
    <div className="page">
      <div className="toolbar">
        <small>
          {uiText("应用运行时按本机时间执行，错过的计划仅补跑一次。")}
        </small>
        <div className="grow" />
        <button className="primary" onClick={add}>
          <Plus />
          {uiText("新建计划")}
        </button>
        <button onClick={() => runs(true)}>{uiText("运行记录")}</button>
        <button
          onClick={() => {
            manage(!batch);
            pick([]);
          }}
        >
          {batch ? uiText("完成") : uiText("批量管理")}
        </button>
      </div>
      <div className="toolbar">
        <input
          placeholder={uiText("搜索计划名称")}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {["", "enabled", "paused", "ended"].map((s) => (
          <button
            key={s}
            aria-pressed={status === s}
            className={status === s ? "primary" : ""}
            onClick={() => {
              filter(s);
              pick([]);
            }}
          >
            {stateLabels[s] || uiText("全部")} (
            {meta.jobs.filter((t) => !s || state(t) === s).length})
          </button>
        ))}
      </div>
      {history && (
        <Runs
          refresh={refresh}
          meta={meta}
          tick={tick}
          close={() => runs(false)}
          open={open}
        />
      )}
      {batch && (
        <PlanBatch
          info={info}
          selected={selected}
          set={pick}
          refresh={refresh}
        />
      )}
      {!meta.jobs.length && (
        <Empty
          title={uiText("安排一项定时任务")}
          body={uiText("指定模型和任务要求，运行结果会保存到新的会话。")}
          icon={<Play />}
        />
      )}
      {shown.map((t) => (
        <div className="task" key={t.id}>
          {batch && (
            <input
              type="checkbox"
              checked={selected.includes(t.id)}
              onChange={(e) =>
                pick(
                  e.target.checked
                    ? [...selected, t.id]
                    : selected.filter((x) => x !== t.id),
                )
              }
            />
          )}
          <button className="taskbody" onClick={() => edit(t)}>
            <b>{t.name}</b>
            <span>{t.prompt}</span>
            <small>
              {t.repeat === "interval"
                ? uiText("每 ") + t.minutes + uiText(" 分钟")
                : repeats[t.repeat]}{" "}
              · {t.at ? when(t.at) : uiText("无下次执行时间")} ·{" "}
              {stateLabels[state(t)]} {t.locked ? uiText(" · 需确认模型") : ""}
            </small>
          </button>
          {t.last_chat && (
            <button onClick={() => open(t.last_chat)}>
              {uiText("上次结果")}
            </button>
          )}
          <button
            disabled={!!t.locked}
            title={uiText("立即运行")}
            onClick={async () => {
              if (
                (t.tool === "search" || t.quoteJob === 1) &&
                !(await confirm(jobConfirmation(t, meta)))
              )
                return;
              const r = await api<{ id: string }>("runJob", { id: t.id });
              open(r.id);
            }}
          >
            <Play />
          </button>
          {state(t) !== "ended" && !t.locked && (
            <button
              title={t.enabled ? uiText("暂停") : uiText("恢复")}
              onClick={async (event) => {
                const button = event.currentTarget;
                if (button.disabled) return;
                button.disabled = true;
                try {
                  await api("toggleJob", {
                    id: t.id,
                    expected: t.enabled,
                    expectedAt: t.at,
                  });
                } catch (error) {
                  info(feedback(String(error)));
                } finally {
                  button.disabled = false;
                  refresh();
                }
              }}
            >
              {t.enabled ? <Pause /> : <Check />}
            </button>
          )}
          <button title={uiText("编辑计划")} onClick={() => edit(t)}>
            <Pencil />
          </button>
          <button
            title={uiText("删除计划")}
            onClick={async () => {
              if (
                await confirm(uiText("删除计划并保留历史会话？"), {
                  title: uiText("删除计划"),
                  confirmLabel: uiText("删除计划"),
                  tone: "danger",
                })
              ) {
                try {
                  await api("deleteJob", { id: t.id });
                } catch (e) {
                  info(feedback(String(e)));
                  return;
                }
                refresh();
              }
            }}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      {j && (
        <Modal
          title={j.id ? uiText("编辑计划") : uiText("新建计划")}
          close={() => {
            edit(null);
            from(false);
          }}
        >
          <form
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                e.currentTarget.requestSubmit();
              }
            }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (invalidQuery || searchError) return;
              await api("job", {
                ...j,
                editing: !!j.id,
                expectedSearchService: searchService,
                searchQuery: retrieval ? j.searchQuery : undefined,
              });
              if (fromChat) {
                saved();
                from(false);
              }
              edit(null);
              refresh();
            }}
          >
            <label>
              {uiText("任务名称")}
              <input
                required
                value={j.name}
                onChange={(e) => edit({ ...j, name: e.target.value })}
              />
            </label>
            <label>
              {uiText("任务要求")}
              <textarea
                required
                rows={4}
                value={j.prompt}
                onChange={(e) => edit({ ...j, prompt: e.target.value })}
              />
            </label>
            <div className="two">
              <label>
                {uiText("模型连接")}
                <select
                  value={j.profile}
                  onChange={(e) =>
                    edit({
                      ...j,
                      profile: e.target.value,
                      fixedModel: "",
                      searchQuery:
                        j.service || meta.searchService
                          ? j.searchQuery
                          : undefined,
                    })
                  }
                >
                  {!meta.profiles.some((p) => p.id === j.profile) && (
                    <option value="">{uiText("请选择有效连接")}</option>
                  )}
                  {meta.profiles.map((p) => (
                    <option
                      value={p.id}
                      key={p.id}
                      disabled={p.protocol === "acp"}
                    >
                      {p.name} · {p.model}
                      {p.protocol === "acp" ? uiText("（不支持定时任务）") : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {uiText("生成类型")}
                <select
                  value={j.workflow ?? ""}
                  onChange={(e) =>
                    edit({
                      ...j,
                      workflow: e.target.value === "" ? null : +e.target.value,
                    })
                  }
                >
                  <option value="">{uiText("对话")}</option>
                  {workflows.map((w, i) => (
                    <option key={i} value={i}>
                      {uiText(w)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="two">
              <label>
                {uiText("首次执行")}
                <input
                  required
                  type="datetime-local"
                  value={j.at ? localDate(j.at) : ""}
                  onChange={(e) =>
                    edit({ ...j, at: new Date(e.target.value).getTime() })
                  }
                />
              </label>
              <label>
                {uiText("重复周期")}
                <select
                  value={j.repeat}
                  onChange={(e) => edit({ ...j, repeat: e.target.value })}
                >
                  {Object.entries(repeats).map(([v, n]) => (
                    <option value={v} key={v}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!j.at && (
              <label>
                {uiText("希望什么时候执行？")}
                <div className="bar">
                  <input
                    placeholder={uiText("明晚八点、每周一上午九点或每隔五分钟")}
                    value={timing}
                    onChange={(e) => clarify(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const { at, repeat, minutes } = scheduleDraft(
                        { body: timing, files: [], images: [], workflow: null },
                        j.profile,
                        j.delivery || "",
                      );
                      if (!at)
                        return info(
                          uiText(
                            "请补充有效的未来时间，或直接选择首次执行日期",
                          ),
                        );
                      edit({ ...j, at, repeat, minutes });
                      clarify("");
                    }}
                  >
                    {uiText("填入时间")}
                  </button>
                </div>
              </label>
            )}
            {!!j.locked && (
              <small role="alert">
                {uiText(
                  "旧计划未能核实执行地址，请核对模型和搜索服务后再启用。",
                )}
              </small>
            )}
            <div className="two">
              <label>
                {uiText("关联项目")}
                <select
                  value={j.project || ""}
                  onChange={(e) => edit({ ...j, project: e.target.value })}
                >
                  <option value="">{uiText("无")}</option>
                  {meta.folders
                    .filter((f) => f.kind === "project")
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                {uiText("固定模型 ID")}
                <input
                  value={j.fixedModel || ""}
                  placeholder={
                    meta.profiles.find((p) => p.id === j.profile)?.model
                  }
                  onChange={(e) => edit({ ...j, fixedModel: e.target.value })}
                />
              </label>
            </div>
            <Dest j={j} edit={edit} />
            {j.tool === "search" && (
              <div className="two">
                <label>
                  {uiText("搜索连接")}
                  <select
                    value={j.service || ""}
                    onChange={(e) =>
                      edit({
                        ...j,
                        service: e.target.value,
                        service_model: "",
                        searchQuery: undefined,
                      })
                    }
                  >
                    <option value="">
                      {uiText("保存时采用工具设置")}
                      {!j.service && searchProfile
                        ? " · " + searchProfile.name
                        : ""}
                    </option>
                    {j.service && !searchProfile && (
                      <option value={j.service} disabled>
                        {uiText("连接已移除，请重新选择")}
                      </option>
                    )}
                    {meta.profiles.map((p) => {
                      const reason = toolRestriction(
                        p,
                        "search",
                        meta.profiles.find((item) => item.id === j.profile),
                      );
                      return (
                        <option key={p.id} value={p.id} disabled={!!reason}>
                          {p.name}
                          {reason ? "（" + reason + "）" : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
                <label>
                  {uiText("搜索模型 ID")}
                  <input
                    value={j.service_model || ""}
                    placeholder={
                      retrieval
                        ? uiText("使用检索接口")
                        : uiText("使用连接默认值")
                    }
                    disabled={!!retrieval}
                    onChange={(e) =>
                      edit({ ...j, service_model: e.target.value })
                    }
                  />
                </label>
              </div>
            )}
            {searchError && <small role="alert">{searchError}</small>}
            {retrieval && (
              <label>
                {uiText("Kimi 检索词（")}
                {queryLength} {uiText("/ 240 字）")}
                <input
                  value={j.searchQuery || ""}
                  placeholder={uiText("留空使用任务要求")}
                  aria-invalid={invalidQuery}
                  onChange={(e) => edit({ ...j, searchQuery: e.target.value })}
                />
                <small role={invalidQuery ? "alert" : undefined}>
                  {invalidQuery ? uiText("请填写 1 至 240 字的检索词。") : ""}
                  {uiText("仅将检索词发给")} {searchProfile?.url}
                  {uiText(
                    "，主模型结合完整任务、引用资料和检索结果回答。两次调用可能分别计费。",
                  )}
                </small>
              </label>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={!!j.enabled}
                onChange={(e) =>
                  edit({ ...j, enabled: e.target.checked ? 1 : 0 })
                }
              />
              {uiText("启用定时运行")}
            </label>
            <small>
              {j.enabled
                ? uiText(
                    "启用后将按计划向绑定模型发送任务，可能产生 API 费用。起始时间已过去的周期计划从下一次开始执行。",
                  )
                : uiText(
                    "保存后保持暂停，不会自动执行。已过去的时间可以保留，启用时会重新核对。",
                  )}
            </small>
            <button
              className="primary"
              disabled={invalidQuery || !!searchError}
            >
              {j.enabled ? uiText("保存并启用") : uiText("保存为暂停")}
            </button>
          </form>
        </Modal>
      )}
    </div>
  );
}
