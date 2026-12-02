// Only the art currently visible in the gallery needs a sampled outline.
const selector = '.arrival-thumb > img, .card-cover > img, .update-cover > img';
const cards = new WeakMap();
const tones = new Map();
const pending = new Set();
const cacheLimit = 160;
let scheduled = false;

function thumbnailKey(src) {
    if (typeof src !== 'string' || !src || src.startsWith('data:')) return '';
    try {
        const url = new URL(src, document.baseURI);
        if (url.pathname.endsWith('/thumbnail')) url.searchParams.delete('w');
        return url.href;
    } catch { return ''; }
}

function sampleTone(image) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, 24, 24);
    const pixels = ctx.getImageData(0, 0, 24, 24).data;
    const bins = Array.from({ length: 12 }, () => ({ r: 0, g: 0, b: 0, weight: 0 }));
    let opaque = 0;
    let colorful = 0;
    let luminance = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] < 180) continue;
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
        opaque++;
        luminance += .2126 * r + .7152 * g + .0722 * b;
        const high = Math.max(r, g, b);
        const spread = high - Math.min(r, g, b);
        if (spread < 18 || high < 35) continue;
        let hue;
        if (high === r) hue = (g - b) / spread;
        else if (high === g) hue = 2 + (b - r) / spread;
        else hue = 4 + (r - g) / spread;
        const bin = bins[(Math.round(hue * 2) + 12) % 12];
        const weight = Math.min(spread, 90);
        bin.weight += weight;
        bin.r += r * weight;
        bin.g += g * weight;
        bin.b += b * weight;
        colorful++;
    }
    if (!opaque) return null;
    if (colorful < opaque * .06) {
        const gray = Math.round(luminance / opaque);
        return `rgb(${gray}, ${gray}, ${gray})`;
    }
    const best = bins.reduce((a, b) => a.weight >= b.weight ? a : b);
    const channels = [best.r, best.g, best.b].map(value => Math.round(value / best.weight));
    return `rgb(${channels.join(', ')})`;
}

function readyImage(tile) {
    const image = tile.querySelector(selector);
    if (!image?.complete || !image.naturalWidth) return null;
    return thumbnailKey(image.currentSrc || image.src) === cards.get(tile)?.key ? image : null;
}

function setTone(tile, tone) {
    tile.style.setProperty('--cover-tone', tone);
    cards.get(tile).painted = true;
}

function consider(tile) {
    const card = cards.get(tile);
    if (!card?.visible) return;
    const image = readyImage(tile);
    if (!image) {
        pending.delete(tile);
        card.painted = false;
        tile.style.removeProperty('--cover-tone');
        return;
    }
    if (card.painted || pending.has(tile)) return;
    const tone = tones.get(card.key);
    if (tone) setTone(tile, tone);
    else {
        pending.add(tile);
        schedule();
    }
}

function sampleOne() {
    if (!document.hidden && pending.size) {
        const tile = pending.values().next().value;
        pending.delete(tile);
        const card = cards.get(tile);
        const image = card?.visible && readyImage(tile);
        if (image) {
            try {
                const tone = tones.get(card.key) || sampleTone(image);
                if (tone) {
                    if (!tones.has(card.key) && tones.size >= cacheLimit) tones.delete(tones.keys().next().value);
                    tones.set(card.key, tone);
                    setTone(tile, tone);
                }
            } catch { /* Inaccessible artwork keeps its neutral frame. */ }
        }
    }
    scheduled = false;
    schedule();
}

function schedule() {
    if (scheduled || !pending.size || document.hidden) return;
    scheduled = true;
    // Let the cover paint before reading pixels. Give later covers separate idle turns.
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (window.requestIdleCallback) window.requestIdleCallback(sampleOne, { timeout: 600 });
        else setTimeout(sampleOne, 0);
    }));
}

const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const { target, isIntersecting, intersectionRatio } of entries) {
        const card = cards.get(target);
        if (!card) continue;
        card.visible = isIntersecting && intersectionRatio > 0;
        if (card.visible) consider(target);
        else pending.delete(target);
    }
}) : null;
document.addEventListener('visibilitychange', schedule);

function onImageEvent(event) {
    if (event.target.matches(selector)) consider(event.currentTarget);
}

function detach(tile) {
    observer?.unobserve(tile);
    pending.delete(tile);
    cards.delete(tile);
    tile.removeEventListener('load', onImageEvent, true);
    tile.removeEventListener('error', onImageEvent, true);
    tile.style.removeProperty('--cover-tone');
}

function attach(tile, src) {
    const key = thumbnailKey(src);
    if (!key || !observer) return;
    cards.set(tile, { key, visible: false, painted: false });
    tile.addEventListener('load', onImageEvent, true);
    tile.addEventListener('error', onImageEvent, true);
    observer.observe(tile);
}

export default {
    mounted(tile, { value }) { attach(tile, value); },
    updated(tile, { value, oldValue }) {
        if (oldValue === value) return;
        detach(tile);
        attach(tile, value);
    },
    beforeUnmount: detach
};
