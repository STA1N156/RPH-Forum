// Shared by the plaza review queue and the admin card list.
function askForRejection(scope, subject) {
    const isCard = scope === 'card';
    const dialog = document.createElement('dialog');
    dialog.className = 'rejection-dialog';
    dialog.setAttribute('aria-labelledby', 'rejection-title');
    dialog.innerHTML = `<form method="dialog">
        <h2 id="rejection-title"></h2>
        <label>退回原因<textarea name="reason" rows="3" maxlength="2000" required autofocus></textarea></label>
        <label class="rejection-toggle"><input type="checkbox" name="pause"><span></span></label>
        <label class="rejection-duration" hidden>暂停时长（小时）<input name="hours" type="number" min="1" step="1" value="12" required disabled></label>
        <footer><button type="button">取消</button><button type="submit">确认退回</button></footer>
    </form>`;
    const form = dialog.querySelector('form');
    const { reason, pause, hours } = form.elements;
    dialog.querySelector('h2').textContent = isCard ? '退回「' + subject + '」' : '退回 ' + subject + ' 的补档申请';
    dialog.querySelector('.rejection-toggle span').textContent = isCard ? '设置角色卡投稿冷静期（新卡发布、原卡修改和重提均暂停）' : '同时暂停作者再次申请补档';
    // 补档申请的回复仍是 500 字，和服务器一致。
    reason.maxLength = isCard ? 2000 : 500;
    reason.placeholder = isCard ? '至少 10 个字，最多 2000 字，作者可见' : '请说明原因，作者可见';
    reason.oninput = () => reason.setCustomValidity('');
    pause.onchange = () => {
        hours.disabled = !pause.checked;
        hours.parentElement.hidden = !pause.checked;
    };
    return openReviewDialog(dialog, () => {
        const text = reason.value.trim();
        if ([...text].length < (isCard ? 10 : 1)) {
            reason.setCustomValidity(isCard ? '退回原因至少写 10 个字' : '请填写退回原因');
            reason.reportValidity();
            return;
        }
        return { reason: text, pause_hours: pause.checked ? hours.valueAsNumber : 0 };
    });
}

function cardReviewDecision(status, subject, withNote) {
    if (status === 'rejected') return askForRejection('card', subject);
    if (!withNote) return {};
    const maxNoteLength = 2000;

    const dialog = document.createElement('dialog');
    dialog.className = 'rejection-dialog approval-note-dialog';
    dialog.setAttribute('aria-labelledby', 'approval-note-title');
    dialog.innerHTML = `<form method="dialog">
        <h2 id="approval-note-title"></h2>
        <label>给作者的审核建议<textarea name="note" rows="3" aria-describedby="approval-note-hint" required autofocus></textarea></label>
        <small id="approval-note-hint">最多 ${maxNoteLength} 字。建议仅发给投稿作者，随过审邮件送达，也可在消息通知和卡内查看。</small>
        <footer><button type="button">取消</button><button type="submit">留言并通过</button></footer>
    </form>`;
    dialog.querySelector('h2').textContent = '通过「' + subject + '」';
    const note = dialog.querySelector('textarea');
    note.oninput = () => note.setCustomValidity('');
    return openReviewDialog(dialog, () => {
        const text = note.value.trim();
        if (!text || text.length > maxNoteLength * 2 || [...text].length > maxNoteLength) {
            note.setCustomValidity(text ? `审核建议最多 ${maxNoteLength} 字` : '请填写给作者的建议');
            note.reportValidity();
            return;
        }
        return { approval_note: text };
    });
}

// 解除冷静期。冷静期只能在退回时设，点错了没法原样设回去，所以先问一句。
function askToLiftPause(username, scope) {
    const dialog = document.createElement('dialog');
    dialog.className = 'rejection-dialog approval-note-dialog';
    dialog.setAttribute('aria-labelledby', 'lift-pause-title');
    dialog.innerHTML = `<form method="dialog">
        <h2 id="lift-pause-title"></h2>
        <p></p>
        <footer><button type="button">取消</button><button type="submit" autofocus>确认解除</button></footer>
    </form>`;
    dialog.querySelector('h2').textContent = '解除「' + username + '」的' + (scope === 'upload' ? '投稿冷静期' : '补档申请暂停');
    dialog.querySelector('p').textContent = '解除后就能' + (scope === 'upload' ? '投稿' : '申请补档') + '，对方会收到消息。';
    return openReviewDialog(dialog, () => ({}));
}

function openReviewDialog(dialog, readDecision) {
    const form = dialog.querySelector('form');
    let decision = null;
    form.querySelector('button[type=button]').onclick = () => dialog.close();
    form.onsubmit = event => {
        event.preventDefault();
        const value = readDecision();
        if (!value) return;
        decision = value;
        dialog.close();
    };
    document.body.append(dialog);
    return new Promise(resolve => {
        dialog.addEventListener('close', () => { dialog.remove(); resolve(decision); }, { once: true });
        dialog.showModal();
    });
}

// UI 模板的退回：原因可以不写（服务端允许空），写了作者能看到。和角色卡用同一种对话框。
function askTemplateRejection(subject) {
    const dialog = document.createElement('dialog');
    dialog.className = 'rejection-dialog';
    dialog.setAttribute('aria-labelledby', 'template-rejection-title');
    dialog.innerHTML = `<form method="dialog">
        <h2 id="template-rejection-title"></h2>
        <label>退回原因<textarea name="reason" rows="3" maxlength="2000" autofocus placeholder="可以不写；写了作者能看到"></textarea></label>
        <footer><button type="button">取消</button><button type="submit">确认退回</button></footer>
    </form>`;
    dialog.querySelector('h2').textContent = '退回模板「' + subject + '」';
    return openReviewDialog(dialog, () => ({ reason: dialog.querySelector('textarea').value.trim() }));
}
