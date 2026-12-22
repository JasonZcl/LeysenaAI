import { useEffect, useRef, useState } from "react";
import { Check, LogIn, Trash2, ExternalLink, UserRound } from "lucide-react";
import { api, type Profile } from "./core";
import { agentInfo, loginNames, type Access, type Provider } from "./providers";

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
      if (ticket.current === current) fail(String(e));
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
      fail(String(e));
    } finally {
      save(false);
    }
  }
  const unavailable = models.length > 0 && !models.includes(model);
  return (
    <section className="memberConnection" aria-label={title + " 账号"}>
      <div className="memberIntro">
        <div className="memberIcon">
          <UserRound />
        </div>
        <h3>
          {profile?.name ||
            (gateway ? "使用 OpenRouter 账号" : "连接 " + title)}
        </h3>
        {gateway ? (
          <p>
            {provider.id === "openrouter"
              ? "授权后选择可用的文字模型。"
              : "只列出 OpenRouter 提供的 " + provider.name + " 系列文字模型。"}
            请求发给 OpenRouter，使用其账户余额，原厂会员额度不适用。
          </p>
        ) : (
          <p>{agent?.help} 使用客户端当前账号和配置，实际扣费以客户端为准。</p>
        )}
        {!profile && !pending && !models.length && (
          <button className="primary" onClick={connect}>
            <LogIn />
            {gateway ? "使用 OpenRouter 登录" : "连接 " + title}
          </button>
        )}
        {pending && (
          <div className="bar">
            <small role="status">
              {profile
                ? "正在检查所选连接…"
                : gateway
                  ? "请在浏览器中完成授权…"
                  : "正在连接客户端，请按授权提示操作…"}
            </small>
            {!profile && (
              <button
                onClick={() => {
                  discard();
                  wait(false);
                }}
              >
                取消登录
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
          <b>通过 {agent.command} 连接</b>
          <small>
            仅支持文字和文字资料。当前账号、历史记录和工具权限由本机客户端管理，请先检查客户端的自动授权设置。切换账号后请重新核对。
          </small>
          <button
            className="textlink"
            onClick={() => api("openLink", { url: agent.docs })}
          >
            <ExternalLink />
            安装与登录说明
          </button>
        </div>
      )}
      {gateway && !profile && (
        <small>
          浏览器授权会生成专用密钥，请在授权页核对额度和有效期。放弃保存或移除连接后，可在
          OpenRouter 的 Keys 页面撤销授权。
        </small>
      )}
      {(profile || models.length > 0) && (
        <>
          <label>
            连接名称
            <input
              maxLength={120}
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          <label>
            账号模型
            {models.length > 0 ? (
              <select
                aria-label="账号模型"
                value={model}
                onChange={(e) => select(e.target.value)}
              >
                <option value="" disabled>
                  请选择模型 · {models.length} 个可选
                </option>
                {unavailable && model && (
                  <option value={model} disabled>
                    {model}（不可用）
                  </option>
                )}
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m === "default" ? "客户端默认模型" : m}
                  </option>
                ))}
              </select>
            ) : (
              <b>{model}</b>
            )}
          </label>
          {models.length > 0 && (
            <small className="feedback" role="status">
              已读取 {models.length} 个可选模型，未发送对话消息。
            </small>
          )}
          {gateway && !profile && (
            <label className="check">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => keep(e.target.checked)}
              />
              在系统凭据库保存授权，取消勾选则仅本次运行有效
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
                  测试连接
                </button>
                <button
                  disabled={saving || pending}
                  className="danger"
                  onClick={() => remove(profile)}
                >
                  <Trash2 />
                  移除连接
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
              保存并使用
            </button>
          </div>
        </>
      )}
    </section>
  );
}
