// Display copy for browse cards. Uploads, search tags and the full detail view use the original fields.
const CardListCopy = (() => {
    const sourceLine = /^(?:```|~~~|<\/?[a-z!]|(?:function|const|let|var|import|export)\s+|@(?:media|keyframes)\b|[.#:\w-][^{}]*\{\s*(?:$|[\w-]+\s*:)|(?:color|background(?:-[a-z-]+)?|font(?:-[a-z-]+)?|display|margin|padding|--[\w-]+)\s*:[^;]+;|\{\s*"[^"]+"\s*:)/i;
    const creditLine = /^(?:【\s*RP[- ]?HUB\s*防盗标识|created\s+by\b|(?:作者|防盗码|交流群|QQ\s*群)\s*[:：]|(?:https?:\/\/|www\.)\S+$)/i;
    // Consume links and inline code intact before looking for hashtags. Adjacent tags are common in old cards.
    const noteToken = /(?:https?:\/\/|www\.)[^\s<>"，。！？]+|\[[^\]\n]*\]\([^\n)]*\)|`[^`\n]*`|#([^\s#，。！？、；：,;!?"“”【】《》<>]+)/gi;
    const hexColor = /^(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i;

    const isColor = (line, tag, offset) => hexColor.test(tag) &&
        /(?:颜色|色值|配色|colou?r|background)\s*[:：=]?\s*$/i.test(line.slice(0, offset));

    function readNotes(value) {
        const tags = new Set();
        const lines = [];
        for (const line of (typeof value === 'string' ? value : '').split(/\r?\n/)) {
            if (sourceLine.test(line.trim()) || /<\/?(?:html|style|script|iframe)\b/i.test(line)) break;
            const text = line.replace(noteToken, (token, tag, offset) => {
                if (!tag) return token;
                if (isColor(line, tag, offset)) return token;
                tags.add(tag);
                return '';
            });
            // A delimiter after a removed tag must not become the start of a sentence.
            lines.push(text.replace(/(^|[。！？!?])\s*[,，、；;：:]+\s*/g, '$1'));
        }
        return { tags: [...tags], text: lines.join('\n') };
    }

    // 只取明确标出的这一行。下一行可能已经是作品介绍或玩法说明。
    function updateLine(line) {
        const heading = line.trim().replace(/^(?:[-*+]\s+|#{1,6}\s+|>\s*)/, '').replace(/^[【\[]/, '');
        const numbered = heading.match(/^(?:更新\s*)?v(\d+(?:\.\d+)+)(?:\s*[-~—至]\s*v?(\d+(?:\.\d+)+))?(?:重制版|重置版)?(?:更新(?:日志|内容|说明)?)?(?:[】\]]\s*[:：]?|\s*[:：]|\s*(?=修复|优化|新增|增加|加入))\s*(.+)$/i);
        if (numbered) return { version: 'V' + (numbered[2] || numbered[1]), text: numbered[3].trim() };
        const plain = heading.match(/^(?:本次|最新)?更新(?:日志|内容|说明)?\s*[：:，,】\]]\s*(.+)$/);
        if (plain) return { version: '', text: plain[1].trim() };
        if (/^(?:修复|优化)[:：]?\s*[^\s：:]/.test(heading)) return { version: '', text: heading };
        return null;
    }

    function newerVersion(a, b) {
        const left = a.slice(1).split('.').map(Number);
        const right = b.slice(1).split('.').map(Number);
        for (let i = 0; i < Math.max(left.length, right.length); i++) {
            const delta = (left[i] || 0) - (right[i] || 0);
            if (delta) return delta > 0;
        }
        return false;
    }

    // 详情用纯文本，代码和链接原样保留。代码中的 # 不是标签，版本号也不算更新。
    function authorNotes(raw, title, tags) {
        const wanted = String(title || '').match(/v\d+(?:\.\d+)+/i)?.[0].toUpperCase();
        const lines = [];
        let blockEnd = '', update = null;
        for (const line of (typeof raw === 'string' ? raw : '').split(/\r?\n/)) {
            const trimmed = line.trim();
            if (blockEnd) {
                lines.push(line);
                if (trimmed.toLowerCase().includes(blockEnd)) blockEnd = '';
                continue;
            }
            const block = trimmed.match(/^(```|~~~)|<(script|style|html|iframe|pre|code)\b/i);
            if (block || sourceLine.test(trimmed) || /<\/?[a-z][^<>]*>/i.test(line)) {
                if (block) {
                    const end = block[1] || '</' + block[2].toLowerCase() + '>';
                    if (!trimmed.slice(block.index + block[0].length).toLowerCase().includes(end)) blockEnd = end;
                }
                lines.push(line);
                continue;
            }
            const [body, footer] = line.split(/【\s*RP[- ]?HUB\s*防盗标识\s*】/i, 2);
            const cleaned = body.replace(noteToken, (token, tag, offset) => {
                if (!tag || isColor(body, tag, offset)) return token;
                tags?.add(tag);
                return '';
            });
            const text = cleaned === body ? body : cleaned.replace(/^\s*[,，、；;：:]+\s*/, '').trim();
            if (text || !trimmed) lines.push(text);
            const entry = updateLine(text);
            if (entry && (!entry.version || !wanted || entry.version === wanted) &&
                (!update || (entry.version && (!update.version || newerVersion(entry.version, update.version))))) {
                update = entry;
            }
            if (footer !== undefined) break;
        }
        return { text: lines.join('\n').trim(), update };
    }

    // 联系方式和署名留在详情里。列表只展示同一行里此前的完整句子。
    function shelfLine(line) {
        const index = line.search(/https?:\/\/|www\.|@[\w.-]+\.|\d{6,}|(?:反馈|交流|测试|催更|粉丝)群|群号|加群|进群|联系方式|微信|\bQQ\b|(?:作者|署名)\s*[:：]|created\s+by\b|防盗码|`|\b(?:function|const|let|var|import|export)\s+/i);
        if (index < 0) return line;
        return line.slice(0, index).match(/^.*[。！？!?；;，,]/)?.[0].replace(/[；;，,]$/, '') || '';
    }

    function excerpt(value, { expanded, filter, limit = expanded ? 240 : 140 }) {
        if (typeof value !== 'string') return '';
        const lines = [];
        let length = 0;
        for (const line of value.split(/\r?\n/)) {
            const text = line.trim().split(/【\s*RP[- ]?HUB\s*防盗标识/i, 1)[0].trim();
            if (!text || creditLine.test(text)) continue;
            if (sourceLine.test(text) || /<\/?[a-z][^<>]*>/i.test(text)) break;
            const prose = (filter ? shelfLine(text) : text).replace(/^\s*(?:[-*+]\s+|#{1,6}\s+|>\s*)/, '')
                .replace(/\[([^\]]+)\]\([^\n)]*\)/g, '$1').replace(/\*\*(.+?)\*\*/g, '$1');
            if (!/[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(prose)) continue;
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

    // 只在服务端从互动简介中读文字。不执行卡内脚本，不把 HTML 发给列表。
    const HtmlParser = typeof module === 'object' && module.exports ? require('htmlparser2').Parser : null;
    const ignored = new Set(['head', 'title', 'style', 'script', 'template', 'iframe', 'svg', 'noscript', 'canvas', 'object', 'button', 'nav', 'select', 'textarea']);
    const paragraphs = new Set(['p', 'div', 'br', 'li', 'section', 'h1', 'h2', 'h3', 'h4', 'article', 'tr']);

    function descriptionText(value) {
        if (typeof value !== 'string') return '';
        const source = value.slice(0, 96 * 1024);
        if (!HtmlParser || !/<[a-z!][^<>]*>/i.test(source)) return source;
        let skip = 0, text = '';
        const parser = new HtmlParser({
            onopentag(name, attrs) {
                if (skip || ignored.has(name) || 'hidden' in attrs || attrs['aria-hidden'] === 'true' ||
                    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attrs.style || '')) skip++;
                else if (paragraphs.has(name)) text += '\n';
            },
            onclosetag(name) {
                if (skip) skip--;
                else if (paragraphs.has(name)) text += '\n';
            },
            ontext(data) {
                if (skip) return;
                text += data.slice(0, 2048);
                if (text.length >= 2048) parser.pause();
            }
        });
        parser.end(source);
        return text;
    }

    function read(card, { expanded = false, author = false } = {}) {
        const notes = readNotes(card.creator_notes);
        const update = expanded && authorNotes(card.creator_notes, card.name).update;
        const options = { expanded, filter: author || !!update };
        const note = excerpt(notes.text, options);
        // 工作台用旧摘要。广场有两段独立文字时，额外提供短简介。
        const result = { tags: notes.tags, excerpt: note };
        if (author) {
            const preview = { expanded: true, filter: true, limit: 140 };
            const intro = excerpt(descriptionText(card.description), preview);
            const compact = text => text.replace(/\s+/g, '');
            // 按相同的字数和段落规则比较，避免两句版备注和长版简介重复。
            if (!note || (intro && compact(intro) === compact(excerpt(notes.text, preview)))) {
                result.excerpt = intro;
            } else {
                result.has_note = true;
                if (intro) result.intro = intro;
            }
        } else if (!note) {
            result.excerpt = excerpt(card.description, options);
        }
        if (update) {
            const text = excerpt(update.text, { expanded: true, filter: true, limit: 140 });
            if (text) result.update = { version: update.version, text };
        }
        return result;
    }

    // 列表只带公开摘要。详情的原文可能是作者刚改过的版本，包括主动清空的备注。
    function detailNotes(card) {
        if (!('creator_notes' in card)) {
            const copy = card.list_copy;
            return { tags: copy?.tags ?? card.tags ?? [], text: copy?.has_note ? copy.excerpt : '' };
        }
        const tags = new Set();
        const { text } = authorNotes(card.creator_notes, card.name, tags);
        return { tags: [...tags], text };
    }

    return { read, readNotes, authorNotes, detailNotes };
})();

if (typeof module === 'object' && module.exports) module.exports = CardListCopy;
