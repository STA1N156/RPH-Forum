// 广场和工作台共用。先核对回执，再读取 PNG。只有宿主回信才代表入库成功。
window.CardImport = (() => {
  const limit = 100 * 1024 * 1024;
  const size = bytes => bytes < 1024 ? bytes + " B"
    : bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KB" : (bytes / 1048576).toFixed(2) + " MB";

  async function request(id, headers, signal) {
    const url = new URL("/api/cards/" + encodeURIComponent(id) + "/download", location.origin);
    const response = await fetch(url, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ delivery: "import", inline: true }), signal, cache: "no-store", priority: "high",
    });
    const receipt = response.headers?.get("X-RPH-Receipt");
    if (receipt) return { data: JSON.parse(receipt), file: response };
    // 旧站只返回地址。沿用此次回执，不能再提交一次下载。
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw Error(data?.error || "获取角色卡失败，请稍后重试");
    return { data };
  }

  // 只限制连续没有数据的时长。大文件一直有分块到达就继续，宿主确认另行计时。
  async function receive({ id, headers, prepare, progress, controller = new AbortController() }) {
    let timer, stalled = false;
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        controller.abort();
      }, 45000);
    };
    const { signal } = controller;
    try {
      touch();
      const result = await prepare(signal);
      if (signal.aborted) throw signal.reason || Error("导入已取消");
      touch();
      const buffer = await read(id, result, headers, progress, signal, touch);
      if (signal.aborted) throw signal.reason || Error("导入已取消");
      return { receipt: result.data, buffer };
    } catch (err) {
      if (stalled) throw Object.assign(Error("接收角色卡超时，请检查网络"), { code: "RPH_IMPORT_TIMEOUT" });
      if (signal.aborted) throw signal.reason || err;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function read(id, result, headers, progress, signal, touch = () => {}) {
    let response = result.file;
    if (!response) {
      const url = new URL(result.data.download_url, location.origin);
      if (url.origin !== location.origin || url.pathname !== "/api/cards/" + encodeURIComponent(id) + "/download/file")
        throw Error("下载地址无效");
      response = await fetch(url, { headers, signal, priority: "high" });
      touch();
    }
    if (!response.ok) {
      const error = await response.json?.().catch(() => null);
      throw Error(error?.error || "读取卡片文件失败");
    }
    const encoding = response.headers.get("content-encoding");
    const length = Number(response.headers.get("content-length"));
    const total = (!encoding || encoding === "identity") && Number.isSafeInteger(length) && length > 0 ? length : 0;
    if (total > limit) {
      await response.body?.cancel();
      throw Error("文件超过 100 MB");
    }
    let loaded = 0, last = 0;
    progress({ phase: "downloading", loaded, total });
    if (!response.body?.getReader) {
      const buffer = await response.arrayBuffer();
      if (!buffer.byteLength || buffer.byteLength > limit) throw Error("卡片为空或超过 100 MB");
      if (total && buffer.byteLength !== total) throw Error("卡片未下载完整，请重试");
      return buffer;
    }
    // 长度明确时直接写进要交给 RP-Hub 的缓冲区，不再复制一份大文件。
    const reader = response.body.getReader();
    const bytes = total ? new Uint8Array(total) : null;
    const chunks = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength) touch();
        const next = loaded + value.byteLength;
        if (next > limit || (total && next > total)) {
          await reader.cancel();
          throw Error(next > limit ? "文件超过 100 MB" : "卡片文件大小异常，请重试");
        }
        if (bytes) bytes.set(value, loaded);
        else chunks.push(value);
        loaded = next;
        const now = Date.now();
        if (now - last >= 64 || loaded === total) {
          progress({ phase: "downloading", loaded, total });
          last = now;
        }
      }
    } finally {
      reader.releaseLock();
    }
    if (!loaded) throw Error("卡片文件为空");
    if (total && total !== loaded) throw Error("卡片未下载完整，请重试");
    if (bytes) return bytes.buffer;
    const joined = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return joined.buffer;
  }

  const meter = {
    props: ["state", "name", "cover"],
    computed: {
      title() {
        return { preparing: "正在准备角色卡", downloading: "正在接收角色卡", saving: "正在写入角色库",
          done: "已导入角色库" }[this.state.phase];
      },
      percent() {
        const { phase, loaded, total } = this.state;
        if (phase === "done") return 100;
        return phase === "downloading" && total ? Math.min(99, Math.floor(loaded * 100 / total)) : null;
      },
      amount() {
        const { phase, loaded, total } = this.state;
        if (phase === "preparing") return "等待广场响应";
        if (phase === "saving") return "等待 RP-Hub 确认";
        if (phase === "done") return "可在 RP-Hub 中查看";
        return total ? size(loaded) + " / " + size(total) : "已接收 " + size(loaded);
      },
    },
    template: `<section class="rph-meter" :class="['is-'+state.phase,{'is-busy':percent===null}]">
      <div class="rph-meter-info">
        <slot name="art"><img v-if="cover" :src="cover" alt="" decoding="async" class="rph-meter-art"></slot>
        <div class="rph-meter-text">
          <span v-if="name" class="rph-meter-name">{{name}}</span>
          <strong role="status" aria-live="polite" aria-atomic="true">{{title}}</strong>
        </div>
        <b v-if="percent!==null" aria-hidden="true">{{percent}}<small>%</small></b>
        <svg v-else viewBox="0 0 30 30" width="30" height="30" fill="none" aria-hidden="true">
          <circle cx="15" cy="15" r="11" stroke="currentColor" opacity=".2" stroke-width="2"/>
          <path d="M4 15a11 11 0 0 1 11-11" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <path d="M15 8q1 6 7 7-6 1-7 7-1-6-7-7 6-1 7-7" fill="currentColor"/>
        </svg>
      </div>
      <div class="rph-meter-track" role="progressbar" :aria-label="title" aria-valuemin="0" aria-valuemax="100"
        :aria-valuenow="percent" :aria-valuetext="percent===null?amount:percent+'% · '+amount">
        <span class="rph-meter-fill" :style="percent===null?null:{width:percent+'%'}"></span>
      </div>
      <div class="rph-meter-caption">
        <span>{{amount}}</span>
        <svg v-if="state.phase==='done'" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 10l4.5 4.5L17 5" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span v-else aria-hidden="true" class="rph-meter-route">万相广场 <i></i> RP-Hub</span>
      </div>
    </section>`,
  };
  return { request, read, receive, meter };
})();
