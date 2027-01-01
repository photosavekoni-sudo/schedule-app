/* Offline-first schedule app with optional Google Apps Script sync. */
(() => {
  'use strict';

  const STORAGE_KEY = 'schedule.entries.v1';
  const SETTINGS_KEY = 'schedule.settings.v1';
  const OUTBOX_KEY = 'schedule.outbox.v1';
  const META_KEY = 'schedule.meta.v1';
  const AUTHOR_COLOR_PREFIX = 'authorcolor_';

  const TYPE_CONFIG = {
    training: { label: 'Тренировка', color: '#1f6feb' },
    event: { label: 'Мероприятие', color: '#8a3ffc' },
    task: { label: 'Задача', color: '#d92d20' },
    photoshoot: { label: 'Фотосессия', color: '#0d9488' },
    walk: { label: 'Прогулка', color: '#ca8a04' },
  };

  const $ = (id) => document.getElementById(id);
  const form = $('entryForm');
  const entryId = $('entryId');
  const dateInput = $('dateInput');
  const timeInput = $('timeInput');
  const infoInput = $('infoInput');
  const colorInput = $('colorInput');
  const saveBtn = $('saveBtn');
  const cancelEditBtn = $('cancelEditBtn');
  const resetColorBtn = $('resetColorBtn');
  const scheduleList = $('scheduleList');
  const emptyTemplate = $('emptyTemplate');
  const searchInput = $('searchInput');
  const searchToggle = $('searchToggle');
  const searchBar = $('searchBar');
  const searchClose = $('searchClose');
  const netStatus = $('netStatus');
  const syncStatus = $('syncStatus');
  const syncBtn = $('syncBtn');
  const toastEl = $('toast');
  const authorInput = $('authorInput');
  const authorColorInput = $('authorColorInput');
  const authorColorOnce = $('authorColorOnce');
  const themeToggle = $('themeToggle');
  const viewToggle = $('viewToggle');
  const authorList = $('authorList');
  const panelSchedule = $('panelSchedule');
  const panelEntry = $('panelEntry');
  const tabButtons = Array.from(document.querySelectorAll('.tab-btn'));
  const todayBtn = $('todayBtn');

  const API_URL = 'https://script.google.com/macros/s/AKfycbyx04sF3QiaBgEQ0x-XPgyI5IbFS01EAUVCBvOqxcxxXwoW6cRZorzs9A_WG2puOhUg/exec';

  let entries = loadJSON(STORAGE_KEY, []);
  let outbox = loadJSON(OUTBOX_KEY, []);
  let settings = loadJSON(SETTINGS_KEY, { deviceName: '', authorColor: '#94a3b8', authorColors: {} });
  let dayMeta = loadJSON('schedule.daymeta.v1', {});
  let meta = loadJSON(META_KEY, { lastSyncAt: '' });
  let syncing = false;
  let toastTimer;
  let actionDialogState = null;
  let editScope = 'single'; // 'single' = only this entry, 'future' = this and all subsequent in series
  const SCROLL_KEY = 'schedule.scroll.v1';
  let restoredInitialScroll = false;
  const WORK_START = 9;
  const WORK_END = 21;
  const AUTO_OCCURRENCES_AHEAD = 4;
  let activeTab = 'schedule';
  
  const actionDialog = document.getElementById('actionDialog');
  const actionDialogForm = document.getElementById('actionDialogForm');
  const actionDialogTitle = document.getElementById('actionDialogTitle');
  const actionDialogDesc = document.getElementById('actionDialogDesc');
  const actionDialogClose = document.getElementById('actionDialogClose');
  const actionDialogCancel = document.getElementById('actionDialogCancel');
  const actionDialogSubmit = document.getElementById('actionDialogSubmit');
  const actionScopeWrap = document.getElementById('actionScopeWrap');
  const actionDateWrap = document.getElementById('actionDateWrap');
  const actionRepeatWrap = document.getElementById('actionRepeatWrap');
  const actionCommentWrap = document.getElementById('actionCommentWrap');
  const actionDateInput = document.getElementById('actionDateInput');
  const actionTimeInput = document.getElementById('actionTimeInput');
  const actionRepeatInput = document.getElementById('actionRepeatInput');
  const actionRepeatUnitInput = document.getElementById('actionRepeatUnitInput');
  const actionCommentInput = document.getElementById('actionCommentInput');

  init();

  function init() {
    normalizeState();
    applyTheme(settings.theme);
    applyViewMode();
    bindEvents();
    initSnow();
    setDefaultDateTime();
    if (settings.deviceName) authorInput.value = settings.deviceName;
    authorColorInput.value = normalizeColor(settings.authorColor) || '#94a3b8';
    refreshAuthorDatalist();
    setActiveTab('schedule', { skipScroll: true });
    updateNetStatus();
    render();
    updateSyncStatus();
    registerServiceWorker();
    window.addEventListener('online', () => { updateNetStatus(); refreshAfterSync(); });
    window.addEventListener('offline', updateNetStatus);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshAfterSync();
    });
    window.addEventListener('pageshow', () => refreshAfterSync());
    window.addEventListener('focus', () => refreshAfterSync());
    refreshAfterSync();
  }

  // Pull fresh data BEFORE generating new occurrences. Generating from a stale
  // local snapshot (before the first pull of a session, or in a background tab
  // that missed another device's pushes) created duplicate occurrences.
  // Only generate after a SUCCESSFUL sync: if the pull failed, the local state
  // may miss other devices' entries and generation would duplicate them.
  function refreshAfterSync() {
    if (!navigator.onLine) { ensureAutoRecurrences(); render(); return; }
    syncNow({ silent: true }).then((ok) => { if (ok) { ensureAutoRecurrences(); render(); } });
  }
  function bindEvents() {
    tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        if (target === 'schedule' && activeTab === 'schedule') { scrollToToday(true); return; }
        setActiveTab(target);
      });
    });
    todayBtn.addEventListener('click', () => scrollToToday(true));
    form.addEventListener('submit', onSubmit);
    cancelEditBtn.addEventListener('click', resetForm);
    resetColorBtn.addEventListener('click', () => { colorInput.value = defaultColorFor(getSelectedType()); });
    document.querySelectorAll('input[name="type"]').forEach((input) => {
      input.addEventListener('change', () => {
        colorInput.value = defaultColorFor(getSelectedType());
      });
    });
    searchInput.addEventListener('input', render);
    searchToggle.addEventListener('click', toggleSearch);
    searchClose.addEventListener('click', closeSearch);
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
    });
    authorInput.addEventListener('input', () => { if (!(authorColorOnce && authorColorOnce.checked)) syncAuthorColorFromName(); });
    authorInput.addEventListener('change', () => {
      settings.deviceName = authorInput.value.trim();
      if (authorColorOnce && authorColorOnce.checked) { persist(); refreshAuthorDatalist(); render(); return; }
      settings.authorColor = normalizeColor(authorColorInput.value) || '#94a3b8';
      rememberAuthor(settings.deviceName, settings.authorColor);
      saveAuthorColor(settings.deviceName, settings.authorColor, { sync: true });
      persist();
      refreshAuthorDatalist();
      render();
    });
    authorColorInput.addEventListener('input', () => {
      // When 'only this entry' is checked, don't touch global author color mapping.
      if (authorColorOnce && authorColorOnce.checked) return;
      const c = normalizeColor(authorColorInput.value) || '#94a3b8';
      settings.authorColor = c;
      // preview only; actual mapping is saved on change/submit
      render();
    });
    authorColorInput.addEventListener('change', () => {
      if (authorColorOnce && authorColorOnce.checked) return;
      const c = normalizeColor(authorColorInput.value) || '#94a3b8';
      settings.authorColor = c;
      rememberAuthor(authorInput.value.trim(), c);
      saveAuthorColor(authorInput.value.trim(), c, { sync: true });
      persist();
      refreshAuthorDatalist();
      render();
    });
    if (authorColorOnce) {
      authorColorOnce.addEventListener('change', () => {
        const name = authorInput.value.trim();
        if (!authorColorOnce.checked) {
          // switched back to global mode: show the name's global color again;
          // never write the one-off color into the global mapping.
          const globalC = normalizeColor((settings.authorColors||{})[name]) || normalizeColor(settings.authorColor) || '#94a3b8';
          authorColorInput.value = globalC;
          settings.authorColor = globalC;
          persist();
          refreshAuthorDatalist();
          render();
        }
        // when checked: no global changes; the picker color applies on save as a one-off.
      });
    }

    syncBtn.addEventListener('click', () => syncNow());
    if (viewToggle) {
      viewToggle.addEventListener('click', () => {
        settings.viewMode = settings.viewMode === 'minimal' ? '' : 'minimal';
        persist();
        applyViewMode();
        render();
      });
    }
    if (themeToggle) {
      themeToggle.addEventListener('click', () => {
        const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
        const next = cur === 'dark' ? 'light' : 'dark';
        settings.theme = next;
        persist();
        applyTheme(next);
      });
    }
    actionDialogClose.addEventListener('click', closeActionDialog);
    actionDialogCancel.addEventListener('click', closeActionDialog);
    actionDialog.addEventListener('click', (e) => { if (e.target === actionDialog) closeActionDialog(); });
    actionDialogForm.addEventListener('submit', onActionDialogSubmit);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && actionDialogState) closeActionDialog(); });
    scheduleList.addEventListener('click', onScheduleClick);
    scheduleList.addEventListener('scroll', saveScheduleScroll, { passive: true });
    scheduleList.addEventListener('change', (e) => { const sel = e.target.closest('[data-day-filter]'); if (sel) { setDayMeta(sel.dataset.dayFilter, { filterAuthor: sel.value }); render(); } });
  }

  function toggleSearch() {
    if (searchBar.classList.contains('hidden')) openSearch();
    else closeSearch();
  }
  function openSearch() {
    searchBar.classList.remove('hidden');
    searchToggle.classList.add('is-active');
    searchToggle.setAttribute('aria-expanded', 'true');
    searchInput.focus();
  }
  function closeSearch() {
    searchBar.classList.add('hidden');
    searchToggle.classList.remove('is-active');
    searchToggle.setAttribute('aria-expanded', 'false');
    if (searchInput.value) { searchInput.value = ''; render(); }
    searchToggle.focus({ preventScroll: true });
  }

  function normalizeState() {
    if (!Array.isArray(entries)) entries = [];
    if (!Array.isArray(outbox)) outbox = [];
    if (!settings || typeof settings !== 'object') settings = {};
    if (typeof settings.deviceName !== 'string') settings.deviceName = '';
    if (typeof settings.authorColor !== 'string') settings.authorColor = '#94a3b8';
    if (!settings.authorColors || typeof settings.authorColors !== 'object') settings.authorColors = {};
    if (settings.theme !== 'dark' && settings.theme !== 'light') settings.theme = '';
    if (settings.viewMode !== 'minimal') settings.viewMode = '';
    if (!meta || typeof meta !== 'object') meta = { lastSyncAt: '' };
    if (!dayMeta || typeof dayMeta !== 'object') dayMeta = {};
    entries = entries.filter(isValidEntry).map(normalizeEntry);
    outbox = outbox.filter((op) => op && typeof op.id === 'string' && op.entry);
    dedupeEntries();
    applyAuthorColorsFromEntries();
    persist();
  }

  function isDayCommentEntry(e) { return String(e && e.id || '').startsWith('daycomment_'); }
  function isAuthorColorEntry(e) { return String(e && e.id || '').startsWith(AUTHOR_COLOR_PREFIX); }
  function isEntryBorderEntry(e) { return String(e && e.id || '').startsWith('entryborder_'); }
  function isSeriesStopEntry(e) { return String(e && e.id || '').startsWith('seriesstop_'); }
  function isMetaEntry(e) { return isDayCommentEntry(e) || isAuthorColorEntry(e) || isEntryBorderEntry(e) || isSeriesStopEntry(e); }
  function seriesStopId(seriesId) { return 'seriesstop_' + encodeURIComponent(String(seriesId || '')); }
  function isSeriesStopped(seriesId) { return entries.some((e) => e.id === seriesStopId(seriesId) && !e.deleted); }
  // Marker that says: the user cancelled/removed the tail of this series on
  // purpose — auto-generation must not bring the occurrences back.
  function setSeriesStopped(seriesId, stopped) {
    const id = seriesStopId(seriesId);
    const now = new Date().toISOString();
    const existing = entries.find((e) => e.id === id);
    if (stopped) {
      if (existing && !existing.deleted) return;
      const rec = normalizeEntry({ id, date: '', time: '00:00', info: '1', type: 'task', color: '#94a3b8', updatedAt: now, deleted: false, sourceDevice: '', syncStatus: 'pending', lastError: '', status: 'active', seriesId: '', recurrence: '', repeatTotal: '', repeatRemaining: '', movedToId: '' });
      if (existing) Object.assign(existing, rec); else entries.push(rec);
      enqueue({ op: 'upsert', id, entry: exportEntry(rec), updatedAt: now });
    } else if (existing && !existing.deleted) {
      touch(existing, now, { deleted: true });
    }
  }
  function entryBorderEntryId(entryId) { return 'entryborder_' + encodeURIComponent(String(entryId || '')); }
  function getEntryBorderOverride(entryId) {
    const id = entryBorderEntryId(entryId);
    let best = null;
    for (const e of entries) {
      if (e.id !== id || e.deleted) continue;
      if (!best || String(e.updatedAt || '') >= String(best.updatedAt || '')) best = e;
    }
    return best ? (normalizeColor(best.info) || normalizeColor(best.color) || '') : '';
  }
  function setEntryBorderOverride(entryId, color) {
    const targetId = entryBorderEntryId(entryId);
    const c = normalizeColor(color);
    const existing = entries.find(e => e.id === targetId);
    const now = new Date().toISOString();
    if (!c) {
      if (existing && !existing.deleted) {
        touch(existing, now, { deleted: true, syncStatus: 'pending', lastError: '' });
        enqueue({ op: 'upsert', id: existing.id, entry: exportEntry(existing), updatedAt: now });
      }
      return;
    }
    const rec = normalizeEntry({
      id: targetId, date: '', time: '00:00', info: c, type: 'task', color: c, updatedAt: now,
      deleted: false, sourceDevice: String(settings.deviceName || '').trim(), syncStatus: 'pending', lastError: '',
      status: 'active', seriesId: '', recurrence: '', repeatTotal: '', repeatRemaining: '', movedToId: '',
    });
    if (existing) Object.assign(existing, rec); else entries.push(rec);
    enqueue({ op: 'upsert', id: rec.id, entry: exportEntry(rec), updatedAt: now });
  }
  function isValidEntry(e) {
    return e && typeof e === 'object' && typeof e.id === 'string' && typeof e.date === 'string' && (typeof e.time === 'string' || isDayCommentEntry(e));
  }

  function normalizeEntry(e) {
    const type = TYPE_CONFIG[e.type] ? e.type : 'training';
    const status = ['active','cancelled','moved'].includes(e.status) ? e.status : 'active';
    const rt = parseInt(e.repeatTotal, 10);
    const rr = parseInt(e.repeatRemaining, 10);
    return {
      id: String(e.id),
      date: String(e.date || ''),
      time: String(e.time || ''),
      info: String(e.info || '').trim(),
      type,
      color: normalizeColor(e.color) || TYPE_CONFIG[type].color,
      updatedAt: String(e.updatedAt || new Date().toISOString()),
      deleted: Boolean(e.deleted),
      sourceDevice: String(e.sourceDevice || ''),
      syncStatus: e.syncStatus === 'error' ? 'error' : (e.syncStatus === 'pending' ? 'pending' : 'synced'),
      lastError: String(e.lastError || ''),
      status,
      seriesId: String(e.seriesId || ''),
      recurrence: ["daily","weekly","monthly"].includes(e.recurrence) ? e.recurrence : "",
      repeatTotal: Number.isFinite(rt) && rt >= 0 ? rt : "",
      repeatRemaining: Number.isFinite(rr) && rr >= 0 ? rr : "",
      movedToId: String(e.movedToId || ""),
    };
  }

  function dedupeEntries() {
    const map = new Map();
    for (const e of entries) {
      const prev = map.get(e.id);
      if (!prev || e.updatedAt >= prev.updatedAt) map.set(e.id, e);
    }
    entries = Array.from(map.values());
  }

  function onSubmit(ev) {
    ev.preventDefault();
    const date = dateInput.value;
    const time = timeInput.value;
    const info = infoInput.value.trim();
    const type = getSelectedType();
    const color = normalizeColor(colorInput.value) || defaultColorFor(type);

    if (!date || !time || !info) {
      showToast('Заполните дату, время и информацию.');
      return;
    }

    const now = new Date().toISOString();
    const existingId = entryId.value;
    settings.deviceName = authorInput.value.trim();
    const pickedAuthorColor = normalizeColor(authorColorInput.value) || '#94a3b8';
    const applyOnce = Boolean(authorColorOnce && authorColorOnce.checked);
    if (!applyOnce) {
      settings.authorColor = pickedAuthorColor;
      rememberAuthor(settings.deviceName, pickedAuthorColor);
      saveAuthorColor(settings.deviceName, pickedAuthorColor);
    }
    refreshAuthorDatalist();
    const device = (settings.deviceName || '').trim();
    let savedId = existingId;

    if (existingId) {
      const idx = entries.findIndex((e) => e.id === existingId);
      if (idx === -1) { showToast('Запись не найдена.'); resetForm(); return; }
      const original = entries[idx];
      // For "this and all subsequent": collect the rest of the series by the
      // ORIGINAL date/time so a changed date doesn't shift the boundary.
      const seriesRest = (editScope === 'future' && isSeriesEntry(original))
        ? futureSeriesEntries(original, true).filter((t) => t.id !== original.id)
        : [];
      const next = normalizeEntry({ ...original, date, time, info, type, color, updatedAt: now, deleted: false, sourceDevice: device, syncStatus: 'pending', lastError: '' });
      entries[idx] = next;
      enqueue({ op: 'upsert', id: next.id, entry: exportEntry(next), updatedAt: now });
      for (const t of seriesRest) touch(t, now, { time, info, type, color });
      savedId = next.id;
      showToast(seriesRest.length ? 'Изменения применены ко всем последующим записям.' : 'Запись обновлена.');
    } else {
      const next = normalizeEntry({ id: makeId(), date, time, info, type, color, updatedAt: now, deleted: false, sourceDevice: device, syncStatus: 'pending', lastError: '' });
      entries.push(next);
      enqueue({ op: 'upsert', id: next.id, entry: exportEntry(next), updatedAt: now });
      savedId = next.id;
      showToast(navigator.onLine ? 'Запись сохранена и отправляется.' : 'Запись сохранена на устройстве.')
    }

    if (applyOnce) setEntryBorderOverride(savedId, pickedAuthorColor);
    else setEntryBorderOverride(savedId, '');

    persist();
    resetForm({ keepDate: true, silent: true });
    render();
    setActiveTab('schedule', { skipScroll: true });
    requestAnimationFrame(() => highlightEntry(savedId));
    syncNow({ silent: true });
  }

  function onScheduleClick(ev) {
    const toggleBtn = ev.target.closest("[data-role='toggle']");
    if (toggleBtn) {
      const row = toggleBtn.closest(".entry-row");
      if (row) row.classList.toggle("actions-open");
      return;
    }
    const commentBtn = ev.target.closest('button[data-day-comment]');
    if (commentBtn) {
      openActionDialog('dayComment', { date: commentBtn.dataset.dayComment });
      return;
    }
    const btn = ev.target.closest("button[data-action]");
    if (!btn) return;
    const id = btn.getAttribute("data-id");
    const action = btn.getAttribute("data-action");
    const entry = entries.find((e) => e.id === id && !e.deleted);
    if (!entry) return;

    if (action === "edit") {
      if (isSeriesEntry(entry) && futureSeriesEntries(entry, false).length > 0) {
        openActionDialog("editScope", entry);
        return;
      }
      startEntryEdit(entry, "single");
      return;
    }

    if (action === "delete") {
      if (isSeriesEntry(entry) && futureSeriesEntries(entry, false).length > 0) {
        openActionDialog("delete", entry);
        return;
      }
      const label = entry.info.length > 40 ? entry.info.slice(0, 40) + "…" : entry.info;
      if (!confirm(`Удалить запись "${label}"?`)) return;
      applyStatusChange(entry, "deleted", { now: new Date().toISOString(), scope: "single" });
      showToast("Запись удалена.");
      if (entryId.value === id) resetForm();
      return;
    }

    if (action === "cancel" || action === "move" || action === "repeat") {
      openActionDialog(action, entry);
    }
  }

  function isSeriesEntry(entry) {
    return Boolean(entry.recurrence || entry.seriesId);
  }

  function startEntryEdit(entry, scope) {
    editScope = scope === "future" ? "future" : "single";
    entryId.value = entry.id;
    dateInput.value = entry.date;
    timeInput.value = entry.time;
    infoInput.value = entry.info;
    setSelectedType(entry.type);
    colorInput.value = normalizeColor(entry.color) || defaultColorFor(entry.type);
    const override = getEntryBorderOverride(entry.id);
    if (override) {
      authorColorInput.value = override;
      if (authorColorOnce) authorColorOnce.checked = true;
    } else {
      syncAuthorColorFromName();
      if (authorColorOnce) authorColorOnce.checked = false;
    }
    cancelEditBtn.classList.remove("hidden");
    saveBtn.textContent = "Сохранить изменения";
    $("formTitle").textContent = "Редактировать запись";
    setActiveTab('entry', { focusForm: true });
  }

  function openActionDialog(action, entry) {
    actionDialogState = { action, id: entry?.id || '', date: entry?.date || '' };
    actionDialogForm.reset();
    actionScopeWrap.classList.toggle("hidden", action === "dayComment" || !isSeriesEntry(entry));
    actionDateWrap.classList.add("hidden");
    actionRepeatWrap.classList.add("hidden");
    if (actionCommentWrap) actionCommentWrap.classList.add("hidden");
    actionDialogSubmit.textContent = "Ок";
    const scopeSingle = actionDialogForm.querySelector('input[name="actionScope"][value="single"]');
    if (scopeSingle) scopeSingle.checked = true;

    if (action === "cancel") {
      actionDialogTitle.textContent = "Отмена";
      actionDialogDesc.textContent = "Пометить запись как отменённую.";
      actionDialogSubmit.textContent = entry.status === "cancelled" ? "Восстановить" : "Отменить";
    } else if (action === "move") {
      actionDialogTitle.textContent = "Перенос";
      actionDialogDesc.textContent = "Новая дата и время.";
      actionDateWrap.classList.remove("hidden");
      actionDateInput.value = entry.date;
      actionTimeInput.value = entry.time;
      actionDialogSubmit.textContent = "Перенести";
    } else if (action === "repeat") {
      actionDialogTitle.textContent = "Повторение";
      actionDialogDesc.textContent = "Период и количество.";
      actionRepeatWrap.classList.remove("hidden");
      actionRepeatUnitInput.value = entry.recurrence || "weekly";
      actionRepeatInput.value = entry.repeatTotal === "" || entry.repeatTotal == null ? "" : String(entry.repeatTotal);
      actionDialogSubmit.textContent = "Сохранить";
    } else if (action === "dayComment") {
      actionDialogTitle.textContent = "Комментарий ко дню";
      actionDialogDesc.textContent = "Комментарий будет виден на всех устройствах.";
      if (actionCommentWrap) actionCommentWrap.classList.remove("hidden");
      actionCommentInput.value = getDayMeta(entry.date).comment || "";
      actionDialogSubmit.textContent = "Сохранить";
    } else if (action === "editScope") {
      actionDialogTitle.textContent = "Редактирование";
      actionDialogDesc.textContent = "Редактировать только эту запись или все последующие?";
      actionDialogSubmit.textContent = "Продолжить";
    } else if (action === "delete") {
      actionDialogTitle.textContent = "Удаление";
      actionDialogDesc.textContent = "Удалить только эту запись или эту и все последующие?";
      actionDialogSubmit.textContent = "Удалить";
    }

    actionDialog.classList.remove("hidden");
    let focusEl = action === "move" ? actionDateInput : action === "repeat" ? actionRepeatInput : action === "dayComment" ? actionCommentInput : actionDialogSubmit;
    setTimeout(() => focusEl && focusEl.focus(), 0);
  }
  function closeActionDialog() {
    actionDialogState = null;
    actionDialog.classList.add("hidden");
    actionDialogForm.reset();
  }

  function getDialogScope() {
    const checked = actionDialogForm.querySelector('input[name="actionScope"]:checked');
    return checked ? checked.value : "single";
  }

  async function onActionDialogSubmit(ev) {
    ev.preventDefault();
    if (!actionDialogState) return;
    const { action, id, date } = actionDialogState;
    if (action === "dayComment") {
      if (date) { setDayMeta(date, { comment: String(actionCommentInput.value || "").trim() }); render(); showToast("Комментарий сохранён."); }
      closeActionDialog();
      return;
    }
    const entry = entries.find((e) => e.id === id && !e.deleted);
    if (!entry) { closeActionDialog(); return; }

    if (action === "editScope") {
      const scope = getDialogScope();
      closeActionDialog();
      startEntryEdit(entry, scope);
      return;
    }

    const scope = isSeriesEntry(entry) ? getDialogScope() : "single";
    const now = new Date().toISOString();

    if (action === "delete") {
      applyStatusChange(entry, "deleted", { now, scope });
      showToast(scope === "future" ? "Запись и все последующие удалены." : "Запись удалена.");
      if (entryId.value === id) resetForm();
      closeActionDialog();
      return;
    }

    if (action === "cancel") {
      const nextStatus = entry.status === "cancelled" ? "active" : "cancelled";
      applyStatusChange(entry, nextStatus, { now, scope });
      showToast(nextStatus === "active"
        ? (scope === "future" ? "Отмена снята с записи и последующих." : "Отмена снята с записи.")
        : (scope === "future" ? "Запись и последующие отменены." : "Запись отменена."));
      actionDialogState = null; actionDialog.classList.add("hidden");
      return;
    }

    if (action === "move") {
      const nextDate = actionDateInput.value;
      const nextTime = actionTimeInput.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate) || !/^\d{2}:\d{2}$/.test(nextTime)) { showToast("Укажите дату и время."); return; }
      actionDialog.classList.add("hidden");
      actionDialogState = null;
      moveEntry(entry, nextDate, nextTime, { now, scope });
      showToast(scope === "future" ? "Запись и последующие перенесены." : "Запись перенесена.");
      return;
    }

    if (action === "repeat") {
      const raw = actionRepeatInput.value.trim();
      const count = raw === "" ? "" : parseInt(raw, 10);
      if (count !== "" && (!Number.isFinite(count) || count < 0)) { showToast("Введите число 0 или больше."); return; }
      const recurrence = actionRepeatUnitInput.value || "weekly";
      const applyRepeat = () => {
        // Re-find after the pull: the merge replaces entry objects, and the
        // fresh snapshot contains occurrences created by other devices.
        const fresh = entries.find((x) => x.id === id && !x.deleted);
        if (!fresh) { closeActionDialog(); return; }
        setupRecurrence(fresh, { count, now: new Date().toISOString(), recurrence });
        showToast("Повторение настроено.");
        closeActionDialog();
      };
      // Repeat only from fresh data: a stale local snapshot made the "has
      // occurrence" check miss entries another device already created (duplicates).
      if (navigator.onLine) {
        syncNow({ silent: true }).then((ok) => {
          if (ok) applyRepeat();
          else showToast("Не удалось синхронизироваться — повторение не создано. Попробуйте ещё раз.");
        });
      } else {
        applyRepeat();
      }
      return;
    }
  }

  function touch(entry, now, patch) {
    Object.assign(entry, patch, { updatedAt: now, syncStatus: 'pending', lastError: '' });
    enqueue({ op: 'upsert', id: entry.id, entry: exportEntry(entry), updatedAt: now });
  }

  function futureSeriesEntries(entry, includeSelf) {
    if (!entry.seriesId) return includeSelf ? [entry] : [];
    const key = entry.date + 'T' + entry.time;
    return entries
      .filter((e) => !e.deleted && e.seriesId === entry.seriesId && (includeSelf ? (e.date + 'T' + e.time >= key) : (e.date + 'T' + e.time > key)))
      .sort(compareEntries);
  }

  function applyStatusChange(entry, status, opts) {
    const now = opts.now;
    const scope = opts.scope;
    if (scope === 'future') {
      // A future-scope cancel/remove stops the series: remember it so
      // auto-generation does not recreate the removed occurrences.
      const sid = entry.seriesId || entry.id;
      if (status === 'cancelled' || status === 'deleted') setSeriesStopped(sid, true);
      if (status === 'active') setSeriesStopped(sid, false);
    }
    const targets = scope === 'future' ? futureSeriesEntries(entry, true) : [entry];
    for (const t of targets) {
      if (status === 'deleted') {
        t.deleted = true; t.updatedAt = now; t.syncStatus = 'pending'; t.lastError = '';
        enqueue({ op: 'delete', id: t.id, entry: exportEntry(t), updatedAt: now });
      } else {
        touch(t, now, { status });
      }
    }
    persist(); render(); syncNow({ silent: true });
  }

  function moveEntry(entry, nextDate, nextTime, opts) {
    const now = opts.now;
    const scope = opts.scope;
    if (scope === "future") {
      const targets = futureSeriesEntries(entry, true);
      const delta = dateDiffDays(entry.date, nextDate);
      for (const t of targets) {
        const nd = addDaysISO(t.date, delta);
        const moved = cloneAsNew(t, nd, nextTime, now);
        moved.status = "active"; moved.movedToId = "";
        touch(t, now, { status: "moved", movedToId: moved.id });
        entries.push(moved);
        enqueue({ op: "upsert", id: moved.id, entry: exportEntry(moved), updatedAt: now });
      }
    } else {
      const moved = cloneAsNew(entry, nextDate, nextTime, now);
      moved.status = "active"; moved.movedToId = "";
      touch(entry, now, { status: "moved", movedToId: moved.id });
      entries.push(moved);
      enqueue({ op: "upsert", id: moved.id, entry: exportEntry(moved), updatedAt: now });
    }
    persist(); render(); syncNow({ silent: true });
  }
  function recurrenceStep(recurrence) {
    if (recurrence === "daily") return { days: 1, months: 0 };
    if (recurrence === "monthly") return { days: 0, months: 1 };
    return { days: 7, months: 0 };
  }
  function addRecurrenceISO(iso, recurrence, n) {
    let cur = iso;
    for (let i = 0; i < n; i++) {
      const step = recurrenceStep(recurrence);
      if (step.months) cur = addMonthsISO(cur, step.months);
      else cur = addDaysISO(cur, step.days);
    }
    return cur;
  }
  function addMonthsISO(iso, months) {
    const d = new Date(iso + "T00:00:00");
    const day = d.getDate();
    d.setMonth(d.getMonth() + months);
    if (d.getDate() < day) d.setDate(0);
    return localDateValue(d);
  }
  function recurrenceLabel(rec) {
    return rec === "daily" ? "Ежедневно" : rec === "monthly" ? "Ежемесячно" : "Еженедельно";
  }

  function setupRecurrence(entry, opts) {
    const now = opts.now;
    const count = opts.count; // "" = infinite
    const recurrence = ["daily","weekly","monthly"].includes(opts.recurrence) ? opts.recurrence : "weekly";
    const seriesId = entry.seriesId || entry.id;
    // Re-defining the series re-enables auto-generation.
    setSeriesStopped(seriesId, false);
    touch(entry, now, { seriesId, recurrence, repeatTotal: count, repeatRemaining: count === "" ? "" : Math.max(0, count - 1), status: "active" });
    // remove future auto/series entries beyond what we need for clean reset
    const existing = entries.filter((e) => e.seriesId === seriesId && !e.deleted).sort(compareEntries);
    if (count === "") {
      const today = localDateValue(new Date());
      for (const e of existing) {
        if (e.id === entry.id) continue;
        // Reset only FUTURE occurrences — past ones are history and stay.
        if (e.date > today && (e.date + "T" + e.time) > (entry.date + "T" + entry.time)) {
          e.deleted = true; e.updatedAt = now; e.syncStatus = "pending"; e.lastError = "";
          enqueue({ op: "delete", id: e.id, entry: exportEntry(e), updatedAt: now });
        }
      }
      ensureNextAutoOccurrence(entry, now, { resurrect: true });
    } else {
      const total = Number(count);
      // Exact pattern from the clicked entry: base + 1 .. total-1 steps.
      const desiredDates = new Set();
      for (let i = 0; i < total; i++) desiredDates.add(addRecurrenceISO(entry.date, recurrence, i));
      for (let i = 1; i < total; i++) {
        const d = addRecurrenceISO(entry.date, recurrence, i);
        // date-based check: a same-date copy with a different time is still a duplicate
        const has = existing.some((e) => !e.deleted && e.date === d);
        if (!has) {
          const n = normalizeEntry({ ...entry, id: makeId(), date: d, time: entry.time, updatedAt: now, deleted:false, syncStatus:"pending", lastError:"", seriesId, recurrence, repeatTotal: total, repeatRemaining: Math.max(0, total - i - 1), status:"active", movedToId:"" });
          entries.push(n);
          enqueue({ op: "upsert", id: n.id, entry: exportEntry(n), updatedAt: now });
        }
      }
      // Trim: remove FUTURE series entries outside the desired pattern (old
      // leftovers, over-count copies) and refresh the rest. Never touch the past.
      for (const e of existing) {
        if (e.id === entry.id || e.deleted) continue;
        if ((e.date + "T" + e.time) <= (entry.date + "T" + entry.time)) continue;
        if (!desiredDates.has(e.date)) {
          e.deleted = true; e.updatedAt = now; e.syncStatus = "pending"; e.lastError = "";
          enqueue({ op: "delete", id: e.id, entry: exportEntry(e), updatedAt: now });
        } else {
          const idx = occurrenceIndex(entry, e);
          touch(e, now, { recurrence, repeatTotal: total, repeatRemaining: Math.max(0, total - Math.max(idx, 0) - 1), seriesId, time: entry.time });
        }
      }
    }
    persist(); render(); syncNow({ silent: true });
  }

  function occurrenceIndex(base, e) {
    // approximate by stepping forward; small counts expected
    for (let i=0;i<400;i++) { if (addRecurrenceISO(base.date, base.recurrence || e.recurrence || "weekly", i) === e.date) return i; }
    return -1;
  }

  function ensureNextAutoOccurrence(entry, now, opts) {
    const resurrect = Boolean(opts && opts.resurrect);
    if (!entry.recurrence || entry.repeatTotal !== "") return;
    const seriesId = entry.seriesId || entry.id;
    if (isSeriesStopped(seriesId)) return;
    const series = entries.filter((e) => !e.deleted && e.seriesId === seriesId && e.status !== "cancelled").sort(compareEntries);
    if (!series.length) return;

    const today = localDateValue(new Date());
    const base = series[0];
    // For a future starting entry keep four cycles after it; afterwards keep
    // four upcoming cycles from today so the series rolls forward over time.
    const anchor = base.date > today ? base.date : today;
    let ahead = series.filter((e) => e.date > anchor).length;
    if (ahead >= AUTO_OCCURRENCES_AHEAD) return;

    let cursor = series[series.length - 1].date;
    const genRec = series[series.length - 1].recurrence || entry.recurrence;
    // Advance along the SERIES PATTERN (never jump to "today"): clamping the
    // cursor to today made a weekly-Monday series generate on weekdays.
    if (cursor < anchor) {
      let g2 = 0;
      while (g2++ < 2000) {
        const nxt = addRecurrenceISO(cursor, genRec, 1);
        if (nxt > anchor) break;
        cursor = nxt;
      }
    }
    // Generate new occurrences from the LATEST series entry so content edits
    // ("this and subsequent") flow into future auto-generated occurrences.
    const template = series[series.length - 1];
    let guard = 0;
    while (ahead < AUTO_OCCURRENCES_AHEAD && guard++ < 1000) {
      const nextDate = addRecurrenceISO(cursor, genRec, 1);
      cursor = nextDate;
      // Any row at this date — alive, cancelled or tombstoned — blocks
      // regeneration. This is what makes a single cancel/delete stick instead
      // of being recreated by the "4 ahead" auto-generation.
      const atDate = entries.filter((e) => e.seriesId === seriesId && e.date === nextDate);
      if (!resurrect) {
        if (atDate.length) continue;
      } else {
        // "Повторение" re-definition: revive cancelled/deleted rows on the
        // pattern dates instead of creating duplicates next to them.
        if (atDate.some((e) => !e.deleted && e.status !== "cancelled")) continue;
        const dead = atDate.find((e) => e.deleted || e.status === "cancelled");
        if (dead) {
          Object.assign(dead, { deleted: false, status: "active", info: template.info, time: template.time, type: template.type, color: template.color, updatedAt: now, syncStatus: "pending", lastError: "", movedToId: "", sourceDevice: template.sourceDevice, recurrence: template.recurrence, repeatTotal: "", repeatRemaining: "" });
          enqueue({ op: "upsert", id: dead.id, entry: exportEntry(dead), updatedAt: now });
          ahead += 1;
          continue;
        }
      }
      const n = normalizeEntry({ ...template, id: makeId(), date: nextDate, updatedAt: now, deleted:false, syncStatus:"pending", lastError:"", status:"active", movedToId:"", repeatTotal:"", repeatRemaining:"" });
      entries.push(n);
      series.push(n);
      ahead += 1;
      enqueue({ op: "upsert", id: n.id, entry: exportEntry(n), updatedAt: now });
    }

    if (resurrect) {
      // Revive remaining FUTURE pattern tombstones beyond the quota window so
      // a re-defined series has no holes on its own dates. The past is never
      // touched here: past tombstones may be the user's deliberate deletions.
      const today = localDateValue(new Date());
      for (const e of entries) {
        if (e.seriesId !== seriesId || !e.deleted || e.date <= today) continue;
        if (occurrenceIndex(entry, e) < 0) continue;
        if (entries.some((x) => x.seriesId === seriesId && x.date === e.date && !x.deleted && x.status !== "cancelled")) continue;
        Object.assign(e, { deleted: false, status: "active", info: template.info, time: template.time, type: template.type, color: template.color, updatedAt: now, syncStatus: "pending", lastError: "", movedToId: "", sourceDevice: template.sourceDevice, recurrence: template.recurrence, repeatTotal: "", repeatRemaining: "" });
        enqueue({ op: "upsert", id: e.id, entry: exportEntry(e), updatedAt: now });
      }
    }
  }
  function cloneAsNew(entry, date, time, now) {
    return normalizeEntry({ ...entry, id: makeId(), date, time, updatedAt: now, deleted:false, syncStatus:'pending', lastError:'', status:'active', movedToId:'', repeatRemaining: entry.repeatTotal === '' ? '' : entry.repeatRemaining });
  }

  function addDaysISO(iso, days) {
    const d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() + days);
    return localDateValue(d);
  }
  function dateDiffDays(a,b){ const da=new Date(a+'T00:00:00'); const db=new Date(b+'T00:00:00'); return Math.round((db-da)/86400000); }
  function resetForm(opts = {}) {
    entryId.value = '';
    editScope = 'single';
    if (!opts.keepDate) setDefaultDateTime(); else { timeInput.value = ''; if (!opts.silent) infoInput.focus(); }
    infoInput.value = opts.keepDate ? '' : infoInput.value;
    setSelectedType('training');
    colorInput.value = defaultColorFor('training');
    if (authorColorOnce) authorColorOnce.checked = false;
    syncAuthorColorFromName();
    cancelEditBtn.classList.add('hidden');
    saveBtn.textContent = 'Сохранить запись';
    $('formTitle').textContent = 'Добавить в расписание';
    if (!opts.keepDate) {
      infoInput.value = '';
      setDefaultDateTime();
    }
  }

  function render() {
    const keepTop = restoredInitialScroll && activeTab === 'schedule' ? scheduleList.scrollTop : null;
    const q = searchInput.value.trim().toLowerCase();
    const visible = entries
      .filter((e) => !e.deleted)
      .filter((e) => !isMetaEntry(e))
      .filter((e) => !q || e.info.toLowerCase().includes(q) || getTypeLabel(e.type).toLowerCase().includes(q) || formatDate(e.date).includes(q))
      .sort(compareEntries);

    scheduleList.innerHTML = '';
    if (!visible.length) {
      scheduleList.appendChild(emptyTemplate.content.cloneNode(true));
      return;
    }

    const groups = groupByDate(visible);
    for (const [date, allItems] of groups) {
      const items = allItems.filter(e => !isDayCommentEntry(e));
      const metaDay = getDayMeta(date);
      const names = authorNamesForDate(date);
      const filtered = (metaDay.filterAuthor ? items.filter(e => e.sourceDevice === metaDay.filterAuthor) : items).filter(e=>!isDayCommentEntry(e));

      const section = document.createElement('section');
      section.className = 'day-group';
      section.dataset.date = date;

      if (settings.viewMode === 'minimal') {
        const mmHeader = document.createElement('div');
        mmHeader.className = 'day-header';
        mmHeader.innerHTML = `<div class="mm-day">${escapeHTML(formatDateLong(date))} ${escapeHTML(weekdayLabel(date))}</div>`;
        section.append(mmHeader, renderMinimalList(filtered));
        scheduleList.appendChild(section);
        continue;
      }

      const header = document.createElement('div');
      header.className = 'day-header';
      const filterOpts = ['<option value="">Все имена</option>'].concat(names.map(n => `<option value="${escapeAttr(n)}" ${n===metaDay.filterAuthor?'selected':''}>${escapeHTML(n)}</option>`)).join('');
      header.innerHTML = `
        <div class="day-date">${escapeHTML(formatDate(date))}</div>
        <div class="day-weekday">${escapeHTML(weekdayLabel(date))}</div>
        <div class="day-count">${filtered.length}/${items.length}</div>
        <div class="day-tools">
          <select class="day-filter" data-day-filter="${escapeAttr(date)}" aria-label="Фильтр по имени для дня">${filterOpts}</select>
          <button class="day-tool-btn" type="button" data-day-comment="${escapeAttr(date)}" title="Комментарий к дню" aria-label="Комментарий к дню">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v12H7l-3 3V4zm2 2v9.17L6.17 14H18V6H6zm2 2h8v2H8V8zm0 4h6v2H8v-2z"/></svg>
          </button>
        </div>
      `;

      const comment = document.createElement('div');
      comment.className = 'day-comment' + (metaDay.comment ? '' : ' hidden');
      comment.textContent = metaDay.comment;

      section.append(header, comment, renderDayGrid(filtered));
      scheduleList.appendChild(section);
    }

    if (activeTab !== 'schedule') return;
    if (keepTop != null) {
      const max = Math.max(0, scheduleList.scrollHeight - scheduleList.clientHeight);
      scheduleList.scrollTop = Math.min(keepTop, max);
    } else {
      restoreScheduleScroll();
    }
  }

  function renderDayGrid(items) {
    const grid = document.createElement('div');
    grid.className = 'time-grid';
    const sorted = items.slice().sort(compareEntries);
    const hours = sorted
      .map((e) => parseInt(String(e.time || '').slice(0, 2), 10))
      .filter((h) => Number.isFinite(h));
    const start = Math.min(WORK_START, hours.length ? Math.min(...hours) : WORK_START);
    const end = Math.max(WORK_END, hours.length ? Math.max(...hours) : WORK_START);

    for (let h = start; h <= end; h++) {
      const rowItems = sorted.filter((e) => parseInt(String(e.time || '').slice(0, 2), 10) === h);
      const row = document.createElement('div');
      row.className = 'time-row ' + (rowItems.length ? 'is-busy' : 'is-free');

      const label = document.createElement('div');
      label.className = 'time-label';
      label.textContent = `${String(h).padStart(2, '0')}:00`;

      const slot = document.createElement('div');
      slot.className = 'time-slot';
      if (rowItems.length) {
        const list = document.createElement('ul');
        list.className = 'entry-list';
        for (const entry of rowItems) list.appendChild(renderEntry(entry));
        slot.appendChild(list);
      } else {
        const free = document.createElement('span');
        free.className = 'sr-only';
        free.textContent = 'Свободно';
        slot.appendChild(free);
      }

      row.append(label, slot);
      grid.appendChild(row);
    }
    return grid;
  }

  function saveScheduleScroll() {
    if (activeTab !== 'schedule') return;
    try { localStorage.setItem(SCROLL_KEY, String(scheduleList.scrollTop || 0)); } catch {}
  }

  function restoreScheduleScroll() {
    try {
      const raw = localStorage.getItem(SCROLL_KEY);
      if (raw == null) {
        if (!restoredInitialScroll) {
          const today = localDateValue(new Date());
          const target = scheduleList.querySelector(`[data-date="${today}"]`)
            || Array.from(scheduleList.querySelectorAll('.day-group[data-date]')).find((el) => el.dataset.date > today);
          if (target) target.scrollIntoView({ block: 'start' });
        }
        restoredInitialScroll = true;
        return;
      }
      const top = Math.max(0, parseInt(raw, 10) || 0);
      const max = Math.max(0, scheduleList.scrollHeight - scheduleList.clientHeight);
      scheduleList.scrollTop = Math.min(top, max);
      restoredInitialScroll = true;
    } catch {}
  }

  function setActiveTab(tab, opts = {}) {
    activeTab = tab === 'entry' ? 'entry' : 'schedule';
    const isSchedule = activeTab === 'schedule';
    panelSchedule.classList.toggle('is-active', isSchedule);
    panelEntry.classList.toggle('is-active', !isSchedule);
    tabButtons.forEach((btn) => {
      const on = btn.dataset.tab === activeTab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    todayBtn.hidden = !isSchedule;

    if (isSchedule && !opts.skipScroll) {
      requestAnimationFrame(() => restoreScheduleScroll());
    }
    if (!isSchedule) {
      requestAnimationFrame(() => {
        panelEntry.scrollTop = 0;
        if (opts.focusForm) {
          const target = infoInput.value.trim() ? saveBtn : infoInput;
          target.focus({ preventScroll: true });
        }
      });
    }
  }

  function scrollToToday(smooth) {
    const today = localDateValue(new Date());
    const groups = Array.from(scheduleList.querySelectorAll('.day-group[data-date]'));
    const target = groups.find((el) => el.dataset.date === today)
      || groups.find((el) => el.dataset.date > today)
      || groups[groups.length - 1];
    if (!target) return;
    target.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    restoredInitialScroll = true;
    setTimeout(saveScheduleScroll, 450);
  }

  function highlightEntry(id) {
    if (!id) return;
    const row = scheduleList.querySelector(`.entry-row[data-id="${CSS.escape(id)}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.classList.add('entry-highlight');
    setTimeout(() => row.classList.remove('entry-highlight'), 2600);
    setTimeout(saveScheduleScroll, 450);
  }

  function rememberAuthor(name, color) {
    const n = String(name || '').trim();
    if (!n) return;
    settings.authorColors = settings.authorColors && typeof settings.authorColors==='object' ? settings.authorColors : {};
    const c = normalizeColor(color) || normalizeColor(settings.authorColors[n]) || '#94a3b8';
    settings.authorColors[n] = c;
  }
  function authorColorEntryId(name) {
    return AUTHOR_COLOR_PREFIX + encodeURIComponent(String(name || '').trim());
  }
  function authorNameFromColorEntry(entry) {
    const id = String(entry && entry.id || '');
    if (!id.startsWith(AUTHOR_COLOR_PREFIX)) return '';
    const raw = id.slice(AUTHOR_COLOR_PREFIX.length);
    try { return decodeURIComponent(raw).trim(); } catch { return raw.trim(); }
  }
  function saveAuthorColor(name, color, opts = {}) {
    const n = String(name || '').trim();
    if (!n) return;
    const c = normalizeColor(color) || '#94a3b8';
    rememberAuthor(n, c);

    const id = authorColorEntryId(n);
    const existing = entries.find((e) => e.id === id);
    if (existing && !existing.deleted && (normalizeColor(existing.info) || normalizeColor(existing.color)) === c) {
      if (opts.sync) syncNow({ silent: true });
      return;
    }

    const now = new Date().toISOString();
    const next = normalizeEntry({
      id, date: '', time: '00:00', info: c, type: 'task', color: c, updatedAt: now,
      deleted: false, sourceDevice: n, syncStatus: 'pending', lastError: '',
      status: 'active', seriesId: '', recurrence: '', repeatTotal: '', repeatRemaining: '', movedToId: '',
    });
    if (existing) Object.assign(existing, next); else entries.push(next);
    enqueue({ op: 'upsert', id: next.id, entry: exportEntry(next), updatedAt: now });
    persist();
    if (opts.sync) syncNow({ silent: true });
  }
  function applyAuthorColorsFromEntries() {
    settings.authorColors = settings.authorColors && typeof settings.authorColors==='object' ? settings.authorColors : {};
    const latest = new Map();
    for (const e of entries) {
      if (!isAuthorColorEntry(e) || e.deleted) continue;
      const n = authorNameFromColorEntry(e);
      const c = normalizeColor(e.info) || normalizeColor(e.color);
      if (!n || !c) continue;
      const prev = latest.get(n);
      if (!prev || String(e.updatedAt || '') >= String(prev.updatedAt || '')) latest.set(n, { color: c, updatedAt: e.updatedAt });
    }
    for (const [n, rec] of latest) settings.authorColors[n] = rec.color;
    if (authorColorOnce && authorColorOnce.checked) return; // keep one-off picker value
    const currentName = authorInput ? authorInput.value.trim() : '';
    const currentColor = currentName ? normalizeColor(settings.authorColors[currentName]) : '';
    if (currentName && currentColor) {
      authorColorInput.value = currentColor;
      settings.authorColor = currentColor;
    }
  }
  function syncAuthorColorState() {
    const known = new Set();
    for (const e of entries) {
      if (!isAuthorColorEntry(e)) continue;
      const n = authorNameFromColorEntry(e);
      if (n) known.add(n);
    }

    let created = 0;
    const now = new Date().toISOString();
    for (const [rawName, rawColor] of Object.entries(settings.authorColors || {})) {
      const n = String(rawName || '').trim();
      const c = normalizeColor(rawColor);
      if (!n || !c || known.has(n)) continue;
      const id = authorColorEntryId(n);
      const rec = normalizeEntry({
        id, date: '', time: '00:00', info: c, type: 'task', color: c, updatedAt: now,
        deleted: false, sourceDevice: n, syncStatus: 'pending', lastError: '',
        status: 'active', seriesId: '', recurrence: '', repeatTotal: '', repeatRemaining: '', movedToId: '',
      });
      entries.push(rec);
      known.add(n);
      created += 1;
      enqueue({ op: 'upsert', id, entry: exportEntry(rec), updatedAt: now });
    }

    applyAuthorColorsFromEntries();
    return created;
  }
  function syncAuthorColorFromName() {
    const n = authorInput.value.trim();
    if (n && settings.authorColors[n]) authorColorInput.value = normalizeColor(settings.authorColors[n]) || authorColorInput.value;
  }
  function getAuthorColor(name) {
    const n = String(name || '').trim();
    if (!n) return '';
    const fromMap = normalizeColor((settings.authorColors||{})[n]);
    if (fromMap) return fromMap;
    let bestColor = '';
    let bestAt = '';
    for (const e of entries) {
      if (!isAuthorColorEntry(e) || e.deleted) continue;
      if (authorNameFromColorEntry(e) !== n) continue;
      const c = normalizeColor(e.info) || normalizeColor(e.color);
      if (!c) continue;
      const at = String(e.updatedAt || '');
      if (!bestColor || at >= bestAt) { bestColor = c; bestAt = at; }
    }
    return bestColor;
  }
  function refreshAuthorDatalist() {
    const names = new Set(Object.keys(settings.authorColors || {}));
    for (const e of entries) if (e.sourceDevice && !isAutoDeviceLabel(e.sourceDevice) && !isMetaEntry(e)) names.add(e.sourceDevice);
    const cur = authorInput.value.trim(); if (cur) names.add(cur);
    authorList.innerHTML = Array.from(names).sort((a,b)=>a.localeCompare(b,'ru')).map(n=>`<option value="${escapeAttr(n)}"></option>`).join('');
  }
  function getDayComment(date) { const e = entries.find(x => isDayCommentEntry(x) && x.date === date && !x.deleted); return e ? String(e.info || '') : ''; }
  function getDayMeta(date) {
    const m = dayMeta[date];
    return { comment: getDayComment(date), filterAuthor: String(m?.filterAuthor || '') };
  }
  function setDayMeta(date, patch) {
    const cur = getDayMeta(date);
    const next = { ...cur, ...patch };
    if (Object.prototype.hasOwnProperty.call(patch, 'comment')) {
      const id = 'daycomment_' + date;
      const now = new Date().toISOString();
      const text = String(next.comment || '').trim();
      const existing = entries.find(e => e.id === id);
      const base = { id, date, time: '00:00', info: text, type: 'task', color: '#94a3b8', updatedAt: now, deleted: !text, sourceDevice: '', syncStatus: 'pending', lastError: '', status: 'active', seriesId: '', recurrence: '', repeatTotal: '', repeatRemaining: '', movedToId: '' };
      const norm = normalizeEntry(base);
      if (existing) Object.assign(existing, norm); else entries.push(norm);
      enqueue({ op: 'upsert', id: norm.id, entry: exportEntry(norm), updatedAt: now });
      syncNow({ silent: true });
    }
    dayMeta[date] = { filterAuthor: String(next.filterAuthor || '') };
    if (!dayMeta[date].filterAuthor) delete dayMeta[date];
    persist();
  }
  function authorNamesForDate(date) {
    const set = new Set();
    for (const e of entries) if (!e.deleted && !isMetaEntry(e) && e.date === date && e.sourceDevice && !isAutoDeviceLabel(e.sourceDevice)) set.add(e.sourceDevice);
    return Array.from(set).sort((a,b)=>a.localeCompare(b,'ru'));
  }

  function renderEntry(entry) {
    const li = document.createElement("li");
    const color = normalizeColor(entry.color) || defaultColorFor(entry.type);
    const pending = entry.syncStatus === "pending";
    const error = entry.syncStatus === "error";
    const status = entry.status || "active";
    const overrideColor = getEntryBorderOverride(entry.id);
    const aColor = overrideColor || getAuthorColor(entry.sourceDevice);
    li.className = "entry-row" + (status !== "active" ? " entry-row-inactive" : "");
    li.dataset.id = entry.id;
    if (aColor) { li.dataset.authorColor = aColor; li.style.setProperty('--author-border', aColor); }
    if (overrideColor) li.dataset.authorBorderOverride = "1";
    const statusBadge = status === "cancelled"
      ? '<span class="badge badge-cancelled">Отмена</span>'
      : status === "moved"
        ? '<span class="badge badge-moved">Перенос</span>'
        : "";
    const recurBadge = entry.recurrence
      ? `<span class="badge badge-recur">${escapeHTML(recurrenceLabel(entry.recurrence))}${entry.repeatTotal === "" ? " · ∞" : (entry.repeatRemaining !== "" && entry.repeatRemaining != null ? ` · ${entry.repeatRemaining}` : "")}</span>`
      : "";
    li.innerHTML = `
      <div class="entry-time">${escapeHTML(entry.time)}</div>
      <div class="entry-main">
        <div class="entry-info ${status !== 'active' ? 'entry-info-inactive' : ''}">
          <span class="entry-color" style="background:${escapeAttr(color)};box-shadow:0 0 0 2px #fff,0 0 0 4px ${escapeAttr(color)}33"></span>
          <span class="entry-text">${escapeHTML(entry.info)}</span>
        </div>
        <div class="entry-meta">
          <span class="badge">${escapeHTML(getTypeLabel(entry.type))}</span>
          ${statusBadge}
          ${recurBadge}
          ${entry.sourceDevice && !isAutoDeviceLabel(entry.sourceDevice) ? `<span class="badge">${escapeHTML(entry.sourceDevice)}</span>` : ""}
          ${pending ? '<span class="badge badge-pending">Ждёт отправки</span>' : ''}
          ${error ? `<span class="badge badge-error" title="${escapeAttr(entry.lastError || 'Ошибка синхронизации')}">Ошибка</span>` : ''}
        </div>
      </div>
      <div class="entry-actions">
        <button class="icon-btn" type="button" data-action="edit" data-id="${escapeAttr(entry.id)}" aria-label="Редактировать" title="Редактировать">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm2.92 2.83H5v-.92l9.06-9.06.92.92L5.92 20.08zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
        </button>
        <button class="icon-btn" type="button" data-action="cancel" data-id="${escapeAttr(entry.id)}" aria-label="${status === "cancelled" ? "Восстановить" : "Отменить"}" title="${status === "cancelled" ? "Восстановить" : "Отмена"}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm3.54-10.12L13.41 12l2.13 2.12-1.42 1.42L12 13.41l-2.12 2.13-1.42-1.42L10.59 12 8.46 9.88l1.42-1.42L12 10.59l2.12-2.13 1.42 1.42z"/></svg>
        </button>
        <button class="icon-btn" type="button" data-action="move" data-id="${escapeAttr(entry.id)}" aria-label="Перенести" title="Перенос">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10l4-4V6a2 2 0 0 0-2-2zm0 11h-3a2 2 0 0 0-2 2v3H5V9h14v6zm-8 2h2v2l3-3-3-3v2h-2v2z"/></svg>
        </button>
        <button class="icon-btn" type="button" data-action="repeat" data-id="${escapeAttr(entry.id)}" aria-label="Повторение" title="Повторение">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>
        </button>
        <button class="icon-btn danger" type="button" data-action="delete" data-id="${escapeAttr(entry.id)}" aria-label="Удалить" title="Удалить">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 7h12l-1 14H7L6 7zm3-3h6l1 2h4v2H4V6h4l1-2zm1 6h2v8h-2v-8zm4 0h2v8h-2v-8z"/></svg>
        </button>
      </div>
      <button class="icon-btn entry-toggle" type="button" data-role="toggle" aria-label="Действия" title="Действия">⋯</button>
    `;
    return li;
  }
  async function syncNow(opts = {}) {
    const silent = Boolean(opts.silent);
    if (syncing) return false;
    if (silent && !outbox.length && meta.lastSyncAt && (Date.now() - Date.parse(meta.lastSyncAt)) < 12000) return true;
    if (!navigator.onLine) {
      updateSyncStatus();
      if (!silent) showToast('Нет интернета. Данные отправятся позже.');
      return false;
    }

    syncing = true;
    updateSyncStatus('syncing');
    try {
      await flushOutbox();
      await pullFromServer();
      syncAuthorColorState();
      if (outbox.length) await flushOutbox();
      meta.lastSyncAt = new Date().toISOString();
      persist();
      render();
      updateSyncStatus();
      if (!silent) showToast('Синхронизация завершена.');
      return true;
    } catch (err) {
      console.error(err);
      markPendingError(err);
      updateSyncStatus('error');
      if (!silent) showToast('Не удалось синхронизироваться. Данные сохранены локально.');
      return false;
    } finally {
      syncing = false;
      updateSyncStatus();
    }
  }

  async function flushOutbox() {
    if (!outbox.length) return;
    const pendingOps = collapseOutbox(outbox);
    const payload = { action: 'push', device: (settings.deviceName || '').trim() || 'web', ops: pendingOps };
    const res = await postJson(API_URL, payload);
    if (!res || res.ok !== true) throw new Error(res && res.error ? res.error : 'Push failed');

    const ackedIds = new Set(pendingOps.map((o) => o.id + ':' + o.updatedAt));
    outbox = outbox.filter((o) => !ackedIds.has(o.id + ':' + o.updatedAt));
    // Mark entries as synced if no newer outbox op exists.
    for (const e of entries) {
      if (e.deleted) continue;
      const stillPending = outbox.some((o) => o.id === e.id);
      if (!stillPending) { e.syncStatus = 'synced'; e.lastError = ''; }
    }
    // NOTE: deleted entries are intentionally kept locally — their tombstones
    // tell auto-generation "this occurrence was removed on purpose".
    persist();
  }

  async function pullFromServer() {
    const res = await postJson(API_URL, { action: 'pull' });
    if (!res || res.ok !== true || !Array.isArray(res.entries)) throw new Error(res && res.error ? res.error : 'Pull failed');
    const remote = res.entries.filter(isValidEntry).map(normalizeEntry);
    const byId = new Map(entries.map((e) => [e.id, e]));
    for (const r of remote) {
      const local = byId.get(r.id);
      if (!local) {
        byId.set(r.id, { ...r, syncStatus: 'synced', lastError: '' });
        continue;
      }
      const localPending = outbox.some((o) => o.id === r.id);
      if (localPending) {
        // Keep local if it's newer or same age; server will get it on next push.
        if ((r.updatedAt || '') > (local.updatedAt || '')) {
          // Conflict: remote newer but local has pending op. Prefer local pending change,
        }
        continue;
      }
      if ((r.updatedAt || '') >= (local.updatedAt || '')) {
        byId.set(r.id, { ...r, syncStatus: 'synced', lastError: '' });
      }
    }
    entries = Array.from(byId.values());
    // Deleted rows (tombstones) are kept: they block auto-regeneration of
    // occurrences the user cancelled or deleted.
    applyAuthorColorsFromEntries();
    refreshAuthorDatalist();
    ensureAutoRecurrences();
    persist();
  }

  function ensureAutoRecurrences() {
    const now = new Date().toISOString();
    const activeRecurring = entries.filter((e) => !e.deleted && e.recurrence && e.repeatTotal === "" && e.status !== "cancelled");
    for (const e of activeRecurring) ensureNextAutoOccurrence(e, now);
  }

  function collapseOutbox(ops) {
    const map = new Map();
    for (const op of ops) {
      const prev = map.get(op.id);
      if (!prev || (op.updatedAt || '') >= (prev.updatedAt || '')) map.set(op.id, op);
    }
    return Array.from(map.values()).map((op) => ({ op: op.op, id: op.id, entry: op.entry, updatedAt: op.updatedAt }));
  }

  function enqueue(op) {
    outbox.push(op);
    outbox = collapseOutbox(outbox);
  }

  function markPendingError(err) {
    const msg = String(err && err.message ? err.message : err).slice(0, 160);
    for (const e of entries) {
      if (outbox.some((o) => o.id === e.id)) { e.syncStatus = 'error'; e.lastError = msg; }
    }
    persist();
    render();
  }

  async function postJson(url, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      // Apps Script web apps redirect; POST may be converted to GET on 302 by browsers.
      // Use POST with text/plain (no preflight). If response isn't valid JSON, fall back to GET.
      let res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
        redirect: 'follow',
        signal: controller.signal,
      });
      let text = await res.text();
      let parsed = tryParseJson(text);
      if (parsed) return parsed;

      // Fallback for GAS redirect/method quirks: GET with encoded payload.
      const payload = encodeURIComponent(JSON.stringify(body));
      res = await fetch(`${url}${url.includes('?') ? '&' : '?'}payload=${payload}`, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
      });
      text = await res.text();
      parsed = tryParseJson(text);
      if (parsed) return parsed;
      throw new Error('Некорректный ответ сервера');
    } finally {
      clearTimeout(timer);
    }
  }

  function tryParseJson(text) {
    try { return JSON.parse(text); } catch { return null; }
  }

  function exportEntry(entry) {
    return {
      id: entry.id,
      date: entry.date,
      time: entry.time,
      info: entry.info,
      type: entry.type,
      color: entry.color,
      updatedAt: entry.updatedAt,
      deleted: Boolean(entry.deleted),
      sourceDevice: entry.sourceDevice || (settings.deviceName || '').trim() || '',
      status: entry.status || 'active',
      seriesId: entry.seriesId || '',
      recurrence: entry.recurrence || '',
      repeatTotal: entry.repeatTotal === '' || entry.repeatTotal == null ? '' : Number(entry.repeatTotal),
      repeatRemaining: entry.repeatRemaining === '' || entry.repeatRemaining == null ? '' : Number(entry.repeatRemaining),
      movedToId: entry.movedToId || '',
    };
  }

  function updateNetStatus() {
    const online = navigator.onLine;
    netStatus.textContent = online ? 'Онлайн' : 'Офлайн';
    netStatus.className = 'status-pill ' + (online ? 'status-online' : 'status-offline');
  }

  function systemTheme() {
    return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  function applyTheme(theme) {
    const t = theme === 'dark' || theme === 'light' ? theme : systemTheme();
    document.documentElement.setAttribute('data-theme', t);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', t === 'dark' ? '#0e1520' : '#1f6feb');
    if (themeToggle) {
      const label = t === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему';
      themeToggle.textContent = t === 'dark' ? '☀️' : '🌙';
      themeToggle.setAttribute('aria-label', label);
      themeToggle.title = label;
    }
  }

  // ---------- Minimalist view (viewing only) ----------
  function applyViewMode() {
    const minimal = settings.viewMode === 'minimal';
    document.body.classList.toggle('minimal-mode', minimal);
    if (viewToggle) {
      viewToggle.textContent = minimal ? 'Обычный' : 'Минимум';
      viewToggle.setAttribute('aria-pressed', minimal ? 'true' : 'false');
      viewToggle.classList.toggle('is-active', minimal);
    }
    if (minimal) {
      // Viewing only: leave the form tab and drop any active search.
      if (activeTab === 'entry') setActiveTab('schedule', { skipScroll: true });
      if (searchInput.value) searchInput.value = '';
      searchBar.classList.add('hidden');
      searchToggle.classList.remove('is-active');
      searchToggle.setAttribute('aria-expanded', 'false');
    }
  }

  function formatDateLong(isoDate) {
    const dt = new Date(isoDate + 'T00:00:00');
    if (Number.isNaN(dt.getTime())) return isoDate || '';
    return dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  }

  function isNearWhite(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return false;
    const v = parseInt(m[1], 16);
    const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
    return (r * 299 + g * 587 + b * 114) / 1000 > 225;
  }

  // One line per entry: "12.00 Инфо", text colored with the entry's outline
  // color (author colour ring) exactly as in the normal view.
  function renderMinimalList(items) {
    const ul = document.createElement('ul');
    ul.className = 'mm-list';
    for (const e of items.slice().sort(compareEntries)) {
      const li = document.createElement('li');
      li.className = 'mm-line' + ((e.status || 'active') !== 'active' ? ' mm-inactive' : '');
      const ring = getEntryBorderOverride(e.id) || getAuthorColor(e.sourceDevice);
      if (ring && !isNearWhite(ring)) li.style.color = ring;
      li.textContent = String(e.time || '').replace(':', '.') + ' ' + e.info;
      ul.appendChild(li);
    }
    return ul;
  }

  function initSnow() {
    const layer = document.getElementById('snowLayer');
    if (!layer) return;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { layer.style.display = 'none'; return; }
    const count = Math.min(70, Math.max(36, Math.floor(window.innerWidth / 22)));
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const flake = document.createElement('span');
      flake.className = 'snowflake';
      flake.textContent = i % 4 === 0 ? '\u2745' : (i % 4 === 1 ? '\u2746' : '\u2022');
      const size = 8 + Math.random() * 12;
      const left = Math.random() * 100;
      const fall = 14 + Math.random() * 18; // slow
      const sway = 4 + Math.random() * 5;
      const delay = -Math.random() * fall;
      const opacity = 0.35 + Math.random() * 0.55;
      flake.style.left = left.toFixed(2) + 'vw';
      flake.style.fontSize = size.toFixed(1) + 'px';
      flake.style.opacity = opacity.toFixed(2);
      flake.style.animationDuration = fall.toFixed(2) + 's, ' + sway.toFixed(2) + 's';
      flake.style.animationDelay = delay.toFixed(2) + 's, ' + (Math.random() * 3).toFixed(2) + 's';
      frag.appendChild(flake);
    }
    layer.appendChild(frag);
  }
  function updateSyncStatus(state) {
    if (syncing || state === 'syncing') {
      syncStatus.textContent = 'Синхронизация…';
      syncStatus.className = 'status-pill status-sync';
      return;
    }
    if (state === 'error' || entries.some((e) => e.syncStatus === 'error')) {
      syncStatus.textContent = 'Ошибка синхронизации';
      syncStatus.className = 'status-pill status-error';
      return;
    }
    const pendingCount = outbox.length;
    if (pendingCount > 0) {
      syncStatus.textContent = `Ожидает отправки: ${pendingCount}`;
      syncStatus.className = 'status-pill status-offline';
      return;
    }
    if (meta.lastSyncAt) {
      const t = new Date(meta.lastSyncAt);
      syncStatus.textContent = 'Синхронизировано ' + t.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    } else {
      syncStatus.textContent = 'Готово к синхронизации';
    }
    syncStatus.className = 'status-pill status-online';
  }

  function compareEntries(a, b) {
    return (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || '') || (a.updatedAt || '').localeCompare(b.updatedAt || '');
  }

  function groupByDate(items) {
    const map = new Map();
    for (const item of items) {
      if (!map.has(item.date)) map.set(item.date, []);
      map.get(item.date).push(item);
    }
    return map;
  }

  function formatDate(isoDate) {
    const [y, m, d] = (isoDate || '').split('-');
    if (!y || !m || !d) return isoDate || '';
    return `${d}.${m}`;
  }

  function weekdayLabel(isoDate) {
    const dt = new Date(isoDate + 'T00:00:00');
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleDateString('ru-RU', { weekday: 'long' });
  }

  function plural(n, one, few, many) {
    const mod10 = n % 10, mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  function getSelectedType() {
    const checked = document.querySelector('input[name="type"]:checked');
    return checked ? checked.value : 'training';
  }
  function setSelectedType(type) {
    const input = document.querySelector(`input[name="type"][value="${CSS.escape(type)}"]`);
    if (input) input.checked = true;
  }
  function defaultColorFor(type) { return (TYPE_CONFIG[type] || TYPE_CONFIG.training).color; }
  function getTypeLabel(type) { return (TYPE_CONFIG[type] || TYPE_CONFIG.training).label; }
  function normalizeColor(value) { return /^#[0-9a-fA-F]{6}$/.test(value || '') ? value.toLowerCase() : ''; }
  function makeId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function isAutoDeviceLabel(value) {
    return /^(Win32|Win64|MacIntel|Linux|iPhone|iPad|Android|device)-[a-z0-9]+$/i.test(String(value || '').trim());
  }

  function getDeviceLabel() {
    return (navigator.platform || 'device') + '-' + Math.random().toString(36).slice(2, 6);
  }

  function setDefaultDateTime() {
    const now = new Date();
    dateInput.value = localDateValue(now);
    const mins = now.getMinutes();
    const rounded = new Date(now.getTime());
    rounded.setMinutes(mins + (30 - (mins % 30 || 30)), 0, 0);
    timeInput.value = `${String(rounded.getHours()).padStart(2, '0')}:${String(rounded.getMinutes()).padStart(2, '0')}`;
    colorInput.value = defaultColorFor(getSelectedType());
  }

  function localDateValue(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function persist() {
    saveJSON(STORAGE_KEY, entries);
    saveJSON(OUTBOX_KEY, outbox);
    saveJSON(SETTINGS_KEY, settings);
    saveJSON(META_KEY, meta);
  }
  function loadJSON(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
  }
  function saveJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.error('Storage error', e); showToast('Не удалось сохранить данные в браузере.'); }
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
  }

  function escapeHTML(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function escapeAttr(str) { return escapeHTML(str).replace(/`/g, '&#96;'); }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      reg.update().catch(() => {});
    } catch (e) {
      console.warn('SW registration failed', e);
    }
  }
})();
