const discoveryHistory = (() => {
    const storageKey = 'plaza-local-recommendations-v1';
    let state;
    try {
        state = JSON.parse(sessionStorage.getItem(storageKey));
    } catch {}
    if (!state || !Array.isArray(state.seen) || !Array.isArray(state.opened))
        state = { version: '', seen: [], opened: [] };
    let seen = new Set(state.seen);
    const observed = new Set(),
        pending = new Set();
    let timer;
    function save() {
        state.seen = [...seen];
        try {
            sessionStorage.setItem(storageKey, JSON.stringify(state));
        } catch {}
    }
    function flush() {
        if (!pending.size) return;
        const indices = [...pending].slice(0, 100);
        indices.forEach((i) => pending.delete(i));
        fetch('/api/discovery/impressions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ version: state.version, indices }),
            keepalive: true
        }).catch(() => {});
        if (pending.size) timer = setTimeout(flush, 250);
    }
    function remember(card) {
        if (!card?.recommendation_version) return false;
        if (card.recommendation_version !== state.version) {
            state = { version: card.recommendation_version, seen: [], opened: [] };
            seen.clear();
            observed.clear();
            pending.clear();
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
                          pending.add(index);
                          clearTimeout(timer);
                          timer = setTimeout(flush, 250);
                      }
                  },
                  { threshold: 0.25 }
              );
    function bind(el, card) {
        observer?.unobserve(el);
        delete el._recommendationIndex;
        if (remember(card)) {
            el._recommendationIndex = card.recommendation_index;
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
            const bytes = new Uint8Array((Math.max(...seen) >> 3) + 1);
            for (const i of seen) bytes[i >> 3] |= 1 << (i % 8);
            const encoded = btoa(String.fromCharCode(...bytes))
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/, '');
            return {
                rv: state.version,
                seen: encoded,
                opened: state.opened.join('.'),
                last: current
                    .filter((c) => c.recommendation_version === state.version)
                    .map((c) => c.recommendation_index)
                    .join('.')
            };
        }
    };
})();
