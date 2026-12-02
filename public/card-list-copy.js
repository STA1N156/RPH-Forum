// Display copy for browse cards. Uploads, search tags and the full detail view use the original fields.
const CardListCopy = (() => {
    const sourceLine = /^(?:```|~~~|<\/?[a-z!]|(?:function|const|let|var|import|export)\s+|@(?:media|keyframes)\b|[.#:\w-][^{}]*\{\s*(?:$|[\w-]+\s*:)|(?:color|background(?:-[a-z-]+)?|font(?:-[a-z-]+)?|display|margin|padding|--[\w-]+)\s*:[^;]+;|\{\s*"[^"]+"\s*:)/i;
    const creditLine = /^(?:【\s*RP[- ]?HUB\s*防盗标识|created\s+by\b|(?:作者|防盗码|交流群|QQ\s*群)\s*[:：]|(?:https?:\/\/|www\.)\S+$)/i;
    // Consume links and inline code intact before looking for hashtags. Adjacent tags are common in old cards.
    const noteToken = /(?:https?:\/\/|www\.)[^\s<>"，。！？]+|\[[^\]\n]*\]\([^\n)]*\)|`[^`\n]*`|#([^\s#，。！？、；：,;!?"“”【】《》<>]+)/gi;
    const hexColor = /^(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i;

    function readNotes(value) {
        const tags = new Set();
        const lines = [];
        for (const line of (typeof value === 'string' ? value : '').split(/\r?\n/)) {
            if (sourceLine.test(line.trim()) || /<\/?(?:html|style|script|iframe)\b/i.test(line)) break;
            const text = line.replace(noteToken, (token, tag, offset) => {
                if (!tag) return token;
                if (hexColor.test(tag) && /(?:颜色|色值|配色|colou?r|background)\s*[:：=]?\s*$/i.test(line.slice(0, offset))) return token;
                tags.add(tag);
                return '';
            });
            // A delimiter after a removed tag must not become the start of a sentence.
            lines.push(text.replace(/(^|[。！？!?])\s*[,，、；;：:]+\s*/g, '$1'));
        }
        return { tags: [...tags], text: lines.join('\n') };
    }

    function excerpt(value, expanded) {
        if (typeof value !== 'string') return '';
        const lines = [];
        const limit = expanded ? 240 : 140;
        let length = 0;
        for (const line of value.split(/\r?\n/)) {
            const text = line.trim().split(/【\s*RP[- ]?HUB\s*防盗标识/i, 1)[0].trim();
            if (!text || creditLine.test(text)) continue;
            if (sourceLine.test(text) || /<\/?[a-z][^<>]*>/i.test(text)) break;
            const prose = text.replace(/^\s*(?:[-*+]\s+|#{1,6}\s+|>\s*)/, '')
                .replace(/\[([^\]]+)\]\([^\n)]*\)/g, '$1').replace(/\*\*(.+?)\*\*/g, '$1');
            if (!/[\p{L}\p{N}]/u.test(prose)) continue;
            lines.push(prose);
            length += prose.length;
            if (expanded ? length > limit * 2 : lines.length === 2) break;
        }
        let text = lines.join(' ').replace(/\s+/g, ' ').trim();
        if (!expanded) {
            const [, second] = text.matchAll(/(?:[。！？!?]+|\.(?=\s|$))[”’」』"]*/g);
            if (second) text = text.slice(0, second.index + second[0].length);
        }
        const chars = Array.from(text.slice(0, 2 * limit + 2));
        return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
    }

    function read(card, { expanded = false } = {}) {
        const notes = readNotes(card.creator_notes);
        return { tags: notes.tags, excerpt: excerpt(notes.text, expanded) || excerpt(card.description, expanded) };
    }

    return { read, readNotes };
})();

if (typeof module === 'object' && module.exports) module.exports = CardListCopy;
