const $ = (selector, root = document) => root.querySelector(selector);

const view = { data: null, dialogPlugin: null, dialogRules: [] };

const AVATARS = { 'bili-duty': 'B', 'tieba-duty': '贴', whale: '鲸', qq: 'Q', phone: '手' };
const PRESETS = [
  ['quiet', '安静'],
  ['normal', '正常'],
  ['active', '活跃']
];
const ACTION_LABELS = {
  pause: '打烊',
  resume: '营业',
  'plugin.disable': '停用插件',
  'plugin.enable': '开启插件',
  'rules.set': '改插件规则',
  'rules.global': '改全局节奏',
  'preset.apply': '切换节奏',
  'task.add': '加待办',
  'task.done': '完成待办',
  'task.reopen': '恢复待办',
  'task.remind': '到点提醒',
  'task.remind.skip': '跳过过期提醒'
};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove('show'), 2600);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function formatClock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hhmm;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
}

function formatDue(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBody(text) {
  const lines = String(text || '').split('\n');
  if (lines[0] && /^#\s+/.test(lines[0])) lines.shift();
  return lines
    .map((line) => {
      const t = line.trim();
      if (!t) return '';
      if (/^#{2,3}\s+/.test(t)) {
        return `<strong class="md-h">${esc(t.replace(/^#{2,3}\s+/, ''))}</strong>`;
      }
      if (/^[-*]\s+/.test(t)) {
        return `· ${esc(t.replace(/^[-*]\s+/, '')).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}`;
      }
      return esc(line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    })
    .join('\n');
}

function render(data) {
  view.data = data;

  $('#statusLine').textContent = data.statusLine;
  $('#subLine').textContent = data.subLine;

  const pill = $('#powerPill');
  pill.classList.toggle('paused', data.paused);
  $('#powerPillText').textContent = data.paused ? '已打烊' : '营业中';

  const btn = $('#powerBtn');
  btn.disabled = false;
  btn.classList.toggle('paused', data.paused);
  btn.textContent = data.paused ? '营业' : '打烊';

  renderBanners(data.conflicts);
  renderTimeline(data.today);
  renderPlugins(data.plugins, data.paused);
  renderPresets(data.preset);

  $('#quietStart').value = data.rules.quietStart;
  $('#quietEnd').value = data.rules.quietEnd;
  $('#maxInterrupts').value = data.rules.maxInterrupts;
  $('#maxOut').textContent = `${data.rules.maxInterrupts} 次`;

  renderTasks(data.tasks);
  renderAudit(data.audit);
}

function renderBanners(conflicts) {
  const box = $('#banners');
  if (!conflicts.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = conflicts
    .map(
      (c) => `<div class="banner">
        <div><strong>${esc(c.title)}</strong><p>${esc(c.detail)}</p></div>
        ${c.fix ? `<button type="button" data-fix="${esc(c.id)}">${esc(c.fix.label)}</button>` : ''}
      </div>`
    )
    .join('');
}

function renderTimeline(today) {
  const box = $('#timeline');
  const meta = $('#todayMeta');
  const items = today.items.length ? today.items : today.recent;

  if (!items.length) {
    meta.textContent = today.date;
    box.innerHTML = '<p class="empty">今天还没有日记或日报。等插件跑一轮，这里就会长出来。</p>';
    return;
  }

  meta.textContent = today.items.length ? `今天 ${today.items.length} 条` : '今天还没有记录，下面是最近的';
  box.innerHTML = items
    .map(
      (item) => `<article class="entry" data-kind="${esc(item.kind || 'report')}">
        <div class="entry-meta"><span class="badge">${esc(item.source)}</span><time>${esc(item.date)}</time></div>
        <h3>${esc(item.title)}</h3>
        <div class="entry-body">${formatBody(item.body)}</div>
        <button type="button" class="entry-toggle">展开</button>
      </article>`
    )
    .join('');
}

function renderPlugins(plugins, paused) {
  const box = $('#plugins');
  box.innerHTML = plugins
    .map((p) => {
      const canToggle = !!p.capabilities?.toggle;
      const canRules = !!p.capabilities?.rules;
      const metrics = (p.metrics || [])
        .map((m) => `<span class="metric">${esc(m.label)} · ${esc(m.value)}</span>`)
        .join('');
      const toggle = canToggle
        ? `<label class="switch" title="${paused ? '总闸打烊中，先营业' : p.enabled ? '点击停用' : '点击启用'}">
            <input type="checkbox" class="plugin-toggle" ${p.enabled ? 'checked' : ''} ${paused ? 'disabled' : ''} aria-label="启用 ${esc(p.name)}">
            <span class="track"></span>
          </label>`
        : '';
      return `<div class="plugin" data-id="${esc(p.id)}" data-kind="${esc(p.kind || 'content')}">
        <div class="avatar" aria-hidden="true">${esc(AVATARS[p.id] || (p.name || '?').slice(0, 1))}</div>
        <div class="plugin-main">
          <div class="plugin-top">
            <span class="plugin-name">${esc(p.name)}</span>
            <span class="status-dot ${esc(p.state || 'missing')}"></span>
            <span class="plugin-status">${esc(p.statusText)}</span>
          </div>
          ${p.detail ? `<div class="plugin-detail">${esc(p.detail)}</div>` : ''}
          ${metrics ? `<div class="metrics">${metrics}</div>` : ''}
        </div>
        <div class="plugin-actions">
          ${canRules ? '<button type="button" class="btn-small plugin-rules">规则</button>' : ''}
          ${toggle}
        </div>
      </div>`;
    })
    .join('');
}

function renderPresets(active) {
  $('#presets').innerHTML = PRESETS.map(
    ([key, label]) =>
      `<button type="button" data-preset="${key}" class="${active === key ? 'active' : ''}">${label}</button>`
  ).join('');
}

function renderTasks(tasks) {
  const list = $('#tasks');
  const openCount = tasks.filter((t) => t.status === 'open').length;
  const doneCount = tasks.length - openCount;
  $('#taskCount').textContent = doneCount ? `${openCount} 件待办 · ${doneCount} 件已完成` : `${openCount} 件待办`;

  if (!tasks.length) {
    list.innerHTML = '<li class="empty">还没有待办。上面记一件，或者直接跟它说也行。</li>';
    return;
  }

  const now = Date.now();
  list.innerHTML = tasks
    .map((t) => {
      const done = t.status === 'done';
      const overdue = !done && t.dueAt && new Date(t.dueAt).getTime() < now;
      return `<li class="task ${done ? 'done' : ''}" data-id="${esc(t.id)}">
        <button type="button" class="check" aria-label="${done ? '已完成，点一下恢复为待办' : '标记完成'}" title="${done ? '点一下恢复为待办' : '标记完成'}">✓</button>
        <span class="task-title">${esc(t.title)}</span>
        ${t.remindedAt && !done ? '<span class="task-remind">已提醒</span>' : ''}
        ${t.dueAt ? `<span class="task-due ${overdue ? 'overdue' : ''}">${esc(formatDue(t.dueAt))}</span>` : ''}
      </li>`;
    })
    .join('');
}

function renderAudit(rows) {
  const box = $('#audit');
  if (!rows.length) {
    box.innerHTML = '<li class="empty">还没有动作记录。</li>';
    return;
  }
  box.innerHTML = rows
    .map(
      (r) => `<li class="audit-item">
        <span class="audit-time">${esc(formatClock(r.ts))}</span>
        <span class="audit-action">${esc(ACTION_LABELS[r.action] || r.action)}</span>
        <span class="audit-detail">${esc(r.detail || r.target || '')}</span>
      </li>`
    )
    .join('');
}

async function refresh() {
  try {
    const data = await api('/api/state');
    render(data);
  } catch (error) {
    toast(`读取失败：${error.message}`);
  }
}

async function runSearch(query) {
  const box = $('#searchResults');
  const q = query.trim();
  if (!q) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = '<p class="empty">搜索中…</p>';
  try {
    const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`);
    if (!results.length) {
      box.innerHTML = `<p class="empty">没有找到「${esc(q)}」相关的记忆。</p>`;
      return;
    }
    box.innerHTML = results
      .map(
        (r) => `<div class="result">
          <div class="result-meta"><span class="badge">${esc(r.source)}</span><span class="muted small">${esc(String(r.date || '').slice(0, 10))}</span></div>
          <div class="result-title">${esc(r.title)}</div>
          <div class="result-snippet">${esc(r.snippet)}</div>
        </div>`
      )
      .join('');
  } catch (error) {
    box.innerHTML = `<p class="empty">${esc(error.message)}</p>`;
  }
}

function renderField(rule) {
  const risk = rule.risk ? '<span class="risk-tag">高风险</span>' : '';
  const help = rule.help ? `<div class="help">${esc(rule.help)}</div>` : '';
  const key = esc(rule.key);
  const type = esc(rule.type || 'text');

  if (rule.type === 'boolean') {
    return `<div class="field" data-key="${key}" data-type="boolean">
      <div class="field-head">
        <label>${esc(rule.label)}</label>
        <div style="display:flex;align-items:center;gap:8px">${risk}
          <label class="switch"><input type="checkbox" data-role="value" aria-label="${esc(rule.label)}" ${rule.value ? 'checked' : ''}><span class="track"></span></label>
        </div>
      </div>
      ${help}
    </div>`;
  }

  if (rule.type === 'select') {
    const options = (rule.options || [])
      .map(([value, label]) => `<option value="${esc(value)}" ${String(value) === String(rule.value) ? 'selected' : ''}>${esc(label)}</option>`)
      .join('');
    return `<div class="field" data-key="${key}" data-type="select">
      <div class="field-head"><label>${esc(rule.label)}</label>${risk}</div>
      <select data-role="value" aria-label="${esc(rule.label)}">${options}</select>
      ${help}
    </div>`;
  }

  if (rule.type === 'list') {
    return `<div class="field" data-key="${key}" data-type="list">
      <div class="field-head"><label>${esc(rule.label)}</label>${risk}</div>
      <textarea data-role="value" aria-label="${esc(rule.label)}">${esc((rule.value || []).join('\n'))}</textarea>
      ${help}
    </div>`;
  }

  const inputType = rule.type === 'number' ? 'number' : rule.type === 'time' ? 'time' : 'text';
  const limits = rule.type === 'number' ? `min="${rule.min ?? ''}" max="${rule.max ?? ''}"` : '';
  return `<div class="field" data-key="${key}" data-type="${type}">
    <div class="field-head"><label>${esc(rule.label)}</label>${risk}</div>
    <input type="${inputType}" data-role="value" aria-label="${esc(rule.label)}" value="${esc(rule.value ?? '')}" ${limits}>
    ${help}
  </div>`;
}

async function openRules(id) {
  const plugin = view.data?.plugins.find((p) => p.id === id);
  const { rules } = await api(`/api/plugins/${encodeURIComponent(id)}/rules`);
  view.dialogPlugin = id;
  view.dialogRules = rules;
  $('#dialogTitle').textContent = plugin ? `${plugin.name} · 规则` : id;
  $('#dialogNote').textContent = '保存前会自动备份原配置';
  $('#rulesFields').innerHTML = rules.map(renderField).join('');
  const dialog = $('#rulesDialog');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function closeRulesDialog() {
  const dialog = $('#rulesDialog');
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

async function applyFix(fix) {
  if (fix.type === 'rules') {
    const res = await api(`/api/plugins/${encodeURIComponent(fix.plugin)}/rules`, {
      method: 'PATCH',
      body: JSON.stringify({ patch: fix.patch })
    });
    toast(res.note || '已处理');
  } else if (fix.type === 'toggle') {
    const res = await api(`/api/plugins/${encodeURIComponent(fix.plugin)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled: fix.enabled })
    });
    toast(res.note || '已处理');
  }
  await refresh();
}

function init() {
  $('#powerBtn').addEventListener('click', async () => {
    if (!view.data) return;
    const action = view.data.paused ? 'resume' : 'pause';
    const btn = $('#powerBtn');
    btn.disabled = true;
    try {
      const res = await api('/api/power', { method: 'POST', body: JSON.stringify({ action }) });
      if (res.ok === false) {
        toast(res.error || '恢复失败，可再点一次重试');
        if (res.state) render(res.state);
        return;
      }
      toast(action === 'pause' ? '已打烊：主动行为已停，聊天照常' : '已营业：按记录恢复各插件');
      render(res.state);
    } catch (error) {
      toast(error.message);
      btn.disabled = false;
      refresh();
    }
  });

  $('#banners').addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-fix]');
    if (!btn) return;
    const conflict = view.data?.conflicts?.find((c) => c.id === btn.dataset.fix);
    if (!conflict?.fix) return;
    btn.disabled = true;
    try {
      await applyFix(conflict.fix);
    } catch (error) {
      toast(error.message);
      btn.disabled = false;
    }
  });

  $('#timeline').addEventListener('click', (event) => {
    if (!event.target.closest('.entry-toggle') && !event.target.closest('.entry-body')) return;
    const entry = event.target.closest('.entry');
    if (!entry) return;
    entry.classList.toggle('open');
    const btn = entry.querySelector('.entry-toggle');
    if (btn) btn.textContent = entry.classList.contains('open') ? '收起' : '展开';
  });

  $('#plugins').addEventListener('change', async (event) => {
    const input = event.target.closest('.plugin-toggle');
    if (!input) return;
    const id = input.closest('.plugin')?.dataset.id;
    const enabled = input.checked;
    input.disabled = true;
    try {
      const res = await api(`/api/plugins/${encodeURIComponent(id)}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ enabled })
      });
      toast(res.note || (enabled ? '已开启' : '已停用'));
      await refresh();
    } catch (error) {
      input.checked = !enabled;
      input.disabled = false;
      toast(error.message);
    }
  });

  $('#plugins').addEventListener('click', (event) => {
    const btn = event.target.closest('.plugin-rules');
    if (!btn) return;
    const id = btn.closest('.plugin')?.dataset.id;
    openRules(id).catch((error) => toast(error.message));
  });

  $('#presets').addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-preset]');
    if (!btn) return;
    try {
      const result = await api('/api/rules', { method: 'POST', body: JSON.stringify({ preset: btn.dataset.preset }) });
      toast(result.note || '已切换节奏');
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });

  for (const id of ['#quietStart', '#quietEnd']) {
    $(id).addEventListener('change', async () => {
      try {
        await api('/api/rules', {
          method: 'POST',
          body: JSON.stringify({ quietStart: $('#quietStart').value, quietEnd: $('#quietEnd').value })
        });
        toast('安静时段已更新');
        await refresh();
      } catch (error) {
        toast(error.message);
      }
    });
  }

  $('#maxInterrupts').addEventListener('input', (event) => {
    $('#maxOut').textContent = `${event.target.value} 次`;
  });

  $('#maxInterrupts').addEventListener('change', async (event) => {
    try {
      await api('/api/rules', { method: 'POST', body: JSON.stringify({ maxInterrupts: Number(event.target.value) }) });
      toast('打扰预算已更新');
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });

  $('#searchForm').addEventListener('submit', (event) => {
    event.preventDefault();
    runSearch($('#searchInput').value);
  });

  $('#taskForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = $('#taskInput').value.trim();
    if (!title) return;
    const dueAt = $('#taskDue').value || null;
    try {
      await api('/api/tasks', { method: 'POST', body: JSON.stringify({ title, dueAt }) });
      $('#taskInput').value = '';
      $('#taskDue').value = '';
      toast('已记下');
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });

  $('#tasks').addEventListener('click', async (event) => {
    const btn = event.target.closest('.check');
    if (!btn) return;
    const item = btn.closest('.task');
    const id = item?.dataset.id;
    const wasDone = item?.classList.contains('done');
    try {
      await api(`/api/tasks/${encodeURIComponent(id)}/${wasDone ? 'reopen' : 'done'}`, { method: 'POST', body: '{}' });
      toast(wasDone ? '已恢复为待办' : '完成一件（再点 ✓ 可恢复）');
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });

  $('#rulesForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = view.dialogPlugin;
    if (!id) return;

    const patch = {};
    const risky = [];
    for (const wrap of document.querySelectorAll('#rulesFields .field')) {
      const key = wrap.dataset.key;
      const type = wrap.dataset.type;
      const rule = view.dialogRules.find((r) => r.key === key);
      const input = wrap.querySelector('[data-role="value"]');
      if (!rule || !input) continue;

      let value;
      if (type === 'boolean') value = input.checked;
      else if (type === 'number') {
        if (String(input.value).trim() === '') continue;
        const n = Number(input.value);
        if (!Number.isFinite(n)) continue;
        value = n;
      } else if (type === 'list') value = input.value.split('\n').map((s) => s.trim()).filter(Boolean);
      else value = input.value;

      if (rule.risk && value === true && rule.value !== true) risky.push(rule.label);
      patch[key] = value;
    }

    if (risky.length && !window.confirm(`确认开启高风险项：${risky.join('、')}？`)) return;

    try {
      const res = await api(`/api/plugins/${encodeURIComponent(id)}/rules`, {
        method: 'PATCH',
        body: JSON.stringify({ patch })
      });
      toast(res.note || '已保存');
      closeRulesDialog();
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });

  $('#dialogClose').addEventListener('click', closeRulesDialog);
  $('#dialogCancel').addEventListener('click', closeRulesDialog);

  refresh();
  setInterval(() => {
    if (!document.hidden) refresh();
  }, 20000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
}

init();
