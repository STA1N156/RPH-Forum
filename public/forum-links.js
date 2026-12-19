// 广场、工作台和已净化的 Markdown 共用。保留原生链接行为，修饰键由浏览器处理。
window.ForumLinks = (() => {
  function destination(raw) {
    if (!raw) return null;
    try {
      const url = new URL(raw, document.baseURI);
      return url.protocol === "https:" || url.protocol === "http:" ? url : null;
    } catch {
      return null;
    }
  }
  function internal(raw) {
    return destination(raw)?.origin === location.origin;
  }
  function prepare(link) {
    const sameSite = internal(link.getAttribute("href"));
    if (sameSite) {
      link.removeAttribute("target");
      link.removeAttribute("rel");
    } else {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
    return sameSite;
  }
  return { destination, internal, prepare };
})();
