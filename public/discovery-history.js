const discoveryHistory = (() => {
    const storageKey = 'plaza-recommendations-v2';
    let state;
    try {
        state = JSON.parse(sessionStorage.getItem(storageKey));
    } catch {}
    if (!state || !Array.isArray(state.seen))
        state = { version: '', seen: [], opened: [] };
    if (!Array.isArray(state.opened)) state.opened = [];
    const seen = new Set(state.seen.filter((i) => Number.isSafeInteger(i) && i >= 0));
    const observed = new Set(),
        pending = new Map();
    // 滑一屏就发一次的话，一分钟能有几十个请求。攒几秒一起发，离开页面前再补发一次。
    const flushDelay = 6000;
    let timer = 0;
    function save() {
        state.seen = [...seen];
        try {
            sessionStorage.setItem(storageKey, JSON.stringify(state));
        } catch {}
    }
    function flush() {
        clearTimeout(timer);
        timer = 0;
        if (!pending.size) return;
        for (const [receipt, indices] of pending) {
            fetch('/api/discovery/impressions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ receipt, indices }),
                keepalive: true
            }).catch(() => {});
        }
        pending.clear();
    }
    function remember(card) {
        if (!card?.recommendation_version) return false;
        if (card.recommendation_version !== state.version) {
            flush();
            state = { version: card.recommendation_version, seen: [], opened: [] };
            seen.clear();
            observed.clear();
        }
        if (!seen.has(card.recommendation_index)) {
            seen.add(card.recommendation_index);
            save();
        }
        return true;
    }
    const observer =
        typeof IntersectionObserver === 'undefined'
            ? null
            : new IntersectionObserver(
                  (entries) => {
                      for (const item of entries) {
                          if (!item.isIntersecting || item.intersectionRatio < 0.25) continue;
                          const index = item.target._recommendationIndex;
                          if (index === undefined || observed.has(index)) continue;
                          observed.add(index);
                          const receipt = item.target._recommendationReceipt;
                          if (!pending.has(receipt)) pending.set(receipt, []);
                          pending.get(receipt).push(index);
                          timer ||= setTimeout(flush, flushDelay);
                      }
                  },
                  { threshold: 0.25 }
              );
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) flush();
    });
    window.addEventListener('pagehide', flush);
    function bind(el, card) {
        observer?.unobserve(el);
        delete el._recommendationIndex;
        if (remember(card)) {
            el._recommendationIndex = card.recommendation_index;
            el._recommendationReceipt = card.recommendation_receipt;
            observer?.observe(el);
        }
    }
    return {
        directive: {
            mounted(el, binding) {
                bind(el, binding.value);
            },
            updated(el, binding) {
                if (binding.oldValue !== binding.value) bind(el, binding.value);
            },
            unmounted(el) {
                observer?.unobserve(el);
            }
        },
        open(card) {
            if (!remember(card)) return;
            const index = card.recommendation_index;
            state.opened = [...new Set([...state.opened.filter((i) => i !== index), index])].slice(-30);
            save();
        },
        snapshot(current = []) {
            if (!seen.size) return {};
            let maxIndex = 0;
            for (const i of seen) maxIndex = Math.max(maxIndex, i);
            // Keep at most 3 KiB of bits in the URL. The preceding page is always sent separately.
            const lastByte = Math.floor(maxIndex / 8);
            const base = Math.max(0, lastByte - 3071);
            const bytes = new Uint8Array(lastByte - base + 1);
            for (const i of seen) {
                const offset = Math.floor(i / 8) - base;
                if (offset >= 0) bytes[offset] |= 1 << (i % 8);
            }
            const encoded = btoa(String.fromCharCode(...bytes))
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/, '');
            return {
                rv: state.version,
                seen: encoded,
                base: String(base),
                opened: state.opened.join('.'),
                last: current
                    .filter((c) => c.recommendation_version === state.version)
                    .map((c) => c.recommendation_index)
                    .join('.')
            };
        }
    };
})();
