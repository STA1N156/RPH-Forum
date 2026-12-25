// The server has already applied RP-Hub's opening regexes to _display.first_mes.
// Card markup must never enter Vue's template compiler or the plaza's document.
(() => {
  const documentStart = /<!doctype\s+html\b[^>]*>|<html\b[^>]*>/i;
  const blockStart =
    /^\s*<(?:!doctype|html|body|head|div|section|article|aside|header|footer|span|style|script|table|img|svg|canvas|main|form|button|details)\b/i;
  const fence = /^ {0,3}(?:`{3,}|~{3,})/m;

  // 正则给中文词条套上 span 后，紧挨汉字的 **<span>词</span>** 可能被当成普通文本。
  // 只处理 Markdown 解析后仍然相邻的五个行内节点，不改写脚本、属性或代码块。
  function inlineEmphasis({ tokens }) {
    if (!Array.isArray(tokens)) return;
    for (let i = 0; i + 4 < tokens.length; i++) {
      const left = tokens[i], right = tokens[i + 4];
      if (left.type !== "text" || right.type !== "text" || !left.text.endsWith("**") || !right.text.startsWith("**")) continue;
      const open = tokens[i + 1], close = tokens[i + 3];
      if (open.type !== "html" || !/^<span\b/i.test(open.text) || tokens[i + 2].type !== "text" ||
          close.type !== "html" || !/^<\/span>$/i.test(close.text)) continue;
      left.text = left.text.slice(0, -2);
      right.text = right.text.slice(2);
      open.text = "<strong>" + open.text;
      close.text += "</strong>";
    }
  }

  // RPH 的正文共用 .markdown-body，完整 HTML 文档另开 iframe。规则可能先输出
  // 样式和定位标记，再输出一页手册和正文。标记必须跟着正文，不能单独占一帧。
  function styledOpening(source) {
    const raw = String(source || "").trim();
    if (!/^<(?:hr|style)\b/i.test(raw) || fence.test(raw)) return null;
    const prefix = raw.match(/^(?:(?:<hr\b[^>]*>|<style\b[^>]*>[\s\S]*?<\/style>)\s*)+/i)?.[0];
    if (!prefix || !/<style\b/i.test(prefix)) return null;
    const rest = raw.slice(prefix.length);
    const start = rest.search(documentStart);
    const end = rest.toLowerCase().lastIndexOf("</html>");
    if (start >= 0 && end < start) return null;
    if (start < 0 && !/\.markdown-body\b/.test(prefix)) return null;
    const blocks = [];
    function appendBody(text) {
      if (!text.trim()) return;
      const body = marked.parse(text.trim(), { breaks: true, walkTokens: inlineEmphasis });
      // 供作者写入选项的本地预览框。只读，不接入聊天，也不访问父页面。
      const reply = /querySelector\s*\([^)]*textarea/i.test(body) && !/<textarea\b/i.test(body)
        ? '<label hidden style="font:14px/1.6 sans-serif">已选内容（仅预览，不会发送）' +
          '<textarea readonly placeholder="输入预览" oninput="this.parentElement.hidden=false" ' +
          'style="display:block;width:100%;font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:.5em;margin-top:.4em"></textarea></label>'
        : "";
      blocks.push({ html: '<div class="markdown-body">' + prefix + body + reply + '</div>', markdown: true });
    }
    if (start < 0) appendBody(rest);
    else {
      appendBody(rest.slice(0, start));
      blocks.push({ html: rest.slice(start, end + 7) });
      appendBody(rest.slice(end + 7));
    }
    return blocks.some(block => block.markdown) ? blocks : null;
  }

  function openingBlocks(source, opening = true) {
    const styled = opening && styledOpening(source);
    if (styled) return styled;
    const output = [];
    function prose(text) {
      const value = text.trim();
      if (!value) return;
      // A complete document can have author's notes on either side.
      const start = value.search(documentStart);
      if (start >= 0 && !fence.test(value.slice(0, start))) {
        const end = value.toLowerCase().lastIndexOf("</html>");
        const tail = end < start ? value.length : end + 7;
        prose(value.slice(0, start));
        output.push({ html: value.slice(start, tail) });
        prose(value.slice(tail));
      } else if (blockStart.test(value)) {
        output.push({ html: value });
      } else {
        output.push({
          html: marked.parse(value, { breaks: true }),
          markdown: true,
        });
      }
    }
    const raw = String(source || "").trim();
    if (!fence.test(raw)) {
      prose(raw);
      return output;
    }
    // Use the bundled Markdown lexer so nested backticks and explicit code
    // languages survive. Only HTML/XML and unlabelled HTML are live previews.
    let text = "";
    for (const token of marked.lexer(raw)) {
      const lang = token.lang?.trim().split(/\s+/)[0];
      if (
        token.type === "code" &&
        (/^(?:html|xml)$/i.test(lang) || (!lang && blockStart.test(token.text)))
      ) {
        prose(text);
        text = "";
        if (token.text.trim()) output.push({ html: token.text });
      } else {
        text += token.raw;
      }
    }
    prose(text);
    return output;
  }

  // 只有详情里的完整简介才可进入预览。纯文字、普通图片和 Markdown 留在正文。
  // 旧版还接受整段转义的 HTML，以及带前言、后记的 HTML/XML 代码块。
  // marked 会给普通代码围栏加 <code class="language-…">，不能因此把示例当成前端。
  const richMarkup = /<(?:!doctype|html|head|body|div|section|article|aside|header|footer|main|style|script|svg|canvas|iframe|table|button|input|form|video|audio|picture|link)\b|<(?!code\b)[a-z][^<>]*\s(?:style|class|on[a-z]+|data-slash|srcdoc)\s*=/i;
  function descriptionBlocks(source) {
    let raw = String(source || "").trim();
    if (/^&lt;(?:!doctype|html|head|body|div|span|section|article|style|script|table|img|iframe)\b/i.test(raw)) {
      const entities = { lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", amp: "&" };
      raw = raw.replace(/&(lt|gt|quot|apos|#39|amp);/g, (_, name) => entities[name]);
      if (blockStart.test(raw)) return [{ html: raw }];
    }
    if (!fence.test(raw) && !richMarkup.test(raw)) return null;
    // 不让 Markdown 解析器改写完整文档中脚本里的反引号或换行。
    if (raw.search(documentStart) === 0 && /<\/html>$/i.test(raw)) return [{ html: raw }];
    try {
      const blocks = openingBlocks(raw, false);
      return blocks.some(b => !b.markdown || richMarkup.test(b.html)) ? blocks : null;
    } catch {
      return null;
    }
  }

  function templates(display) {
    return UiTemplatePreview.forCardPreview(display?.uiTemplates);
  }

  function renderTemplate(item) {
    return UiTemplatePreview.renderPreview(item);
  }

  // This runs inside the child, before any authored code. The parent does
  // not have to read the child DOM, even for a keyboard-initiated dismissal.
  function escapeBridge(frameId) {
    window.addEventListener("keydown", (event) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        !document.fullscreenElement
      )
        window.parent.postMessage({ type: "preview_escape", frameId }, "*");
    });
  }

  const documentStyle = `<style>
    html { color-scheme: light; }
    body { background: #fff; color: #202236; }
  </style>`;
  const markdownStyle = `<style>
    :root { color-scheme:light dark; }
    body { font: 15px/1.95 "Helvetica Neue","PingFang SC",sans-serif; color:#222438; overflow-wrap:anywhere; }
    a { color:#624ac6; }
    @media(prefers-color-scheme:dark) { body { color:#e4e3f0 } a { color:#b2a6ff } }
    p,ul,ol,blockquote,h1,h2,h3,h4 { margin-block:0 .9em; }
    blockquote { border-inline-start:3px solid #9185db; padding-inline-start:1em; margin-inline:0; }
    pre { padding:.75em; background:#8883bd18; border-radius:8px; }
    summary { cursor:pointer; }
    body > :last-child { margin-bottom:0; }
  </style>`;

  // 简介沿用旧版文档的基本排版，不套用 UI 模板对 .container、#app 等的尺寸限制。
  const descriptionStyle = `<style>
    :where(html,body) { margin:0; padding:0; width:100%; overflow-wrap:anywhere; box-sizing:border-box; }
    :where(*, *::before, *::after) { box-sizing:inherit; }
    :where(img,video,canvas,svg,table,pre) { max-width:100%; }
    :where(pre) { white-space:pre-wrap; }
  </style>`;
  function frameDocument({ html, markdown }, frameId, description = false) {
    const script = (fn) =>
      `<script>(${fn.toString()})(${JSON.stringify(frameId)})<\/script>`;
    // Match the forum's pinned optional dependency without making plain prose
    // or cards written in native JavaScript wait on a remote resource.
    const jquery = /\bjQuery\b|\$\s*[.(]/.test(html)
      ? '<script src="/jquery-3.7.1.min.js"><\/script>'
      : "";
    const injection =
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<meta name="referrer" content="no-referrer">' +
      PreviewFrame.gestureStyle +
      (description ? descriptionStyle : UiTemplatePreview.frameStyle) +
      (markdown ? markdownStyle : documentStyle) +
      script(PreviewFrame.installBridge) +
      script(escapeBridge) +
      jquery;
    if (/^\s*(?:<!doctype|<html)\b/i.test(html)) {
      if (/<head\b[^>]*>/i.test(html))
        return html.replace(/<head\b[^>]*>/i, (tag) => tag + injection);
      if (/<html\b[^>]*>/i.test(html))
        return html.replace(
          /<html\b[^>]*>/i,
          (tag) => tag + "<head>" + injection + "</head>",
        );
      return html.replace(/<!doctype[^>]*>/i, (tag) => tag + injection);
    }
    return `<!doctype html><html><head>${injection}</head><body>${html}</body></html>`;
  }

  function readText(blocks) {
    return blocks
      .map((block) => {
        const fragment = DOMPurify.sanitize(
          block.html.replace(
            /<\/?(?:p|br|div|li|section|tr|h[1-6])\b[^>]*>/gi,
            "\n",
          ),
          { RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS: [], ALLOWED_ATTR: [] },
        );
        return fragment.textContent.replace(/\n\s*\n/g, "\n").trim();
      })
      .filter(Boolean)
      .join("\n\n");
  }

  function sourceFrame(event, root) {
    if (
      !root ||
      event.origin !== "null" ||
      !event.source ||
      typeof event.data?.frameId !== "string"
    )
      return null;
    return Array.from(root.querySelectorAll("iframe[data-rph-frame-id]")).find(
      (frame) =>
        frame.contentWindow === event.source &&
        frame.dataset.rphFrameId === event.data.frameId,
    );
  }

  // 同一份内容、同样宽度量过一次，下次打开（切回来、重新载入、返回）直接用上次的高度，
  // 下面的正文不会先挤在一起再被推开。
  // 一份前端能有几百 KB，只记长度和校验值，不把内容留在内存里。
  const heights = new Map();
  function digest(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return text.length + "." + (hash >>> 0);
  }
  const heightKey = (frame, width) => Math.round(width / 8) + "|" + (frame.mark ||= digest(String(frame.html)));
  function rememberHeight(frame, width, height) {
    const key = heightKey(frame, width);
    heights.delete(key);
    heights.set(key, height);
    if (heights.size > 60) heights.delete(heights.keys().next().value);
  }

  // 正在看的位置上方有预览变高时，Safari 不会自己稳住正文，由这里补上差值。
  const anchors = typeof CSS !== "undefined" && CSS.supports?.("overflow-anchor", "auto");
  function keepPlace(frame, change) {
    if (anchors || !change || typeof getComputedStyle !== "function") return;
    for (let node = frame.parentElement; node; node = node.parentElement) {
      if (!/(auto|scroll)/.test(getComputedStyle(node).overflowY) || node.scrollHeight <= node.clientHeight) continue;
      if (frame.getBoundingClientRect().bottom <= node.getBoundingClientRect().top + 1) node.scrollTop += change;
      return;
    }
  }

  const component = {
    name: "SquareFrame",
    descriptionBlocks,
    styledOpening,
    emits: ["escape"],
    props: {
      display: Object,
      intro: Array,
      mode: { type: String, default: "opening" },
      fallback: { type: String, default: "" },
    },
    data: () => ({
      active: 0,
      expanded: false,
      textOnly: false,
      generation: 0,
      command: "",
      clearCommand: null,
    }),
    computed: {
      isTemplate() {
        return this.mode === "templates";
      },
      items() {
        return this.isTemplate ? templates(this.display) : [];
      },
      label() {
        if (this.intro) return "作品简介";
        return this.isTemplate
          ? this.items[this.active]?.name || "UI 模板"
          : "开场白";
      },
      blocks() {
        if (this.intro) return this.intro;
        try {
          if (!this.isTemplate) return openingBlocks(this.display?.first_mes);
          const html = renderTemplate(this.items[this.active]);
          return html ? [{ html }] : [];
        } catch {
          return [];
        }
      },
      frames() {
        return this.blocks.map((block, index) => {
          const id =
            this.generation +
            "-" +
            index +
            "-" +
            (crypto.randomUUID?.() || Math.random().toString(36).slice(2));
          return {
            id,
            html: block.html,
            markdown: block.markdown,
            srcdoc: frameDocument(block, id, !!this.intro),
          };
        });
      },
      transcript() {
        return (
          this.fallback ||
          readText(this.blocks) ||
          (this.blocks.length
            ? "当前前端没有可单独阅读的文字。"
            : this.isTemplate
              ? "暂无可预览的模板。"
              : "这张卡没有提供开场白。")
        );
      },
    },
    watch: {
      mode() {
        this.reset();
      },
      display() {
        this.reset();
      },
      active() {
        this.reload();
      },
    },
    mounted() {
      window.addEventListener("message", this.receive);
      this.prepare();
    },
    updated() {
      this.prepare();
    },
    beforeUnmount() {
      window.removeEventListener("message", this.receive);
      clearTimeout(this.clearCommand);
    },
    methods: {
      // 刚放进页面的预览：量过的直接给高度；内容没好之前先不露出白底，超时也会显示。
      prepare() {
        for (const el of this.$refs.stage?.querySelectorAll?.("iframe[data-rph-frame-id]") || []) {
          if (el.dataset.ready) continue;
          el.dataset.ready = "wait";
          const frame = this.frames.find((f) => f.id === el.dataset.rphFrameId);
          const known = frame && heights.get(heightKey(frame, el.clientWidth));
          if (known) el.style.height = known + "px";
          setTimeout(() => this.reveal(el), 1500);
        }
      },
      reveal(el) {
        if (el.dataset.ready !== "yes") el.dataset.ready = "yes";
      },
      receive(event) {
        const frame = sourceFrame(event, this.$refs.stage);
        if (!frame) return;
        const data = event.data;
        if (data.type === "rph_iframe_resize" && Number.isFinite(data.height)) {
          const height = Math.max(1, Math.min(50000, Math.ceil(data.height)));
          const before = frame.offsetHeight;
          if (height !== parseInt(frame.style.height)) {
            frame.style.height = height + "px";
            keepPlace(frame, height - before);
          }
          const known = this.frames?.find((f) => f.id === frame.dataset.rphFrameId);
          if (known && frame.clientWidth) rememberHeight(known, frame.clientWidth, height);
          this.reveal?.(frame);
        } else if (
          data.type === "slash_command" &&
          typeof data.content === "string"
        ) {
          // A preview can announce an intent. It never executes player commands.
          this.command = data.content.slice(0, 240);
          clearTimeout(this.clearCommand);
          this.clearCommand = setTimeout(() => {
            this.command = "";
          }, 4200);
        } else if (data.type === "preview_escape") {
          // Inside the frame, Esc first leaves the wide view, then the work.
          // Closing the work needs the reader's own focus in that frame, so
          // a script cannot dismiss the reader on its own.
          if (this.expanded) this.toggle();
          else if (
            typeof document !== "undefined" &&
            document.activeElement === frame
          )
            this.$emit?.("escape");
        }
      },
      reset() {
        this.active = 0;
        this.reload();
      },
      reload() {
        this.command = "";
        this.textOnly = false;
        this.generation++;
        if (this.expanded) this.$refs.body.scrollTop = 0;
      },
      toggle() {
        const stage = this.$refs.stage;
        const offset = this.$refs.body.scrollTop;
        stage.close();
        this.expanded = !this.expanded;
        if (this.expanded) stage.showModal();
        else stage.show();
        this.$nextTick(() => {
          this.$refs.expand?.focus({ preventScroll: true });
          if (this.$refs.body) this.$refs.body.scrollTop = offset;
        });
      },
    },
    template: `
      <dialog open ref="stage" class="wx-frame" :class="{'wx-frame-wide':expanded}" :aria-label="label"
        @cancel.prevent.stop="expanded&&toggle()" @touchstart.stop @touchend.stop
        @keydown.left.stop @keydown.right.stop>
        <div class="wx-frame-bar">
          <select v-if="items.length>1" v-model.number="active" class="wx-frame-select" aria-label="切换 UI 模板">
            <option v-for="(item,i) in items" :key="item.id" :value="i">{{i+1}} · {{item.name}}</option>
          </select>
          <strong v-else :title="label">{{label}}</strong>
          <button type="button" class="wx-frame-text" v-if="blocks.length" @click="textOnly=!textOnly">
            {{textOnly?'查看前端':'文字版'}}
          </button>
          <button type="button" class="wx-frame-reset" v-if="blocks.length&&!textOnly" title="重新载入" aria-label="重新载入" @click="reload">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6"/></svg>
          </button>
          <button ref="expand" type="button" class="wx-frame-expand" :title="expanded?'收起预览':'展开预览'"
            :aria-label="expanded?'收起预览':'展开预览'" @click="toggle">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="expanded?'M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5':'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'"/></svg>
          </button>
        </div>
        <div class="wx-frame-body" ref="body">
          <p v-if="textOnly||!blocks.length" class="wx-frame-copy">{{transcript}}</p>
          <div v-show="!textOnly" v-for="(frame,index) in frames" :key="frame.id" class="wx-frame-block">
            <iframe class="executable-html-frame" :class="{'wx-frame-prose':frame.markdown}" :title="label+(frames.length>1?' '+(index+1):'')"
              sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-pointer-lock allow-presentation allow-popups"
              referrerpolicy="no-referrer" credentialless allow="fullscreen; autoplay; encrypted-media; picture-in-picture"
              :data-rph-frame-id="frame.id" :srcdoc="frame.srcdoc" @load="reveal($event.target)"></iframe>
          </div>
        </div>
        <output v-if="command" class="wx-frame-command" role="status">预览指令 · {{command}}</output>
      </dialog>`,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = {
      component,
      openingBlocks,
      renderTemplate,
      frameDocument,
      sourceFrame,
      templates,
    };
  } else {
    window.SquareFrame = component;
  }
})();
