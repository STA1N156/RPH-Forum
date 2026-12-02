// Native view timelines drive vertical reading where available. The observer is
// also used for first arrivals, whose scroller has a horizontal axis.
export default (() => {
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const nativeReading = window.CSS?.supports('animation-timeline: view()') &&
        CSS.supports('animation-range: entry 0% entry 80%');
    const pending = new WeakMap();
    const running = new Map();
    let observer;

    function cancel(el) {
        running.get(el)?.cancel();
        running.delete(el);
    }

    function onIntersect(entries) {
        const counts = new Map();
        for (const { target, isIntersecting, intersectionRatio } of entries) {
            const kind = pending.get(target);
            if (!kind || !isIntersecting || intersectionRatio < 0.06) continue;
            pending.delete(target);
            observer.unobserve(target);
            const group = target.closest('[data-byline-shelf]');
            if (motionPreference.matches || group?.getAnimations?.().some(a => a.id === 'catalog-tab')) continue;
            const index = counts.get(group) || 0;
            counts.set(group, index + 1);
            const animation = target.animate([
                { opacity: 0.75, transform: 'translateY(6px)' },
                { opacity: 1, transform: 'none' }
            ], {
                duration: 290, delay: Math.min(index, 4) * 20,
                easing: 'cubic-bezier(.2,.7,.25,1)', fill: 'backwards'
            });
            running.set(target, animation);
            animation.onfinish = animation.oncancel = () => {
                if (running.get(target) === animation) running.delete(target);
            };
        }
    }

    function watch(el, kind) {
        if (!kind || !window.IntersectionObserver || typeof el.animate !== 'function') return;
        if (kind === 'arrival' ? el.parentElement?.dataset.shelfTurn : nativeReading) return;
        observer ||= new IntersectionObserver(onIntersect, { threshold: 0.06 });
        pending.set(el, kind);
        observer.observe(el);
    }

    function stop(el) {
        observer?.unobserve(el);
        pending.delete(el);
        cancel(el);
    }

    motionPreference.addEventListener?.('change', () => {
        if (motionPreference.matches) running.forEach((_, el) => cancel(el));
    });

    return {
        mounted(el, { value }) { watch(el, value); },
        updated(el, { value, oldValue }) {
            if (oldValue === value) return;
            stop(el);
            watch(el, value);
        },
        beforeUnmount: stop
    };
})();
