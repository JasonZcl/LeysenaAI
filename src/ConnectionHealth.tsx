import { useRef, useState } from "react";
import { Activity, ChevronDown } from "lucide-react";
import { api, type Profile } from "./core";
import { language, tr } from "./language";
import {
  compatibility,
  endpointIssue,
  featureLabels,
  forLogin,
  httpMeaning,
  supportLabels,
  type Feature,
} from "./compatibility";
import type { Login } from "./providers";
import { toolVendor } from "./tool-services";

function describe(status: number) {
  const messages = {
    reachable: tr("地址可达", "Endpoint reachable"),
    auth: tr(
      "服务要求授权或拒绝了匿名请求",
      "Authorization required or anonymous request refused",
    ),
    head: tr(
      "地址未找到或不接受 HEAD，请核对基础地址",
      "Check the base URL. The resource may not support HEAD",
    ),
    redirect: tr("服务要求跳转，未跟随", "Redirect not followed"),
    proxy: tr("请核对代理认证", "Check proxy credentials"),
    limit: tr("已触发频率或额度限制", "Rate or quota limit"),
    other: tr("服务或网关返回异常状态", "Unexpected service or gateway status"),
  };
  return (
    "HTTP " +
    status +
    " · " +
    messages[httpMeaning(status)] +
    " · " +
    tr("未验证授权或生成", "Login and generation not tested")
  );
}

export function ConnectionHealth({
  profile,
  login,
  hasKey,
}: {
  profile: Profile;
  login?: Login;
  hasKey: boolean;
}) {
  const p = forLogin(profile, login);
  const client = !!login && login !== "openrouter";
  const issue = client ? "" : endpointIssue(p.url);
  const matrix = compatibility(p);
  const [open, expand] = useState(false);
  const [busy, setBusy] = useState(false);
  // HEAD checks only the endpoint. Neither the key nor model ID is part of
  // the request. Hide a previous reply if the endpoint or protocol changes.
  const scope = JSON.stringify([p.protocol, p.url]);
  const [result, setResult] = useState<{ scope: string; note: string }>();
  const show = (note: string) => setResult({ scope, note });
  const note = result?.scope === scope ? result.note : "";
  const pending = useRef(false);
  async function probe() {
    if (pending.current || issue) return;
    pending.current = true;
    setBusy(true);
    show("");
    try {
      if (client) {
        const resp = await api<{ installed: boolean; client: string }>(
          "clientStatus",
          { login },
        );
        show(
          resp.client +
            " · " +
            (resp.installed
              ? tr(
                  "已找到客户端，未读取账号或启动登录",
                  "Client found. No account was read or opened.",
                )
              : tr(
                  "未找到客户端，请安装后重启应用",
                  "Client not found. Install it and restart the app.",
                )),
        );
      } else {
        const { status } = await api<{ status: number }>("probeEndpoint", {
          url: p.url,
        });
        show(describe(status));
      }
    } catch {
      show(
        tr(
          "无法完成检查，请核对地址、本机服务与代理。",
          "Check the endpoint, local service and proxy settings.",
        ),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const index = language() === "en" ? 1 : 0;
  return (
    <div className="connectionHealth">
      <button
        type="button"
        className="healthDisclosure"
        aria-expanded={open}
        onClick={() => expand(!open)}
      >
        <Activity />
        {tr("连接自检与功能支持", "Connection check & features")}
        <span className="grow" />
        <ChevronDown />
      </button>
      {open && (
        <section>
          <p>
            {client
              ? tr(
                  "只查找已安装的官方客户端，不启动登录。",
                  "Only checks for the official client. No sign-in.",
                )
              : tr(
                  "向下方地址发送 HEAD 请求，不带模型密钥、消息或附件，不调用生成接口。",
                  "Sends an unauthenticated HEAD request with no model key, messages, attachments or generation.",
                )}
          </p>
          {!client && !issue && <code>{p.url}</code>}
          {issue && (
            <p role="alert">
              {issue === "operation"
                ? tr(
                    "请填写基础地址，去掉具体接口的路径。",
                    "Enter the base URL without a specific operation.",
                  )
                : tr(
                    "远程地址须使用 HTTPS，本机可用 HTTP。请移除账号、参数与片段。",
                    "Use HTTPS remotely or HTTP on localhost. Remove credentials, query and fragment.",
                  )}
            </p>
          )}
          {!login && !p.model.trim() && (
            <p>
              {tr("还需要选择或填写模型 ID。", "Select or enter a model ID.")}
            </p>
          )}
          {!login && toolVendor(p.url) && !hasKey && !p.envKey && !p.id && (
            <p>
              {tr(
                "使用官方 API 时，请先在本机填写密钥。",
                "Enter the provider key locally before using its API.",
              )}
            </p>
          )}
          <button
            type="button"
            className="outline"
            data-probe
            onClick={() => void probe()}
            disabled={busy || !!issue}
          >
            {busy
              ? tr("检查中…", "Checking…")
              : client
                ? tr("检查客户端", "Find client")
                : tr("检查网络", "Check network")}
          </button>
          {note && <p role="status">{note}</p>}
          <p>
            {tr(
              "以下是当前应用的适配情况。实际能力仍取决于模型和授权。可在「工具与权限」为缺少的工具单独绑定 API。",
              "These are app capabilities, not verified entitlements. Assign another API in Tools & permissions to supply missing tools.",
            )}
          </p>
          <dl>
            {(Object.keys(matrix) as Feature[]).map((key) => (
              <div key={key} data-feature={key} data-support={matrix[key]}>
                <dt>{featureLabels[key][index]}</dt>
                <dd>{supportLabels[matrix[key]][index]}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
