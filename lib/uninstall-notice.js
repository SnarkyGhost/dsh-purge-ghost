// 宿主侧卸载信号：dispose 时经 SSE 主动推送一帧给仍开着的页面，零轮询。
export const UNINSTALL_SIGNAL_PATH = "/dsh-purge-ghost/uninstall-signal";
export const UNINSTALL_SIGNAL_EVENT = "dsh-purge-uninstall";

export function createUninstallSignalHub() {
  const responses = new Set();
  let emitted = false;

  const sendOnce = (response) => {
    if (!response || response.writableEnded || response.destroyed) return;
    try {
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "text/event-stream; charset=utf-8",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      if (typeof response.flushHeaders === "function") response.flushHeaders();
      response.write(`event: ${UNINSTALL_SIGNAL_EVENT}\ndata: {}\n\n`);
      response.end();
    } catch {
      // 连接已断，忽略
    }
  };

  return {
    attach(response) {
      if (emitted) {
        sendOnce(response);
        return;
      }
      responses.add(response);
      if (typeof response.on === "function") {
        response.on("close", () => responses.delete(response));
      }
    },
    emit() {
      if (emitted) return false;
      emitted = true;
      const waiting = [...responses];
      responses.clear();
      for (const response of waiting) sendOnce(response);
      return true;
    },
    reset() {
      emitted = false;
      responses.clear();
    },
    get size() { return responses.size; },
    get emitted() { return emitted; },
  };
}

export function installUninstallSignalRoute(webServer, hub, allowRequest) {
  return webServer.register({
    kind: "exact",
    path: UNINSTALL_SIGNAL_PATH,
    handler: (request, response) => {
      if (request.method !== "GET") {
        response.writeHead(405, { allow: "GET" });
        response.end();
        return;
      }
      if (allowRequest && allowRequest(request, response) === false) return;
      hub.attach(response);
    },
  }, "dsh-purge-ghost: uninstall signal");
}
