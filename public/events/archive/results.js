'use strict';

const filters = document.querySelector('.filters');
const search = document.getElementById('work-search');
const linkedOnly = document.getElementById('linked-only');
const empty = document.getElementById('empty');
const count = document.getElementById('result-count');
const normalize = text => text.trim().normalize('NFKC').toLowerCase();
const params = new URLSearchParams(location.search);
search.value = params.get('q') || '';
linkedOnly.checked = params.get('linked') === '1';
const entries = Array.from(document.querySelectorAll('tbody tr'), row => ({
    row,
    title: normalize(row.querySelector('.work-name').textContent),
    author: normalize(row.querySelector('.author').textContent),
    linked: Boolean(row.querySelector('a'))
}));

function filterEntries() {
    const term = normalize(search.value);
    let visible = 0;
    for (const entry of entries) {
        const matches = (!linkedOnly.checked || entry.linked)
            && (entry.title.includes(term) || entry.author.includes(term));
        entry.row.hidden = !matches;
        if (matches) visible++;
    }
    empty.hidden = visible > 0;
    count.textContent = term || linkedOnly.checked
        ? visible + ' / ' + entries.length + ' 部作品'
        : entries.length + ' 部作品';
}

search.addEventListener('input', filterEntries);
linkedOnly.addEventListener('change', filterEntries);
document.getElementById('reset').addEventListener('click', () => {
    linkedOnly.checked = false;
    search.value = '';
    filterEntries();
    search.focus();
});
window.addEventListener('pageshow', filterEntries);
filters.hidden = false;
filterEntries();
