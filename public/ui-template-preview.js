// Adapted from STA1N156/RP-Hub, assets/js/data-services.js @ 9124647 (CC BY-NC 4.0).
// https://github.com/STA1N156/RP-Hub/blob/9124647/assets/js/data-services.js
// https://creativecommons.org/licenses/by-nc/4.0/
// Keep the native innermost-first passes and escaping. Public card data can only read own properties.
(() => {
    const stripUiTemplateCodeFence = (value) => {
        const text = String(value || '').trim();
        const fenced = text.match(/^```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)\s*```$/);
        return (fenced ? fenced[1] : text).trim();
    };

    const isUiTemplateObject = (value) => value !== null && typeof value === 'object';
    const splitUiTemplatePath = (path) => String(path || '')
        .trim()
        .replace(/\[(?:'([^']+)'|"([^"]+)"|([^\]]+))\]/g, (_, single, double, bare) => `.${single ?? double ?? String(bare || '').trim()}`)
        .split('.')
        .map(part => part.trim())
        .filter(Boolean);

    const readUiTemplatePath = (source, path) => {
        const normalizedPath = String(path || '').trim();
        if (!normalizedPath || normalizedPath === 'this' || normalizedPath === '.') return source;
        if (isUiTemplateObject(source) && Object.prototype.hasOwnProperty.call(source, normalizedPath)) {
            return source[normalizedPath];
        }
        return splitUiTemplatePath(normalizedPath).reduce((acc, key) => (
            acc != null && Object.prototype.hasOwnProperty.call(acc, key) ? acc[key] : undefined
        ), source);
    };

    const getUiTemplateValue = (source, path, context = null) => {
        const expression = String(path || '').trim();
        if (!expression) return undefined;
        if (context) {
            if (expression === 'this' || expression === '.') return context.current;
            if (expression === '@index') return context.index ?? 0;
            if (expression === '@number') return (context.index ?? 0) + 1;
            if (expression === '@first') return (context.index ?? 0) === 0;
            if (expression === '@last') return (context.index ?? 0) === (context.length ?? 0) - 1;
            if (expression === '@key') return context.key ?? context.index ?? '';
            if (expression.startsWith('root.')) return readUiTemplatePath(context.root, expression.slice(5));
            if (expression === 'root') return context.root;
            if (expression.startsWith('../')) {
                let parentContext = context.parentContext;
                let parentPath = expression;
                while (parentPath.startsWith('../')) {
                    parentPath = parentPath.slice(3);
                    if (parentPath.startsWith('../') && parentContext?.parentContext) {
                        parentContext = parentContext.parentContext;
                    }
                }
                const fallbackParent = { root: context.root, current: context.root, parentContext: null };
                return getUiTemplateValue(context.root, parentPath, parentContext || fallbackParent);
            }
            if (context.alias && (expression === context.alias || expression.startsWith(`${context.alias}.`))) {
                return expression === context.alias
                    ? context.current
                    : readUiTemplatePath(context.current, expression.slice(context.alias.length + 1));
            }
            const localValue = readUiTemplatePath(context.current, expression);
            if (localValue !== undefined) return localValue;
        }
        return readUiTemplatePath(source, expression);
    };

    const stringifyUiTemplateValue = (value) => {
        if (value === undefined || value === null) return '';
        if (typeof value === 'string') return value;
        if (typeof value === 'object') {
            try {
                return JSON.stringify(value, null, 2);
            } catch (error) {
                return String(value);
            }
        }
        return String(value);
    };

    const escapeUiValue = (value) => stringifyUiTemplateValue(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const createUiTemplateRenderContext = (variables, overrides = {}) => ({
        root: variables,
        current: variables,
        parentContext: null,
        index: 0,
        key: '',
        length: 1,
        alias: '',
        ...overrides
    });

    const renderUiTemplateString = (templateText, variables, context = null) => {
        const activeContext = context || createUiTemplateRenderContext(variables);
        const withArrays = renderUiTemplateEachBlocks(String(templateText || ''), variables, activeContext);
        return withArrays.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, expression) => {
            const key = expression.trim();
            if (!key || key === 'else' || key.startsWith('#') || key.startsWith('/')) return match;
            return escapeUiValue(getUiTemplateValue(variables, key, activeContext));
        });
    };

    const renderUiTemplateEachBlocks = (templateText, variables, context) => {
        let output = templateText;
        const eachBlockPattern = /\{\{\s*#each\s+([^\s}]+)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*\}\}((?:(?!\{\{\s*#each\b)[\s\S])*?)\{\{\s*\/each\s*\}\}/g;
        for (let pass = 0; pass < 50; pass++) {
            let replaced = false;
            output = output.replace(eachBlockPattern, (match, path, alias, body) => {
                replaced = true;
                const value = getUiTemplateValue(variables, path, context);
                const [itemTemplate, emptyTemplate = ''] = body.split(/\{\{\s*else\s*\}\}/i);
                const entries = Array.isArray(value)
                    ? value.map((item, index) => ({ item, key: index, index }))
                    : (isUiTemplateObject(value)
                        ? Object.entries(value).map(([key, item], index) => ({ item, key, index }))
                        : []);
                if (!entries.length) return renderUiTemplateString(emptyTemplate, variables, context);
                return entries.map(({ item, key, index }) => renderUiTemplateString(itemTemplate, variables, createUiTemplateRenderContext(variables, {
                    current: item,
                    parentContext: context,
                    index,
                    key,
                    length: entries.length,
                    alias: alias || ''
                }))).join('');
            });
            if (!replaced) break;
        }
        return output;
    };

    // A fresh native import discards saved sessions. Its editor displays the initial state,
    // uses legacy variables next and promotes variableState only when that is all the file has.
    const initialState = (template = {}, fallback = {}) => [
        template.initialVariableState, template.variables, template.variableState,
        template.initialVariables, template.previewData, template.sampleData, fallback
    ].find(isUiTemplateObject) || {};


    // Legacy plaza files also carry bare HTML, template objects, or JSON inside strings.
    // Normalize once for both the server projection and the browser fallback.
    function extractItems(source, { fallbackName = 'UI模板', idPrefix = 'embedded-ui', fallbackVariables = {} } = {}) {
        const items = [];
        const ids = new Set();
        function collect(value) {
            if (!value) return;
            if (Array.isArray(value)) {
                value.forEach(collect);
                return;
            }
            if (typeof value === 'string') {
                const text = stripUiTemplateCodeFence(value);
                try {
                    collect(JSON.parse(text));
                } catch {
                    if (/<[a-z][\s\S]*>/i.test(text)) collect({ htmlTemplate: text });
                }
                return;
            }
            const list = [value.templates, value.uiTemplates, value.ui_templates, value.rp_hub_ui_templates]
                .find(Array.isArray);
            const markup = [value.htmlTemplate, value.template, value.html, value.content, value.markup]
                .find(item => typeof item === 'string' && item.trim());
            if (markup) {
                const index = items.length + 1;
                let id = value.id || `${idPrefix}-${index}`;
                while (ids.has(id)) id += `-${index}`;
                ids.add(id);
                items.push({
                    ...value, id,
                    name: value.name || value.title || `${fallbackName} ${index}`,
                    htmlTemplate: stripUiTemplateCodeFence(markup),
                    initialVariableState: initialState(value, fallbackVariables),
                    order: Number.isFinite(Number(value.order)) ? Number(value.order) : 100
                });
            }
            if (list) list.forEach(collect);
        }
        collect(source);
        return items.sort((a, b) => b.order - a.order);
    }

    function extractEmbedded(raw = {}) {
        const card = raw.data || raw;
        // parseImportedCharacterCard selects the first supplied list, including an empty list.
        const source = card.uiTemplates || card.ui_templates || raw.uiTemplates || raw.ui_templates
            || card.extensions?.ui_templates || card.extensions?.rp_hub_ui_templates
            || raw.extensions?.ui_templates || raw.extensions?.rp_hub_ui_templates
            || card.extensions?.uiTemplates || raw.extensions?.uiTemplates;
        return extractItems(source);
    }

    // 与 RPH 的聊天预览一致，先上方再下方，每组内保留 extractItems 的降序。
    // 独立模板、编辑器和下载原件仍保留未启用项。
    function forCardPreview(source) {
        const items = extractItems(source).filter(item => item.enabled !== false);
        return items.filter(item => item.placement === 'top')
            .concat(items.filter(item => item.placement !== 'top'));
    }

    function renderPreview(item) {
        if (!item) return '';
        return renderUiTemplateString(stripUiTemplateCodeFence(item.htmlTemplate), initialState(item));
    }

    const frameStyle = `<style>
html,body{margin:0!important;padding:0!important;width:100%!important;height:auto!important;min-height:auto!important;word-wrap:break-word!important;box-sizing:border-box!important;}
html{overflow-x:hidden!important;overflow-y:auto!important;}
body{overflow:visible!important;}
::-webkit-scrollbar{display:none;}
*,*::before,*::after{box-sizing:inherit!important;}
img,video,canvas,svg{max-width:100%!important;height:auto!important;}
table{display:block!important;overflow-x:auto!important;max-width:100%!important;}
pre{white-space:pre-wrap!important;word-wrap:break-word!important;max-width:100%!important;}
.container,.reality-panel,.app-container{max-width:100%!important;width:100%!important;margin:0!important;border-radius:0!important;box-shadow:none!important;border:none!important;height:auto!important;min-height:0!important;}
body>div:first-child{margin:0!important;max-width:100%!important;height:auto!important;min-height:0!important;}
#app{height:auto!important;min-height:auto!important;}
.bottom-safe{display:none!important;height:0!important;min-height:0!important;margin:0!important;padding:0!important;}
</style>`;

    const api = { render: renderUiTemplateString, escapeHtml: escapeUiValue, stripCodeFence: stripUiTemplateCodeFence, initialState, frameStyle, extractItems, extractEmbedded, forCardPreview, renderPreview };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else globalThis.UiTemplatePreview = api;
})();
