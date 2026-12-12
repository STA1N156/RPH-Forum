(() => {
    // Display semantics adapted from STA1N156/RP-Hub @ 9124647 (CC BY-NC 4.0).
    // https://github.com/STA1N156/RP-Hub/tree/9124647/assets/js
    // https://creativecommons.org/licenses/by-nc/4.0/
    // Keep code, tag attributes and template data intact while applying ordinary text replacements.
    const markupTokens = /<!doctype html>[\s\S]*?(?:<\/html>|$)|<(html|script|style|ui_template_updates)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)|<!--[\s\S]*?(?:-->|$)|```[\s\S]*?(?:```|$)|`[^`]+`|<\s*(\/?)\s*(think|thinking|cot)\s*>|<\/?[a-zA-Z][\w:-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;

    function splitMessage(text) {
        const chunks = [];
        const thoughtTags = [];
        let thoughtStart = 0;
        let cursor = 0;
        for (const match of text.matchAll(markupTokens)) {
            if (!thoughtTags.length && cursor < match.index) {
                chunks.push({ type: 'text', value: text.slice(cursor, match.index) });
            }
            cursor = match.index + match[0].length;
            if (match[3]) {
                const tag = match[3].toLowerCase();
                if (!match[2]) {
                    if (!thoughtTags.length) thoughtStart = match.index;
                    if (!thoughtTags.includes(tag)) thoughtTags.push(tag);
                } else if (thoughtTags.at(-1) === tag) {
                    thoughtTags.pop();
                    if (!thoughtTags.length) chunks.push({ type: 'thought', value: text.slice(thoughtStart, cursor) });
                } else if (!thoughtTags.length) {
                    chunks.push({ type: 'thought', value: match[0] });
                }
            } else if (!thoughtTags.length) {
                const type = match[1]?.toLowerCase() === 'ui_template_updates' ? 'update' : 'markup';
                chunks.push({ type, value: match[0] });
            }
        }
        if (thoughtTags.length) chunks.push({ type: 'thought', value: text.slice(thoughtStart) });
        else if (cursor < text.length) chunks.push({ type: 'text', value: text.slice(cursor) });
        return chunks;
    }

    function openingBody(text) {
        const chunks = splitMessage(text);
        const lastUpdate = chunks.findLastIndex(chunk => chunk.type === 'update');
        const visible = lastUpdate < 0 ? chunks : chunks.slice(0, lastUpdate);
        return visible.filter(chunk => chunk.type !== 'thought').map(chunk => chunk.value).join('').trim();
    }

    function matchesAssistantOpening(script) {
        if (!script || typeof script !== 'object') return false;
        // The importer gives the exported disabled flag priority over the editor's enabled flag.
        if (script.disabled !== undefined ? script.disabled : script.enabled === false) return false;
        if (script.promptOnly && !script.markdownOnly) return false;
        if (Array.isArray(script.placement) && !script.placement.includes(2)) return false;
        if (script.minDepth > 0 || script.maxDepth < 0) return false;
        // This reserved name is imported into the player's global image generator.
        return (script.name || script.scriptName) !== 'NAI画图正则';
    }

    function compile(script) {
        let pattern = script.regex || script.findRegex;
        if (typeof pattern !== 'string' || !pattern) return null;
        let flags = script.flags || script.regexFlags || 'g';
        const delimiter = pattern.lastIndexOf('/');
        if (pattern.startsWith('/') && delimiter > 0 && /^[gimsuy]*$/.test(pattern.slice(delimiter + 1))) {
            flags = pattern.slice(delimiter + 1) || script.regexFlags || 'g';
            pattern = pattern.slice(1, delimiter);
        }
        for (const flag of ['s', 'i', 'm']) {
            const marker = '(?' + flag + ')';
            if (!pattern.includes(marker)) continue;
            pattern = pattern.split(marker).join('');
            if (!flags.includes(flag)) flags += flag;
        }
        return new RegExp(pattern, flags);
    }

    function applyScript(text, script) {
        const regex = compile(script);
        if (!regex) return text;
        const replacement = script.replacement || script.replaceString || (script.replacement ?? '');
        const match = regex.exec(text);
        regex.lastIndex = 0;
        if (/[<>]/.test(regex.source) || regex.source.includes('```') || !/[<`]/.test(text)) {
            return match ? text.replace(regex, replacement) : text;
        }
        if (match?.[0] === text) {
            const wrapped = text.replace(regex, replacement);
            if (wrapped.includes(text)) return wrapped;
        }
        return splitMessage(text).map(chunk => {
            if (chunk.type !== 'text') return chunk.value;
            regex.lastIndex = 0;
            if (!regex.test(chunk.value)) return chunk.value;
            regex.lastIndex = 0;
            return chunk.value.replace(regex, replacement);
        }).join('');
    }

    function getOpeningScripts(raw) {
        const content = raw.data || raw;
        return content.extensions?.regex_scripts || raw.extensions?.regex_scripts
            || content.regex_scripts || raw.regex_scripts || content.data?.extensions?.regex_scripts || [];
    }

    function render(raw, { playerName = '玩家' } = {}) {
        if (!raw || typeof raw !== 'object') return '';
        const content = raw.data || raw;
        let text = openingBody(String(content.first_mes || ''));
        if (!text) return '';
        text = text.replace(/\[M(\d{1,6})\]/g, '\uE000M$1\uE001')
            .replace(/\{\{\s*user\s*\}\}/gi, () => String(playerName ?? '').trim());
        const source = getOpeningScripts(raw);
        // Some older plaza uploads store keyed rule objects. Preserve their insertion order.
        for (const script of Object.values(typeof source === 'object' ? source : [])) {
            if (!matchesAssistantOpening(script)) continue;
            try {
                text = applyScript(text, script);
            } catch (error) {
                if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
                // Imported cards can contain a rule that this JavaScript engine cannot compile.
            }
        }
        return text.replace(/\uE000M(\d{1,6})\uE001/g, '[M$1]');
    }

    const api = { render, getOpeningScripts };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else globalThis.CardOpeningPreview = api;
})();
