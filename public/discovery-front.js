/* Independent home shelves share the active catalog filters. */
const DiscoveryFront = (() => {
    const groupSize = 6;

    function catalogTime(value) {
        // Older SQLite rows used CURRENT_TIMESTAMP (UTC) without an offset.
        if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)) {
            return Date.parse(value.replace(' ', 'T') + 'Z');
        }
        return Date.parse(value);
    }

    function firstPublishedAt(card) {
        return card.first_approved_at || card.created_at;
    }

    function timelineHeadings(cards, sort, formatter) {
        const headings = new Map();
        if (sort !== 'newest' && sort !== 'updated') return headings;
        let previousDay = '';
        for (const card of cards) {
            const time = catalogTime(sort === 'newest' ? firstPublishedAt(card) : card.latest_rank_at);
            if (!Number.isFinite(time)) continue;
            const day = formatter.format(time);
            if (day !== previousDay) headings.set(card.id, { label: day, dateTime: new Date(time).toISOString() });
            previousDay = day;
        }
        return headings;
    }

    // Older list servers only return the uploader's ID. Resolve visible bylines once per author.
    function createAuthorNames(load) {
        const records = new Map();
        const queue = [];
        let active = 0;
        function drain() {
            while (queue.length && active < 3) {
                const item = queue.shift();
                if (!item.listeners.size) {
                    records.delete(item.id);
                    continue;
                }
                active++;
                Promise.resolve().then(() => load(item.id)).catch(() => '').then(name => {
                    item.name = typeof name === 'string' ? name : '';
                    item.until = Date.now() + (item.name ? 600000 : 30000);
                    for (const receive of item.listeners) receive(item.name);
                    item.listeners.clear();
                    active--;
                    drain();
                });
            }
        }
        return (id, receive) => {
            const now = Date.now();
            for (const [key, item] of records) if (item.until <= now) records.delete(key);
            let item = records.get(id);
            if (item && item.until !== Infinity) {
                receive(item.name);
                return;
            }
            if (!item) {
                item = { id, until: Infinity, listeners: new Set() };
                records.set(id, item);
                queue.push(item);
            }
            item.listeners.add(receive);
            drain();
            return () => item.listeners.delete(receive);
        };
    }

    function shuffle(rows) {
        for (let i = rows.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [rows[i], rows[j]] = [rows[j], rows[i]];
        }
        return rows;
    }

    function nextSearchTags(tags, previous, size) {
        const shown = new Set(previous);
        const fresh = shuffle(tags.filter(tag => !shown.has(tag)));
        const repeats = shuffle(tags.filter(tag => shown.has(tag)));
        return fresh.concat(repeats).slice(0, size);
    }

    function use({ query, scope, seed, ranked, readPage, canRead, total }) {
        const { ref, computed, watch, reactive } = Vue;
        const revision = ref(0);
        const arrivalPage = ref(0);
        const requestedArrivalPage = ref(0);
        const arrivalDirection = ref(0);
        const arrivalRetry = ref(0);
        const arrivalRows = ref([]);
        const arrivalTotal = ref(null);
        const arrivalState = ref('loading');
        const updateRows = ref([]);
        const updateState = ref('loading');
        const updateRetry = ref(0);

        function request(onCleanup) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 15000);
            let current = true;
            onCleanup(() => { current = false; controller.abort(); clearTimeout(timer); });
            return { signal: controller.signal, current: () => current, finish: () => clearTimeout(timer) };
        }

        watch([query, scope, revision], () => {
            arrivalRows.value = [];
            arrivalPage.value = 0;
            requestedArrivalPage.value = 0;
            arrivalDirection.value = 0;
            arrivalTotal.value = null;
        });
        watch([query, scope, revision, requestedArrivalPage, arrivalRetry], async ([filters, , , page], _, onCleanup) => {
            arrivalState.value = 'loading';
            if (!filters) return;
            const req = request(onCleanup);
            try {
                const { items, total } = await readPage(filters, { sort: 'newest', limit: groupSize, offset: groupSize * page }, req.signal);
                if (!req.current()) return;
                arrivalTotal.value = total;
                if (page && page * groupSize >= total) {
                    requestedArrivalPage.value = Math.max(0, Math.ceil(total / groupSize) - 1);
                    return;
                }
                arrivalDirection.value = Math.sign(page - arrivalPage.value);
                arrivalRows.value = items.filter(card => card.review_status === 'approved');
                arrivalPage.value = page;
                arrivalState.value = 'ready';
            } catch {
                if (req.current()) {
                    arrivalState.value = 'error';
                    if (arrivalTotal.value === null) arrivalTotal.value = -1;
                }
            } finally { req.finish(); }
        }, { immediate: true });

        function turnArrivals(step) {
            const target = arrivalPage.value + step;
            if (target < 0 || target * groupSize >= arrivalTotal.value) return;
            if (target !== requestedArrivalPage.value) requestedArrivalPage.value = target;
            else if (arrivalState.value === 'error') arrivalRetry.value++;
        }

        watch([query, scope, revision, updateRetry], async ([filters], _, onCleanup) => {
            updateRows.value = [];
            updateState.value = filters ? 'loading' : 'idle';
            if (!filters) return;
            const req = request(onCleanup);
            // Reserve six alternatives so the shelf can avoid the six new arrivals currently displayed.
            try {
                const { items } = await readPage(filters, { sort: 'releases', limit: 2 * groupSize, offset: 0 }, req.signal);
                if (!req.current()) return;
                updateRows.value = items.filter(card => card.id != null && card.review_status === 'approved' && canRead(card));
                updateState.value = 'ready';
            } catch {
                if (req.current()) updateState.value = 'error';
            } finally { req.finish(); }
        }, { immediate: true });

        const arrivals = computed(() => {
            const rankedById = new Map(ranked.value.map(card => [card.id, card]));
            return arrivalRows.value.filter(canRead).map(card => {
                const match = rankedById.get(card.id);
                if (!match || !canRead(match)) return card;
                return { ...match, first_approved_at: card.first_approved_at || match.first_approved_at };
            });
        });
        const arrivalIds = computed(() => new Set(arrivals.value.map(card => card.id)));
        const updates = computed(() => updateRows.value.filter(card =>
            card.review_status === 'approved' && canRead(card) && !arrivalIds.value.has(card.id)
        ).slice(0, groupSize));
        const interests = computed(() => {
            if (!query.value) return [];
            const usedIds = new Set([...arrivalIds.value, ...updates.value.map(card => card.id)]);
            const authors = new Set(), distinct = [], repeats = [];
            for (const card of ranked.value) {
                if (card.review_status !== 'approved' || card.recommendation_reason !== '兴趣推荐'
                    || !canRead(card) || usedIds.has(card.id)) continue;
                usedIds.add(card.id);
                const author = card.uploader_user_id ?? card.uploader_username ?? card;
                if (authors.has(author)) repeats.push(card);
                else {
                    authors.add(author);
                    distinct.push(card);
                    if (distinct.length === 4) break;
                }
            }
            return distinct.concat(repeats).slice(0, 4);
        });
        const randomSize = 12;
        const randomRows = ref([]);
        const randomState = ref('loading');
        const randomTurn = ref(0);
        const randomBatch = ref(0);
        const canShuffle = ref(false);
        const upperIds = computed(() => new Set([...arrivalIds.value,
            ...updates.value.map(card => card.id), ...interests.value.map(card => card.id)]));
        const randomCards = computed(() => randomRows.value.filter(card => card.review_status === 'approved' && canRead(card)));
        // Draw page windows from the whole filtered catalog, not just the first recommendation page.
        // A cycle retains unused rows and only advances after a successful load.
        let cycle;
        const randomContext = [query, scope, revision, seed];
        // Either existing home feed can supply the filtered count for the first draw.
        const knownCount = computed(() => ranked.value.length && Number.isFinite(total?.value) ? total.value : arrivalTotal.value);
        const hasCount = computed(() => knownCount.value !== null);
        watch(randomContext, () => {
            cycle = null;
            randomRows.value = [];
            randomBatch.value = 0;
            canShuffle.value = false;
        }, { immediate: true });
        watch([...randomContext, randomTurn, hasCount], async ([filters, , , batchSeed, , ready], _, onCleanup) => {
            randomState.value = filters ? 'loading' : 'idle';
            if (!filters || !ready) return;
            const req = request(onCleanup);
            const read = (limit, offset) => readPage(filters, { sort: 'random', seed: batchSeed, limit, offset }, req.signal);
            try {
                const lastIds = new Set(randomRows.value.map(card => card.id));
                let count = cycle?.count ?? knownCount.value;
                if (count < 0) count = (await read(1, 0)).total;
                if (!req.current()) return;
                const pageOrder = () => shuffle(Array.from({ length: Math.ceil(count / randomSize) }, (_, i) => i));
                let pages = cycle ? cycle.pages.slice() : pageOrder();
                const seen = new Set(cycle?.seen);
                const buffer = cycle ? cycle.buffer.slice() : [];
                const next = new Map();
                const repeats = new Map();
                const shared = new Map();
                let displayedAbove;
                let mayWrap = Boolean(cycle);
                const eligible = card => card?.id != null && card.review_status === 'approved'
                    && canRead(card) && !seen.has(card.id);
                while (next.size < randomSize && req.current()) {
                    if (!buffer.length) {
                        // Finish a short final page with earlier works from the next cycle.
                        if (!pages.length) {
                            if (!mayWrap || !count) break;
                            mayWrap = false;
                            seen.clear();
                            pages = pageOrder();
                        }
                        const page = pages.pop();
                        const response = await read(randomSize, page * randomSize);
                        if (!req.current()) return;
                        const pageCount = Math.ceil(response.total / randomSize);
                        if (response.total < count) pages = pages.filter(index => index < pageCount);
                        for (let i = Math.ceil(count / randomSize); i < pageCount; i++) pages.push(i);
                        count = response.total;
                        buffer.push(...shuffle(response.items.filter(eligible)));
                        continue;
                    }
                    const card = buffer.pop();
                    if (!eligible(card)) continue;
                    seen.add(card.id);
                    displayedAbove ??= upperIds.value;
                    if (displayedAbove.has(card.id)) shared.set(card.id, card);
                    else if (lastIds.has(card.id)) repeats.set(card.id, card);
                    else next.set(card.id, card);
                }
                if (!req.current()) return;
                cycle = { pages, buffer, seen, count };
                // Prefer other works. If a small genre is already on display above, draw
                // from those same read-checked rows before repeating the previous batch.
                const sharedNew = [], sharedRepeat = [];
                for (const card of shared.values()) {
                    (lastIds.has(card.id) ? sharedRepeat : sharedNew).push(card);
                }
                const batch = [...next.values(), ...sharedNew, ...repeats.values(), ...sharedRepeat].slice(0, randomSize);
                if (randomRows.value.length && batch.some(card => !lastIds.has(card.id))) randomBatch.value++;
                randomRows.value = batch;
                canShuffle.value = pages.length > 0 || buffer.length > 0 || seen.size > randomRows.value.length;
                randomState.value = 'ready';
            } catch {
                if (req.current()) randomState.value = 'error';
            } finally { req.finish(); }
        }, { immediate: true });
        const shuffleRandom = () => {
            if (canShuffle.value && randomState.value !== 'loading') randomTurn.value++;
        };
        const retryRandom = () => {
            if (randomState.value === 'error') randomTurn.value++;
        };

        return reactive({
            interests,
            updates, updateState, retryUpdates: () => { updateRetry.value++; },
            arrivals, arrivalState, arrivalPage, arrivalDirection, hasMore: computed(() => (arrivalPage.value + 1) * groupSize < arrivalTotal.value),
            retryArrivals: () => { arrivalRetry.value++; }, refresh: () => { revision.value++; },
            turnArrivals,
            randomCards, randomState, randomBatch, canShuffle, shuffleRandom, retryRandom
        });
    }
    function useArrivalShelf(rail, front) {
        const { ref, computed, watch, reactive } = Vue;
        const before = ref(false);
        const after = ref(false);
        let previousFirstId = null;
        let previousLeft = 0;

        watch([rail, () => front.arrivals[0]?.id, () => front.arrivals.length], ([el, firstId], _, onCleanup) => {
            if (!el) {
                before.value = false;
                after.value = false;
                return;
            }
            // Remounting the same books restores their position. Returning to the previous
            // batch opens its right edge, next to the books the reader just left.
            if (firstId !== previousFirstId) previousLeft = front.arrivalDirection < 0 ? el.scrollWidth : 0;
            previousFirstId = firstId;
            el.scrollLeft = previousLeft;
            const measure = () => {
                if (!el.clientWidth) return;
                previousLeft = el.scrollLeft;
                before.value = el.scrollLeft > 1;
                after.value = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
            };
            measure();
            const observer = new ResizeObserver(measure);
            observer.observe(el);
            el.addEventListener('scroll', measure, { passive: true });
            onCleanup(() => {
                observer.disconnect();
                el.removeEventListener('scroll', measure);
            });
        }, { flush: 'post' });

        function turn(step) {
            const el = rail.value;
            if (!el || front.arrivalState === 'loading') return;
            const canScroll = step < 0 ? before.value : after.value;
            if (!canScroll) {
                front.turnArrivals(step);
                return;
            }
            // Advance by whole jackets so that the partly visible book is the next to read.
            const [first, second] = el.children;
            if (!second) return;
            const stride = second.offsetLeft - first.offsetLeft;
            const gap = stride - first.offsetWidth;
            const visible = Math.max(1, Math.floor((el.clientWidth + gap) / stride));
            const index = step > 0 ? Math.floor((el.scrollLeft + 1) / stride) : Math.ceil((el.scrollLeft - 1) / stride);
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            el.scrollTo({ left: (index + step * visible) * stride, behavior: reduced ? 'instant' : 'smooth' });
        }
        return reactive({
            hasPrevious: computed(() => before.value || front.arrivalPage > 0),
            hasNext: computed(() => after.value || front.hasMore),
            turn
        });
    }
    return { use, useArrivalShelf, catalogTime, firstPublishedAt, timelineHeadings, createAuthorNames, nextSearchTags };
})();
