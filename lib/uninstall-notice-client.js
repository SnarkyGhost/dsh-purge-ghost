// 页面侧卸载提示窗：EventSource 收到宿主信号后弹一次，样式复用 RestartAsk 类。
// 由 scripts/build-client.mjs 内嵌进 client.js；测试直接 import 用 stub 驱动。
export const UNINSTALL_SIGNAL_PATH = "/dsh-purge-ghost/uninstall-signal";
export const UNINSTALL_SIGNAL_EVENT = "dsh-purge-uninstall";
export const UNINSTALL_NOTICE_TITLE = "插件已卸载";
export const UNINSTALL_NOTICE_BODY = "用「红队模式（redteam）」或「GHOST 模式（ghost）」创建的对话没有被删除。重启 DSH 后，它们会以标准模式（standard）恢复显示，内容完整保留。";
export const UNINSTALL_NOTICE_BUTTON = "知道了";

export function installUninstallNotice({ document, EventSource: EventSourceCtor, url, css, theme }) {
  if (!document || !document.body || typeof EventSourceCtor !== "function") return null;
  let shown = false;
  let stream = null;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const show = () => {
    if (shown) return;
    shown = true;
    try { stream?.close(); } catch { /* 已关闭 */ }

    const style = el("style", "", css || "");
    style.setAttribute("data-dshp-uninstall-notice", "1");
    const mask = el("div", "dshp-restart-mask");
    mask.setAttribute("data-theme", theme === "dusk" ? "dusk" : "white");
    mask.setAttribute("role", "dialog");
    mask.setAttribute("aria-modal", "true");
    mask.setAttribute("aria-labelledby", "dshp-uninstall-title");

    const card = el("div", "dshp-restart-card");
    const title = el("h4", "", UNINSTALL_NOTICE_TITLE);
    title.setAttribute("id", "dshp-uninstall-title");
    const body = el("p", "", UNINSTALL_NOTICE_BODY);
    const ops = el("div", "dshp-modal-ops");
    const btn = el("button", "dshp-btn dshp-btn-primary", UNINSTALL_NOTICE_BUTTON);
    btn.setAttribute("type", "button");
    btn.addEventListener("click", () => {
      try { mask.remove(); } catch { /* 已移除 */ }
      try { style.remove(); } catch { /* 已移除 */ }
    });
    ops.appendChild(btn);
    card.appendChild(title);
    card.appendChild(body);
    card.appendChild(ops);
    mask.appendChild(card);
    document.body.appendChild(style);
    document.body.appendChild(mask);
    try { btn.focus?.(); } catch { /* stub 无 focus */ }
  };

  try {
    stream = new EventSourceCtor(url);
    stream.addEventListener(UNINSTALL_SIGNAL_EVENT, show);
  } catch {
    return null;
  }
  return { show, close() { try { stream?.close(); } catch { /* ignore */ } } };
}
