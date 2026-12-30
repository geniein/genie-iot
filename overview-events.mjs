// No credentials or device data in events. The overview API checks access on every read.
export function streamChanges(res, authorized, version) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  let last = version(),
    sent = Date.now();
  res.write("data: ready\n\n");
  const timer = setInterval(() => {
    if (!authorized()) return res.end();
    if (res.writableNeedDrain) return;
    const next = version();
    if (next === last && Date.now() - sent < 5000) return;
    res.write(next === last ? "data: heartbeat\n\n" : "data: change\n\n");
    last = next;
    sent = Date.now();
  }, 750);
  res.once("close", () => clearInterval(timer));
}

export function listen(refresh) {
  const controller = new AbortController();
  let last = 0,
    retry,
    running = false,
    queued = false;
  async function sync() {
    if (running) {
      queued = true;
      return;
    }
    running = true;
    try {
      do {
        queued = false;
        await refresh();
      } while (queued && !controller.signal.aborted);
    } finally {
      running = false;
    }
  }
  async function open() {
    try {
      const response = await fetch("/overview-events", {
        method: "POST",
        headers: { Authorization: "Bearer " + sessionStorage.getItem("key") },
        signal: controller.signal,
      });
      if (
        !response.ok ||
        !response.headers.get("content-type")?.startsWith("text/event-stream")
      )
        return;
      const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const end = buffer.lastIndexOf("\n\n");
        if (end < 0) continue;
        buffer = buffer.slice(end + 2);
        last = Date.now();
        sync();
      }
    } catch {
    } finally {
      last = 0;
      if (!controller.signal.aborted) retry = setTimeout(open, 5000);
    }
  }
  open();
  const poll = setInterval(() => {
    if (Date.now() - last > 6500) sync();
  }, 2000);
  return () => {
    controller.abort();
    clearTimeout(retry);
    clearInterval(poll);
  };
}
