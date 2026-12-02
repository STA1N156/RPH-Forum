/* Independent home shelves share the active catalog filters. */
const DiscoveryFront = (() => {
    const updateShelfSize = 8;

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

    function catalogPageNumbers(total, current, compact) {
        const radius = compact ? 1 : 2;
        const slots = radius * 2 + 5;
        if (total <= slots) return Array.from({ length: total }, (_, index) => index + 1);

        // Shift unused neighbour slots inward at either end of the catalog.
        const center = Math.max(radius + 3, Math.min(current, total - radius - 2));
        const first = center - radius;
        const last = center + radius;
        const pages = [1, first === 3 ? 2 : '...'];
        for (let page = first; page <= last; page++) pages.push(page);
        pages.push(last === total - 2 ? total - 1 : '...', total);
        return pages;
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

    // Keep the old batch on screen while the first jacket of an explicit page turn is decoded.
    function warmArrivalCover(sources, signal) {
        if (!sources || signal.aborted) return;
        return new Promise(resolve => {
            const image = new Image();
            const timer = setTimeout(done, 1500);
            function done() {
                clearTimeout(timer);
                signal.removeEventListener('abort', done);
                image.onload = image.onerror = null;
                resolve();
            }
            image.onload = () => image.decode ? image.decode().then(done, done) : done();
            image.onerror = done;
            signal.addEventListener('abort', done, { once: true });
            if (sources.srcset) image.srcset = sources.srcset;
            image.src = sources.src;
        });
    }

    function use({ query, scope, seed, ranked, readPage, canRead, total, arrivalImage, compactArrivals }) {
        const { ref, computed, watch, reactive } = Vue;
        const revision = ref(0);
        const arrivalPageSize = computed(() => compactArrivals?.value ? 12 : 6);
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

        watch([query, scope, revision, arrivalPageSize], () => {
            arrivalRows.value = [];
            arrivalPage.value = 0;
            requestedArrivalPage.value = 0;
            arrivalDirection.value = 0;
            arrivalTotal.value = null;
        });
        watch([query, scope, revision, requestedArrivalPage, arrivalPageSize, arrivalRetry], async ([filters, , , page, size], _, onCleanup) => {
            arrivalState.value = 'loading';
            if (!filters) return;
            const req = request(onCleanup);
            try {
                const { items, total } = await readPage(filters, { sort: 'newest', limit: size, offset: size * page }, req.signal);
                if (!req.current()) return;
                arrivalTotal.value = total;
                if (page && page * size >= total) {
                    requestedArrivalPage.value = Math.max(0, Math.ceil(total / size) - 1);
                    return;
                }
                const direction = Math.sign(page - arrivalPage.value);
                const rows = items.filter(card => card.review_status === 'approved');
                if (direction && arrivalRows.value.length && arrivalImage) {
                    const ordered = direction > 0 ? rows : [...rows].reverse();
                    const lead = ordered.filter(canRead).map(card => arrivalImage(card)).find(Boolean);
                    await warmArrivalCover(lead, req.signal);
                    if (!req.current()) return;
                }
                arrivalDirection.value = direction;
                arrivalRows.value = rows;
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
            if (target < 0 || target * arrivalPageSize.value >= arrivalTotal.value) return;
            if (target !== requestedArrivalPage.value) requestedArrivalPage.value = target;
            else if (arrivalState.value === 'error') arrivalRetry.value++;
        }

        watch([query, scope, revision, arrivalPageSize, updateRetry], async ([filters, , , size], _, onCleanup) => {
            updateRows.value = [];
            updateState.value = filters ? 'loading' : 'idle';
            if (!filters) return;
            const req = request(onCleanup);
            // Allow for every visible arrival to overlap with the release page.
            try {
                const { items } = await readPage(filters, { sort: 'releases', excerpt: 'expanded', limit: updateShelfSize + size, offset: 0 }, req.signal);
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
        ).slice(0, updateShelfSize));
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
            updates, updateShelfSize, updateState, retryUpdates: () => { updateRetry.value++; },
            arrivals, arrivalState, arrivalPage, arrivalPageSize, arrivalDirection, hasMore: computed(() => (arrivalPage.value + 1) * arrivalPageSize.value < arrivalTotal.value),
            retryArrivals: () => { arrivalRetry.value++; }, refresh: () => { revision.value++; },
            turnArrivals,
            randomCards, randomState, randomBatch, canShuffle, shuffleRandom, retryRandom
        });
    }
    // Move the loaded results together, once per change of view or page.
    function useTabMotion(view) {
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
        let pending = null;
        let animation;

        function reset() {
            pending = null;
            animation?.cancel();
            animation = null;
        }

        Vue.watch(view, (next, previous) => {
            reset();
            if (next && previous && !reduced.matches && !document.hidden) pending = { key: next };
        }, { flush: 'sync' });
        reduced.addEventListener?.('change', reset);
        Vue.onUnmounted(() => { reduced.removeEventListener?.('change', reset); reset(); });

        return function reveal(key, shelf = 'catalog') {
            const intent = pending;
            if (intent?.key !== key) return;
            Vue.nextTick(() => {
                if (pending !== intent) return;
                pending = null;
                if (document.hidden || reduced.matches) return;
                const root = document.querySelector(`[data-byline-shelf="${shelf}"]`);
                if (!root?.animate) return;
                animation = root.animate([
                    { transform: 'translateY(4px)' }, { transform: 'none' }
                ], { id: 'catalog-tab', duration: 170, easing: 'cubic-bezier(.2,.75,.25,1)' });
                animation.onfinish = ({ target }) => { if (animation === target) animation = null; };
            });
        };
    }

    function useArrivalShelf(rail, front) {
        const { ref, computed, watch, reactive } = Vue;
        const before = ref(false);
        const after = ref(false);
        const covers = reactive(new Map());
        let previousFirstId = null;
        let previousLeft = 0;
        let prepareTurn;

        watch([rail, () => front.arrivals.map(card => card.id).join(',')], ([el], _, onCleanup) => {
            covers.clear();
            if (!el) {
                before.value = false;
                after.value = false;
                return;
            }
            // Remounting the same books restores their position. Returning to the previous
            // batch opens its right edge, next to the books the reader just left.
            const firstId = front.arrivals[0]?.id;
            if (firstId !== previousFirstId) previousLeft = front.arrivalDirection < 0 ? el.scrollWidth : 0;
            previousFirstId = firstId;
            el.scrollLeft = previousLeft;
            previousLeft = el.scrollLeft;
            const tiles = Array.from(el.children, (tile, index) => ({ tile, index, id: front.arrivals[index].id }));
            function requestCover(slot, ahead) {
                const previous = covers.get(slot.id);
                if (ahead && previous) return;
                // A 240px neighbor fills a narrow jacket immediately on a fling. Keep its
                // chosen size when it enters view so promotion never downloads a second image.
                const compact = el.scrollWidth > el.clientWidth + 1 && slot.tile.offsetWidth <= 200 &&
                    Boolean(ahead || previous?.compact);
                if (!previous || previous.compact !== compact || previous.ahead !== ahead)
                    covers.set(slot.id, { compact, ahead });
            }
            const requestCovers = (left, right, ahead = false) => {
                const visible = tiles.filter(({ tile }) => tile.offsetLeft < right && tile.offsetLeft + tile.offsetWidth > left);
                for (const slot of visible) requestCover(slot, ahead);
                return visible;
            };
            function warmNeighbors(onIntent = false) {
                if (!el.clientWidth) return;
                const visible = requestCovers(el.scrollLeft, el.scrollLeft + el.clientWidth);
                if (!visible.length) return;
                // The visible batch starts first. As soon as one finishes, fill its freed
                // network slot with one lightweight neighbor in each available direction.
                if (!onIntent && !visible.some(({ tile }) => {
                    const image = tile.querySelector('.arrival-thumb img');
                    return !image || (image.hasAttribute('src') && image.complete);
                })) return;
                for (const neighbor of [tiles[visible[0].index - 1], tiles[visible.at(-1).index + 1]]) {
                    if (neighbor) requestCover(neighbor, true);
                }
            }
            prepareTurn = left => requestCovers(left, left + el.clientWidth, true);
            const onCoverSettled = () => warmNeighbors();
            const onPointerDown = () => warmNeighbors(true);
            const measure = () => {
                if (!el.clientWidth) return;
                const direction = Math.sign(el.scrollLeft - previousLeft);
                previousLeft = el.scrollLeft;
                before.value = el.scrollLeft > 1;
                after.value = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
                warmNeighbors();
                if (direction) prepareTurn(el.scrollLeft + direction * el.clientWidth);
            };
            let settleTimer;
            const hasScrollEnd = 'onscrollend' in el;
            const settle = () => { delete el.dataset.shelfGliding; };
            const onScroll = () => {
                if (el.scrollLeft === previousLeft) return;
                measure();
                if (!el.dataset.shelfGliding) el.dataset.shelfGliding = 'true';
                if (!hasScrollEnd) {
                    clearTimeout(settleTimer);
                    settleTimer = setTimeout(settle, 120);
                }
            };
            measure();
            const observer = new ResizeObserver(measure);
            observer.observe(el);
            el.addEventListener('scroll', onScroll, { passive: true });
            if (hasScrollEnd) el.addEventListener('scrollend', settle);
            el.addEventListener('load', onCoverSettled, true);
            el.addEventListener('error', onCoverSettled, true);
            el.addEventListener('pointerdown', onPointerDown, { passive: true });
            onCleanup(() => {
                prepareTurn = null;
                observer.disconnect();
                el.removeEventListener('scroll', onScroll);
                if (hasScrollEnd) el.removeEventListener('scrollend', settle);
                clearTimeout(settleTimer);
                settle();
                el.removeEventListener('load', onCoverSettled, true);
                el.removeEventListener('error', onCoverSettled, true);
                el.removeEventListener('pointerdown', onPointerDown);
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
            const left = Math.min(el.scrollWidth - el.clientWidth, Math.max(0, (index + step * visible) * stride));
            prepareTurn?.(left);
            el.scrollTo({ left, behavior: reduced ? 'instant' : 'smooth' });
        }
        return reactive({
            covers,
            hasPrevious: computed(() => before.value || front.arrivalPage > 0),
            hasNext: computed(() => after.value || front.hasMore),
            turn
        });
    }
    return { use, useArrivalShelf, useTabMotion, catalogTime, firstPublishedAt, catalogPageNumbers, timelineHeadings, createAuthorNames, nextSearchTags };
})();
