import { feedback } from "./native-feedback";
import { uiText } from "./language";
import { useEffect, useRef, useState } from "react";
import { Check, LogIn, Trash2, BookOpen, UserRound } from "lucide-react";
import { api, type Profile } from "./core";
import { agentInfo, loginNames, type Access, type Provider } from "./providers";
import { WebLink } from "./web-links";

type Props = {
  provider: Provider;
  source: Access;
  profile?: Profile;
  onSaved: (id: string) => void;
  remove: (p: Profile) => void;
};
export function AccountLogin({
  provider,
  source,
  profile,
  onSaved,
  remove,
}: Props) {
  const gateway = source === "openrouter";
  const agent = source === "openrouter" ? null : agentInfo[source];
  const title = loginNames[source];
  const [pending, wait] = useState(false),
    [saving, save] = useState(false),
    [error, fail] = useState("");
  const [models, list] = useState<string[]>([]),
    [model, select] = useState(profile?.model || "");
  const [name, rename] = useState(
    profile?.name ||
      (source === provider.id ? title : provider.name + " · " + title),
  );
  const [remember, keep] = useState(true);
  const ticket = useRef("");
  function discard() {
    const current = ticket.current;
    ticket.current = "";
    if (current)
      void api("discardAccount", { ticket: current }).catch(() => {});
  }
  useEffect(() => discard, []);
  async function connect() {
    discard();
    const current = crypto.randomUUID();
    ticket.current = current;
    fail("");
    wait(true);
    try {
      const result = await api<{ models: string[] }>(
        profile ? "checkAccount" : "connectAccount",
        profile
          ? { id: profile.id }
          : { ticket: current, source, family: provider.id },
      );
      if (ticket.current !== current) return;
      list(result.models);
      if (!profile) select(gateway ? "" : result.models[0]);
    } catch (e) {
      if (ticket.current === current) fail(feedback(String(e)));
    } finally {
      if (ticket.current === current) wait(false);
    }
  }
  async function commit() {
    save(true);
    fail("");
    try {
      const id = profile
        ? await api<string>("saveProfile", { ...profile, name, model })
        : await api<string>("saveAccount", {
            ticket: ticket.current,
            model,
            name,
            remember: gateway && remember,
          });
      ticket.current = "";
      onSaved(id);
    } catch (e) {
      fail(feedback(String(e)));
    } finally {
      save(false);
    }
  }
  const unavailable = models.length > 0 && !models.includes(model);
  return (
    <section className="memberConnection" aria-label={title + uiText(" 账号")}>
      <div className="memberIntro">
        <div className="memberIcon">
          <UserRound />
        </div>
        <h3>
          {profile?.name ||
            (gateway
              ? uiText("使用 OpenRouter 账号")
              : uiText("连接 ") + title)}
        </h3>
        {gateway ? (
          <p>
            {provider.id === "openrouter"
              ? uiText("授权后选择可用的文字模型。")
              : uiText("只列出 OpenRouter 提供的 ") +
                provider.name +
                uiText(" 系列文字模型。")}
            {uiText(
              "请求发给 OpenRouter，使用其账户余额，原厂会员额度不适用。",
            )}
          </p>
        ) : (
          <p>
            {agent?.help}{" "}
            {uiText("使用客户端当前账号和配置，实际扣费以客户端为准。")}
          </p>
        )}
        {!profile && !pending && !models.length && (
          <button className="primary" onClick={connect}>
            <LogIn />
            {gateway ? uiText("使用 OpenRouter 登录") : uiText("连接 ") + title}
          </button>
        )}
        {pending && (
          <div className="bar">
            <small role="status">
              {profile
                ? uiText("正在检查所选连接…")
                : gateway
                  ? uiText("请在浏览器中完成授权…")
                  : uiText("正在连接客户端，请按授权提示操作…")}
            </small>
            {!profile && (
              <button
                onClick={() => {
                  discard();
                  wait(false);
                }}
              >
                {uiText("取消登录")}
              </button>
            )}
          </div>
        )}
      </div>
      {error && (
        <small className="danger" role="alert">
          {error}
        </small>
      )}
      {agent && (
        <div className="memberDetails">
          <b>
            {uiText("通过")} {agent.command} {uiText("连接")}
          </b>
          <small>
            {uiText(
              "仅支持文字和文字资料。当前账号、历史记录和工具权限由本机客户端管理，请先检查客户端的自动授权设置。切换账号后请重新核对。",
            )}
          </small>
          <WebLink href={agent.docs}>
            <BookOpen aria-hidden="true" />
            {uiText("安装与登录说明")}
          </WebLink>
        </div>
      )}
      {gateway && !profile && (
        <small>
          {uiText(
            "浏览器授权会生成专用密钥，请在授权页核对额度和有效期。放弃保存或移除连接后，可在 OpenRouter 的 Keys 页面撤销授权。",
          )}
        </small>
      )}
      {(profile || models.length > 0) && (
        <>
          <label>
            {uiText("连接名称")}
            <input
              maxLength={120}
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          <label>
            {uiText("账号模型")}
            {models.length > 0 ? (
              <select
                aria-label={uiText("账号模型")}
                value={model}
                onChange={(e) => select(e.target.value)}
              >
                <option value="" disabled>
                  {uiText("请选择模型 ·")} {models.length} {uiText("个可选")}
                </option>
                {unavailable && model && (
                  <option value={model} disabled>
                    {model}
                    {uiText("（不可用）")}
                  </option>
                )}
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m === "default" ? uiText("客户端默认模型") : m}
                  </option>
                ))}
              </select>
            ) : (
              <b>{model}</b>
            )}
          </label>
          {models.length > 0 && (
            <small className="feedback" role="status">
              {uiText("已读取")} {models.length}{" "}
              {uiText("个可选模型，未发送对话消息。")}
            </small>
          )}
          {gateway && !profile && (
            <label className="check">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => keep(e.target.checked)}
              />
              {uiText("在系统凭据库保存授权，取消勾选则仅本次运行有效")}
            </label>
          )}
          <div className="bar">
            {profile && (
              <>
                <button
                  disabled={saving || pending}
                  className="outline"
                  onClick={connect}
                >
                  {uiText("测试连接")}
                </button>
                <button
                  disabled={saving || pending}
                  className="danger"
                  onClick={() => remove(profile)}
                >
                  <Trash2 />
                  {uiText("移除连接")}
                </button>
              </>
            )}
            <div className="grow" />
            <button
              className="primary"
              onClick={commit}
              disabled={
                pending || saving || !name.trim() || !model || unavailable
              }
            >
              <Check />
              {uiText("保存并使用")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
