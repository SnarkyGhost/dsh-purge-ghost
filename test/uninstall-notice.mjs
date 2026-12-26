// 卸载提示窗：宿主 dispose 时经 SSE 主动推送，页面 EventSource 收到后弹一次。
// 用 stub 验证信号到达、去重、唯一按钮、点击移除与无信号静默。
import assert from "node:assert/strict";
import {
  createUninstallSignalHub,
  installUninstallSignalRoute,
  UNINSTALL_SIGNAL_EVENT,
  UNINSTALL_SIGNAL_PATH,
} from "../lib/uninstall-notice.js";
import { installUninstallNotice } from "../lib/uninstall-notice-client.js";

const TITLE = "插件已卸载";
const BODY = "用「红队模式（redteam）」或「GHOST 模式（ghost）」创建的对话没有被删除。重启 DSH 后，它们会以标准模式（standard）恢复显示，内容完整保留。";
const BUTTON = "知道了";
const CSS = ".dshp-restart-mask{position:fixed}\n.dshp-restart-card{width:420px}";

function createStubEnv() {
  const body = {
    children: [],
    appendChild(node) { node.parentNode = body; body.children.push(node); return node; },
    removeChild(node) {
      const i = body.children.indexOf(node);
      if (i >= 0) body.children.splice(i, 1);
      node.parentNode = null;
    },
  };
  const document = {
    body,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        className: "",
        textContent: "",
        children: [],
        attrs: {},
        listeners: {},
        parentNode: null,
        setAttribute(key, value) { this.attrs[key] = String(value); },
        getAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null; },
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        removeChild(child) {
          const i = this.children.indexOf(child);
          if (i >= 0) this.children.splice(i, 1);
          child.parentNode = null;
        },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        remove() { if (this.parentNode) this.parentNode.removeChild(this); },
        click() { for (const fn of this.listeners.click || []) fn({ target: this }); },
      };
    },
  };
  class StubEventSource {
    static instances = [];
    constructor(url) {
      this.url = url;
      this.listeners = {};
      this.closed = false;
      StubEventSource.instances.push(this);
    }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatch(type, event = {}) { for (const fn of this.listeners[type] || []) fn(event); }
    close() { this.closed = true; }
  }
  return { document, EventSource: StubEventSource, body };
}

function findAll(root, predicate) {
  const out = [];
  const walk = (node) => {
    if (predicate(node)) out.push(node);
    for (const child of node.children || []) walk(child);
  };
  for (const child of root.children || []) walk(child);
  return out;
}
const byClass = (root, cls) => findAll(root, (n) => String(n.className || "").split(/\s+/).includes(cls));
const byTag = (root, tag) => findAll(root, (n) => n.tagName === tag);

function createStubResponse() {
  return {
    status: 0,
    headers: null,
    chunks: [],
    ended: false,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    flushHeaders() {},
    write(chunk) { this.chunks.push(String(chunk)); },
    end(chunk) {
      if (chunk) this.chunks.push(String(chunk));
      this.ended = true;
    },
    on() {},
  };
}

// 1) 没有卸载信号时绝不弹窗
{
  const env = createStubEnv();
  installUninstallNotice({ document: env.document, EventSource: env.EventSource, url: "http://127.0.0.1:43120/dsh-purge-ghost/uninstall-signal", css: CSS });
  assert.equal(env.EventSource.instances.length, 1, "one signal subscription is opened");
  assert.equal(env.EventSource.instances[0].closed, false, "subscription stays open");
  assert.equal(env.body.children.length, 0, "no notice without a signal");
}

