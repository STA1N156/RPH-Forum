// Shared by the plaza review queue and the admin card list.
function askForRejection(scope, subject) {
    const isCard = scope === 'card';
    const dialog = document.createElement('dialog');
    dialog.className = 'rejection-dialog';
    dialog.setAttribute('aria-labelledby', 'rejection-title');
    dialog.innerHTML = `<form method="dialog">
        <h2 id="rejection-title"></h2>
        <label>退回原因<textarea name="reason" rows="3" maxlength="500" required autofocus></textarea></label>
        <label class="rejection-toggle"><input type="checkbox" name="pause"><span></span></label>
        <label class="rejection-duration" hidden>暂停时长（小时）<input name="hours" type="number" min="1" step="1" value="12" required disabled></label>
        <footer><button type="button">取消</button><button type="submit">确认退回</button></footer>
    </form>`;
    const form = dialog.querySelector('form');
    const { reason, pause, hours } = form.elements;
    dialog.querySelector('h2').textContent = isCard ? '退回「' + subject + '」' : '退回 ' + subject + ' 的补档申请';
    dialog.querySelector('.rejection-toggle span').textContent = isCard ? '设置角色卡投稿冷静期（新卡发布、原卡修改和重提均暂停）' : '同时暂停作者再次申请补档';
    reason.placeholder = isCard ? '至少 10 个字，作者可见' : '请说明原因，作者可见';
    reason.oninput = () => reason.setCustomValidity('');
    pause.onchange = () => {
        hours.disabled = !pause.checked;
        hours.parentElement.hidden = !pause.checked;
    };
    let decision = null;
    form.querySelector('button[type=button]').onclick = () => dialog.close();
    form.onsubmit = event => {
        event.preventDefault();
        const text = reason.value.trim();
        if ([...text].length < (isCard ? 10 : 1)) {
            reason.setCustomValidity(isCard ? '拒绝原因至少写 10 个字' : '请填写退回原因');
            reason.reportValidity();
            return;
        }
        decision = { reason: text, pause_hours: pause.checked ? hours.valueAsNumber : 0 };
        dialog.close();
    };
    document.body.append(dialog);
    return new Promise(resolve => {
        dialog.addEventListener('close', () => { dialog.remove(); resolve(decision); }, { once: true });
        dialog.showModal();
    });
}