// 2) 信号到达时弹且只弹一次，样式类与文案精确，只有一个「知道了」按钮
{
  const env = createStubEnv();
  installUninstallNotice({ document: env.document, EventSource: env.EventSource, url: "/dsh-purge-ghost/uninstall-signal", css: CSS });
  const es = env.EventSource.instances[0];
  assert.equal(es.url, "/dsh-purge-ghost/uninstall-signal");
  es.dispatch(UNINSTALL_SIGNAL_EVENT);
  es.dispatch(UNINSTALL_SIGNAL_EVENT);
  es.dispatch(UNINSTALL_SIGNAL_EVENT);
  assert.equal(es.closed, true, "signal stream closes after delivery");

  const masks = byClass(env.body, "dshp-restart-mask");
  assert.equal(masks.length, 1, "exactly one dialog");
  const mask = masks[0];
  assert.equal(mask.getAttribute("role"), "dialog");
  assert.equal(mask.getAttribute("aria-modal"), "true");
  assert.equal(byClass(env.body, "dshp-restart-card").length, 1, "same card class as RestartAsk");
  assert.equal(byClass(env.body, "dshp-modal-ops").length, 1, "same ops class as RestartAsk");
  assert.equal(byClass(env.body, "dshp-btn-primary").length, 1, "primary button class");
  assert.equal(byTag(mask, "H4")[0].textContent, TITLE, "exact title");
  assert.equal(byTag(mask, "P")[0].textContent, BODY, "exact body");
  const buttons = byTag(mask, "BUTTON");
  assert.equal(buttons.length, 1, "exactly one button");
  assert.equal(buttons[0].textContent, BUTTON, "exact button label");
  assert.equal(buttons[0].className, "dshp-btn dshp-btn-primary", "same button classes as RestartAsk primary");
  assert.equal(byTag(env.body, "STYLE")[0].textContent, CSS, "styles embedded with the dialog");
}

// 3) 点击「知道了」后移除，且后续信号不再弹
{
  const env = createStubEnv();
  installUninstallNotice({ document: env.document, EventSource: env.EventSource, url: "/dsh-purge-ghost/uninstall-signal", css: CSS });
  const es = env.EventSource.instances[0];
  es.dispatch(UNINSTALL_SIGNAL_EVENT);
  byTag(env.body, "BUTTON")[0].click();
  assert.equal(env.body.children.length, 0, "dialog and its style are removed");
  es.dispatch(UNINSTALL_SIGNAL_EVENT);
  assert.equal(byClass(env.body, "dshp-restart-mask").length, 0, "no re-open after ack");
}

// 4) 宿主 SSE hub：dispose 信号主动推送一次，幂等，后到连接也能收到
{
  const hub = createUninstallSignalHub();
  const a = createStubResponse();
  const b = createStubResponse();
  hub.attach(a);
  hub.attach(b);
  hub.emit();
  hub.emit();
  for (const res of [a, b]) {
    assert.equal(res.status, 200);
    assert.match(res.headers["content-type"], /text\/event-stream/);
    assert.equal(res.chunks.join("").includes(`event: ${UNINSTALL_SIGNAL_EVENT}`), true, "signal frame sent");
    assert.equal(res.chunks.join("").split(`event: ${UNINSTALL_SIGNAL_EVENT}`).length - 1, 1, "only one frame");
    assert.equal(res.ended, true, "stream ends after signal");
  }
  const late = createStubResponse();
  hub.attach(late);
  assert.equal(late.chunks.join("").includes(`event: ${UNINSTALL_SIGNAL_EVENT}`), true, "late connection receives the signal");
  assert.equal(late.ended, true);
  hub.reset();
  const fresh = createStubResponse();
  hub.attach(fresh);
  assert.equal(fresh.ended, false, "reset allows a fresh generation");
}

// 5) 路由注册与无连接 emit
{
  const routes = [];
  const webServer = { register: (spec) => { routes.push(spec); return () => { routes.length = 0; }; } };
  const hub = createUninstallSignalHub();
  hub.emit(); // 没有连接时也不能抛
  const disposeRoute = installUninstallSignalRoute(webServer, hub, () => true);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].kind, "exact");
  assert.equal(routes[0].path, UNINSTALL_SIGNAL_PATH);
  const res = createStubResponse();
  await routes[0].handler({ method: "GET", headers: {} }, res);
  assert.equal(res.chunks.join("").includes(`event: ${UNINSTALL_SIGNAL_EVENT}`), true);
  disposeRoute();
  assert.equal(routes.length, 0);
}

console.log("Uninstall notice checks passed");
