import { readZip } from '../oge13/src/zip.js';
import { checkShort, checkOffice, checkSpreadsheet, checkRobot, checkPython, MAX_POINTS } from './grading.js?dec26';
import { CLASSWORK_ENDPOINT, loadAssignment, storeAssignment, classworkRequest, classworkFile, fileForTransfer, classLinkKey, studentDevice } from './classwork.js?release=class-picker';

const app = document.querySelector('#app');
const dialog = document.querySelector('#finish-dialog');
const slots = Array.from({ length: 16 }, (_, i) => i + 1);
const taskCodes = [...slots.filter((n) => n !== 13).map(String), '13.1', '13.2'];
const sourceUrl = 'https://cloud.mail.ru/public/f3r7/86c43bpwB';
const keyPrefix = 'oge-statgrad:2026-10-13:';
const contentUrl = new URL('./content/', import.meta.url);
const max = MAX_POINTS.reduce((sum, points) => sum + points, 0);
const urlCache = new Map();

let archive;
let manifest;
let hosted = false;
let variant;
let state;
let review = null;
let busy = false;
let assignment = null;
let sending = false;
const classworkMode = Boolean(CLASSWORK_ENDPOINT);
const classKey = classworkMode ? classLinkKey() : '';
let availableClasses = [];
let privateEntries;
let previewKeys = null;
let preview = null;

function html(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function packageStorage(mode, file) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('oge-statgrad', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('packages');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('packages', mode);
      const store = tx.objectStore('packages');
      const action = mode === 'readwrite' ? store.put(file, 'october-2026') : store.get('october-2026');
      tx.oncomplete = () => { db.close(); resolve(action.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

const storageKey = (code, attempt = assignment) => keyPrefix + (attempt ? 'attempt:' + attempt.attempt : code);

function readState(code, attempt) {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(code, attempt)));
    if (saved && slots.includes(saved.slot)) return saved;
  } catch { /* Start again if storage is unavailable. */ }
  return { slot: 1, subtype: '13.1', answers: {}, submissions: {}, programs: {}, finished: false };
}

function save() {
  try { localStorage.setItem(storageKey(variant.code), JSON.stringify(state)); }
  catch { /* This attempt still works in the current tab. */ }
}

function validatePackage(data, entries) {
  if (data?.format !== 1 || data.id !== '2026-10-13' || !Array.isArray(data.variants) || !data.variants.length
      || !data.assets || !data.presentation || !data.document) return false;
  if (new Set(data.variants.map(({ code }) => code)).size !== data.variants.length) return false;
  return data.variants.every((item, index) =>
    typeof item.code === 'string' && /^[а-яёa-z0-9-]{2,40}$/iu.test(item.code)
    && item.answers?.length === 12
    && item.answers.every((keys) => Array.isArray(keys) && keys.length && keys.every((key) => typeof key === 'string'))
    && item.python?.length === 3 && ['between', 'below'].includes(item.robot) && item.spreadsheet
    && entries.has(item.pdf ?? 'variants/' + (index + 1) + '.pdf')
    && taskCodes.every((code) => {
      const task = item.tasks?.[code];
      return task?.pages?.length && task.pages.length === task.text?.length
        && task.pages.every((page) => typeof page === 'string' && page.startsWith('pages/') && entries.has(page));
    }))
    && ['11', '12', '13.1', '14'].every((code) => entries.has('assets/' + data.assets[code]?.[0]));
}

async function openPackage(file) {
  if (file.size > 80 * 1024 * 1024) throw new Error('Комплект должен быть меньше 80 МБ.');
  const entries = readZip(new Uint8Array(await file.arrayBuffer()));
  const entry = entries.get('manifest.json');
  if (!entry) throw new Error('Выберите готовый комплект СтатГрад, а не архив исходных материалов.');
  const data = JSON.parse(await entry.text());
  if (!validatePackage(data, entries)) throw new Error('В комплекте не хватает файлов или вариантов.');
  for (const promise of urlCache.values()) promise.then(URL.revokeObjectURL, () => {});
  urlCache.clear();
  archive = entries;
  manifest = data;
  hosted = false;
}

function hostedUrl(path) {
  const parts = path.split('/');
  if (parts.some((part) => !/^[a-z0-9][a-z0-9.-]*$/i.test(part))) throw new Error('Неверный путь к материалам.');
  return new URL(parts.join('/'), contentUrl);
}

async function openHosted() {
  const response = await fetch(hostedUrl('manifest.json'), { cache: 'no-cache' });
  if (!response.ok) return false;
  const data = await response.json();
  const files = new Set(data.hostedFiles);
  if (classworkMode) {
    if (data?.protected !== true || !Array.isArray(data.variants) || !data.variants.length || !data.assets) return false;
    if (!data.variants.every(({ code, sealed }) => typeof code === 'string' && /^sealed\/[a-z0-9-]+\.bin$/.test(sealed) && files.has(sealed))) return false;
  } else if (!validatePackage(data, files)) return false;
  manifest = data;
  archive = {
    get(path) {
      if (!files.has(path)) throw new Error('Файл отсутствует в комплекте.');
      return {
        async read() {
          const file = await fetch(hostedUrl(path));
          if (!file.ok) throw new Error('Файл не удалось загрузить. Попробуйте ещё раз.');
          return new Uint8Array(await file.arrayBuffer());
        },
      };
    },
  };
  hosted = true;
  return true;
}

function assetUrl(path, type) {
  const entry = privateEntries?.get(path);
  if (hosted && !entry) return Promise.resolve(hostedUrl(path).href);
  if (!urlCache.has(path)) {
    urlCache.set(path, (entry ?? archive.get(path)).read().then((bytes) => URL.createObjectURL(new Blob([bytes], { type }))));
  }
  return urlCache.get(path);
}

function clearVariantFiles() {
  privateEntries = null;
  for (const promise of urlCache.values()) promise.then(URL.revokeObjectURL, () => {});
  urlCache.clear();
}

function showCatalog(message = '') {
  variant = null;
  assignment = null;
  previewKeys = null;
  preview = null;
  clearVariantFiles();
  const cards = (classworkMode ? [] : manifest?.variants ?? []).map((item, index) => {
    const label = readState(item.code, null).finished ? 'Посмотреть результат' : 'Открыть вариант';
    const number = index + 1;
    return '<button class="topic" type="button" data-variant="' + number + '">'
      + '<strong>Вариант ' + number + '</strong><small>' + html(item.code) + ' · ' + label + '</small></button>';
  }).join('');
  const savedAssignment = CLASSWORK_ENDPOINT && loadAssignment();
  const classForm = CLASSWORK_ENDPOINT && manifest
    ? savedAssignment
      ? '<div class="actions classwork-entry"><button class="primary" type="button" data-classwork-resume>Открыть работу класса</button></div>'
      : availableClasses.length
        ? '<form id="classwork-start" class="classwork-entry"><h2>Работа класса</h2>'
          + '<label>Действие <select name="entryMode"><option value="start">Начать новую работу</option>'
          + '<option value="resume">Продолжить по коду</option><option value="reopen">Пересдать с кодом учителя</option></select></label>'
          + '<label>Класс <select name="group" required>'
          + (availableClasses.length > 1 ? '<option value="">Выберите класс</option>' : '')
          + availableClasses.map((group) => '<option>' + html(group) + '</option>').join('')
          + '</select></label>'
          + '<label>Номер рабочего места <input name="seatNumber" type="text" inputmode="numeric" pattern="[1-9][0-9]{0,2}" required maxlength="3" autocomplete="off"></label>'
          + '<label>Фамилия и имя <input name="studentName" required maxlength="100" autocomplete="off"></label>'
          + '<div data-entry-code-label hidden><label><span>Код продолжения</span> <input name="entryCode" type="password" inputmode="numeric" required autocomplete="off" disabled></label></div>'
          + '<button class="primary" type="submit">Получить вариант</button></form>'
        : ''
    : '';
  app.innerHTML = '<div class="shell"><section class="workspace statgrad-card" aria-labelledby="section-title">'
    + '<h1 id="section-title">Работы СтатГрад 2026</h1><p class="muted">Информатика, 9 класс · 13 октября и 3 декабря 2026 года</p>'
    + classForm
    + (classworkMode && manifest ? '<details class="statgrad-caption"><summary>Посмотреть все варианты</summary>'
      + '<form id="preview-start" class="classwork-entry"><label>PIN-код <input name="pin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="off"></label>'
      + '<button class="secondary" type="submit">Открыть список</button></form><p id="preview-status" role="status"></p></details>' : '')
    + (manifest && !classworkMode ? '<div class="topics variant-list">' + cards + '</div>' : '')
    + (hosted || classworkMode ? '' : '<div class="package-picker"><label for="package"><strong>' + (manifest ? 'Заменить комплект' : 'Загрузить комплект СтатГрад (.zip)') + '</strong></label>'
    + '<input type="file" id="package" accept=".zip,application/zip"></div>'
    + '<p class="muted">' + (manifest ? 'Комплект загружен. Условия и решения хранятся в этом браузере.' : 'Выберите ZIP-комплект тренажёра, полученный от преподавателя. Распаковывать его не нужно.') + '</p>')
    + '<p id="statgrad-status" class="statgrad-status" role="status">' + html(message) + '</p>'
    + (classworkMode ? '' : '<a href="' + sourceUrl + '" target="_blank" rel="noopener">Папка с исходными материалами</a>')
    + '</section></div>';
}

function setVariant(number, unlocked) {
  if (classworkMode && (!assignment || !unlocked)) return;
  const item = unlocked ?? manifest?.variants[number - 1];
  if (!item) return;
  variant = item;
  state = readState(item.code, assignment);
  review = null;
  history.replaceState(null, '', assignment ? './?classwork=1' : './?variant=' + number);
  render();
}

async function openSealedVariant(number, contentKey) {
  const { code, sealed } = manifest.variants[number - 1];
  if (typeof contentKey !== 'string') throw new Error('Не удалось получить материалы. Попробуйте ещё раз.');
  const bytes = await archive.get(sealed).read();
  const keyBytes = Uint8Array.from(atob(contentKey), (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  const decoded = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
  const entries = readZip(new Uint8Array(decoded));
  const data = JSON.parse(await entries.get('variant.json').text());
  if (data.variant?.code !== code || !data.presentation || !data.document
      || !taskCodes.every((code) => data.variant.tasks?.[code]?.pages.every((page) => entries.has(page)))) {
    throw new Error('Не удалось открыть материалы. Сообщите учителю.');
  }
  return { entries, data };
}

async function openAssignment(item) {
  if (!item) throw new Error('Сначала получите вариант.');
  const number = manifest?.variants.findIndex(({ code }) => code === item.variant) + 1;
  if (!(number > 0)) throw new Error('Вариант пока не опубликован в тренажёре. Сообщите учителю.');
  let response = item;
  if (!Object.hasOwn(item, 'expiresAt') || !item.contentKey) {
    response = await classworkRequest('content', { attempt: item.attempt, token: item.token });
    item = { ...item, contentKey: response.contentKey, expiresAt: statgradExpiresAt(response) };
    storeAssignment(item);
  }
  const { entries, data } = await openSealedVariant(number, response.contentKey);
  privateEntries = entries;
  manifest.presentation = data.presentation;
  manifest.document = data.document;
  assignment = item;
  setVariant(number, data.variant);
  if (state.finished && !state.received) void syncClasswork();
}

function statgradExpiresAt({ deadline, serverTime }) {
  return Number.isFinite(deadline) && Number.isFinite(serverTime) ? Date.now() + Math.max(0, deadline - serverTime) : null;
}

app.addEventListener('submit', async (event) => {
  const isPreview = event.target.id === 'preview-start';
  if (!isPreview && event.target.id !== 'classwork-start') return;
  event.preventDefault();
  if (busy) return;
  const status = document.querySelector(isPreview ? '#preview-status' : '#statgrad-status');
  const data = new FormData(event.target);
  const button = event.target.querySelector('button');
  busy = true;
  button.disabled = true;
  status.textContent = isPreview ? 'Проверяю PIN…' : 'Получаю вариант…';
  try {
    if (isPreview) {
      const { contentKeys } = await classworkRequest('preview', { pin: data.get('pin') });
      if (!contentKeys || !manifest.variants.some(({ code }) => typeof contentKeys[code] === 'string')) {
        throw new Error('Материалы для просмотра пока не опубликованы.');
      }
      previewKeys = contentKeys;
      renderPreview();
      return;
    }
    const action = data.get('entryMode');
    const { draft, ...result } = await classworkRequest(action, {
      classKey, group: data.get('group'), device: studentDevice(),
      seat: data.get('seatNumber'), name: data.get('studentName'),
      ...(action === 'start' ? {} : { code: data.get('entryCode') }),
    });
    if (draft) localStorage.setItem(storageKey(result.variant, result), JSON.stringify(draft));
    if (Number.isFinite(result.deadline)) result.expiresAt = statgradExpiresAt(result);
    storeAssignment(result);
    await openAssignment(result);
  } catch (error) {
    const message = error.message || (isPreview ? 'Не удалось открыть список.' : 'Не удалось получить вариант.');
    if (!isPreview && loadAssignment()) showCatalog(message);
    else status.textContent = message;
  } finally { busy = false; button.disabled = false; }
});

function taskCode(slot) {
  return slot === 13 ? state.subtype : String(slot);
}

function completeSlot(slot) {
  return slot <= 12 ? Boolean(state.answers[slot]?.trim()) : Boolean(state.submissions[taskCode(slot)]);
}

function pointsAt(slot) {
  if (state.received?.length === 16) return state.received[slot - 1];
  if (slot <= 12) return assignment ? 0 : Number(checkShort(state.answers[slot], variant.answers[slot - 1]));
  return state.submissions[taskCode(slot)]?.score ?? 0;
}

function sourceMarkup(code, item = variant) {
  const task = item.tasks[code];
  const asset = (item.assets ?? manifest.assets)[code];
  return '<div class="statgrad-materials">' + (asset ? '<button type="button" class="secondary" data-download="' + code + '">Скачать ' + html(asset[1]) + '</button>' : '') + '</div>'
    + task.pages.map((path, i) => '<img class="statgrad-task" data-image="' + html(path) + '" alt="Условие задания ' + code + ', часть ' + (i + 1) + '">').join('')
    + '<details class="statgrad-caption"><summary>Текст условия</summary><p class="statgrad-text">' + html(task.text.join('\n\n')) + '</p></details>';
}

function loadTaskImages(fallback) {
  for (const img of app.querySelectorAll('[data-image]')) {
    assetUrl(img.dataset.image, 'image/png').then((url) => { img.src = url; }).catch(() => { img.alt = fallback; });
  }
}

function renderPreview() {
  const cards = manifest.variants.map(({ code }, index) => typeof previewKeys[code] === 'string'
    ? '<button class="topic" type="button" data-preview-variant="' + (index + 1) + '">Вариант ' + (index + 1) + '</button>' : '').join('');
  const tasks = slots.flatMap((slot) => slot === 13 ? ['13.1', '13.2'] : [String(slot)]);
  app.innerHTML = '<div class="shell"><section class="workspace statgrad-card"><h1>'
    + (preview ? 'Вариант ' + preview.number : 'Все варианты СтатГрада') + '</h1>'
    + '<div class="actions"><button type="button" class="secondary" '
    + (preview ? 'data-preview-list>Все варианты' : 'data-preview-exit>Закрыть просмотр') + '</button></div>'
    + (preview ? '<nav class="question-nav variant-list" aria-label="Задания варианта">' + tasks.map((code) =>
      '<button type="button" data-preview-task="' + code + '" aria-label="Задание ' + code + '"'
      + (code === preview.task ? ' class="current" aria-current="step"' : '') + '>' + code + '</button>').join('')
      + '</nav><h2 tabindex="-1" id="task-title">Задание ' + preview.task + '</h2>' + sourceMarkup(preview.task, preview.item)
      : '<div class="topics variant-list">' + cards + '</div>')
    + '<p id="statgrad-status" role="status"></p></section></div>';
  if (preview) loadTaskImages('Изображение не загрузилось. Откройте текст условия.');
}

function workingMarkup(slot, code) {
  if (slot <= 12) return '<div class="answer-row statgrad-work"><label>Краткий ответ<input id="short-answer" autocomplete="off" spellcheck="false" maxlength="160" value="'
    + html(state.answers[slot]) + '"></label></div>';
  if (slot >= 15) return '<div class="statgrad-work"><label for="program">' + (slot === 15 ? 'Алгоритм Робота (Кумир)' : 'Программа на Python') + '</label>'
    + '<textarea id="program" maxlength="50000" spellcheck="false">' + html(state.programs[code]) + '</textarea>'
    + '<button class="primary" type="button" data-submit>Сдать решение</button></div>';
  const format = code === '13.1' ? '.odp' : code === '13.2' ? '.odt' : '.ods,.xlsx';
  return '<div class="statgrad-work solution-picker"><label for="solution">Файл решения (' + format.replace(',', ' или ') + ')</label>'
    + '<input type="file" id="solution" accept="' + format + '">'
    + '<p><button class="primary" type="button" data-submit>Сдать решение</button></p></div>';
}

function reviewMarkup(slot, code) {
  if (slot <= 12) return '<div class="inline-note statgrad-review"><strong>' + (pointsAt(slot) ? 'Верно' : 'Ответ не засчитан') + '</strong>'
    + '<p>Ваш ответ — ' + html(state.answers[slot] || 'пусто') + '.</p>'
    + (assignment ? '' : '<p>Ключ — ' + html(variant.answers[slot - 1].join(' / ')) + '.</p>') + '</div>';
  const result = state.submissions[code];
  if (!result) return '<p class="inline-note statgrad-review">Решение не сдано.</p>';
  return '<div class="inline-note statgrad-review"><strong>' + result.score + ' из ' + MAX_POINTS[slot - 1] + ' баллов'
    + (result.preliminary ? ' · предварительно' : '') + '</strong>'
    + '<ul>' + result.notes.map((note) => '<li>' + html(note) + '</li>').join('') + '</ul></div>';
}

function resultMarkup() {
  if (assignment && !state.received) {
    return '<h2>Работа завершена</h2><p id="classwork-send" role="status">Работа сохранена в этом браузере и ожидает отправки.</p>'
      + '<button type="button" class="secondary" data-send-retry>Отправить повторно</button>';
  }
  const total = slots.reduce((sum, slot) => sum + pointsAt(slot), 0);
  return '<p class="tag">Итог работы</p><h2>' + total + ' из ' + max + ' баллов</h2>'
    + (state.submissions[state.subtype] ? '<p class="muted">Балл за №13 предварительный. Смысл и оформление работы может уточнить преподаватель.</p>' : '')
    + '<div class="result">' + slots.map((slot) => {
      const points = pointsAt(slot);
      const limit = MAX_POINTS[slot - 1];
      return '<button type="button" data-go="' + slot + '" class="' + (points === limit ? 'correct' : 'wrong') + '">'
        + '<strong>№' + slot + '</strong><small>' + points + ' из ' + limit + '</small></button>';
    }).join('') + '</div>'
    + (assignment
      ? '<p id="classwork-send" role="status">' + (state.received ? 'Работа сохранена в ведомости.' : 'Работа сохранена в этом браузере и ожидает отправки.') + '</p>'
        + '<div class="actions statgrad-result-actions"><button type="button" class="secondary" data-send-retry' + (state.received ? ' hidden' : '') + '>Отправить повторно</button>'
        + '<button type="button" class="secondary" data-classwork-next' + (state.received ? '' : ' hidden') + '>Следующая работа</button></div>'
      : '<div class="actions statgrad-result-actions"><button type="button" class="secondary" data-reset>Пройти заново</button></div>');
}

async function uploadClassworkFiles(current, attemptState, tasks) {
  const files = attemptState.fileIds ??= {};
  for (const task of tasks) {
    if (!attemptState.submissions[task]?.hasFile || files[task]) continue;
    const file = await classworkFile(current.attempt, task);
    if (!file) throw new Error('Файл решения отсутствует в браузере. Сообщите учителю.');
    const result = await classworkRequest('file', { attempt: current.attempt, token: current.token, task, ...await fileForTransfer(file) });
    if (!result.file) throw new Error('Ведомость не подтвердила приём файла.');
    files[task] = result.file;
    try { localStorage.setItem(storageKey(current.variant, current), JSON.stringify(attemptState)); } catch {}
  }
  return files;
}

function releaseClasswork(current) {
  storeAssignment(null);
  localStorage.removeItem(storageKey(current.variant, current));
  for (const task of ['13.1', '13.2', '14']) void classworkFile(current.attempt, task, null).catch(() => {});
}

function formatStatgradTime(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0')).join(':');
}

function tickStatgradTimer() {
  const timer = document.querySelector('#statgrad-timer');
  if (!timer || !assignment?.expiresAt || state.finished) return;
  const remaining = Math.max(0, Math.ceil((assignment.expiresAt - Date.now()) / 1000));
  timer.textContent = formatStatgradTime(remaining);
  if (!remaining && !busy) {
    if (dialog.open) { dialog.returnValue = ''; dialog.close(); }
    state.finished = true;
    save();
    review = null;
    render();
    void syncClasswork();
  }
}

async function pauseClasswork() {
  const current = assignment;
  const status = document.querySelector('#statgrad-status');
  const controls = app.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)');
  busy = true;
  for (const control of controls) control.disabled = true;
  status.textContent = 'Сохраняю работу в ведомости…';
  try {
    await uploadClassworkFiles(current, state, ['13.1','13.2','14']);
    const firstPartComplete = slots.slice(0, 12).every(completeSlot);
    const slot = state.slot <= 12 && firstPartComplete ? 13 : state.slot;
    const result = await classworkRequest('pause', { attempt: current.attempt, token: current.token, draft: { ...state, slot } });
    if (!result.saved || !/^\d{4}$/.test(result.resumeCode)) throw new Error('Ведомость не подтвердила сохранение.');
    releaseClasswork(current);
    showCatalog();
    app.innerHTML = '<div class="shell"><section class="workspace statgrad-card"><h1>Работа сохранена</h1>'
      + '<p>Код продолжения — <strong>' + html(result.resumeCode) + '</strong></p>'
      + (Number.isFinite(result.remainingMs) ? '<p>Осталось времени — ' + formatStatgradTime(Math.ceil(result.remainingMs / 1000)) + '.</p>' : '')
      + '<p>Запишите код. На следующем уроке выберите «Продолжить по коду».</p>'
      + '<button class="primary" type="button" data-pause-done>Вернуться к входу</button></section></div>';
  } catch (error) {
    status.textContent = 'Не удалось сохранить в ведомости. Ответы остались в браузере. ' + (error.message || '');
  } finally { busy = false; for (const control of controls) control.disabled = false; }
}

async function syncClasswork() {
  if (!assignment || !state.finished || state.received || sending) return;
  const current = assignment;
  const attemptState = state;
  const points = slots.map(pointsAt);
  const credentials = { attempt: current.attempt, token: current.token };
  const status = document.querySelector('#classwork-send');
  const retry = app.querySelector('[data-send-retry]');
  sending = true;
  if (retry) retry.disabled = true;
  if (status) status.textContent = 'Отправляю работу в ведомость…';
  try {
    const files = await uploadClassworkFiles(current, attemptState, [attemptState.subtype, '14']);
    const result = await classworkRequest('finish', {
      ...credentials, files, points, subtype: attemptState.subtype,
      answers: slots.slice(0, 12).map((slot) => attemptState.answers[slot] ?? ''),
      robot: attemptState.programs['15'] ?? '', python: attemptState.programs['16'] ?? '',
    });
    if (!result.saved || !Array.isArray(result.points) || result.points.length !== 16) {
      throw new Error('Ведомость не подтвердила приём работы.');
    }
    attemptState.received = result.points;
    try { localStorage.setItem(storageKey(current.variant, current), JSON.stringify(attemptState)); } catch {}
    if (assignment === current && state === attemptState) render();
    for (const task of ['13.1', '13.2', '14']) void classworkFile(current.attempt, task, null).catch(() => {});
  } catch (error) {
    if (status) status.textContent = 'Не удалось отправить. Ответы сохранены в браузере. ' + (error.message || '');
  } finally { sending = false; if (retry) retry.disabled = false; }
}

function updateStatus() {
  const status = document.querySelector('#statgrad-status');
  const submission = state.submissions[taskCode(state.slot)];
  if (status) status.textContent = submission ? 'Решение принято. Баллы появятся после завершения.' : '';
  const count = document.querySelector('#statgrad-progress');
  if (count) count.textContent = 'Сдано ' + slots.filter(completeSlot).length + ' из 16';
  const step = app.querySelector('[data-go="' + state.slot + '"]');
  step?.classList.toggle('answered', completeSlot(state.slot));
}

function render() {
  const slot = state.finished ? review : state.slot;
  const code = slot ? taskCode(slot) : '';
  const subtypeButtons = slot === 13 && !state.finished
    ? '<div class="actions strategy" aria-label="Выберите одно задание">' + ['13.1', '13.2'].map((type, i) =>
      '<button class="' + (code === type ? 'primary' : 'secondary') + '" type="button" aria-pressed="' + (code === type)
      + '" data-subtype="' + type + '">' + type + ' · ' + ['Презентация', 'Текстовый документ'][i] + '</button>').join('') + '</div>' : '';
  const navigation = state.finished
    ? (slot ? '<button type="button" class="secondary" data-results>К общему результату</button>' : '')
    : '<div class="bottom"><button type="button" class="secondary" data-go="' + (slot - 1) + '"' + (slot === 1 ? ' disabled' : '') + '>Предыдущее</button>'
      + '<button type="button" class="secondary" data-go="' + (slot + 1) + '"' + (slot === 16 ? ' disabled' : '') + '>Следующее</button></div>';
  const examTitle = assignment ? 'СтатГрад · Работа класса' : 'СтатГрад · Вариант ' + (manifest.variants.indexOf(variant) + 1);
  const examDetails = assignment ? html(assignment.group) + ' · место №' + html(assignment.seat) : html(variant.code) + (variant.assets ? ' · 3 декабря 2026 года' : ' · 13 октября 2026 года');
  app.innerHTML = '<div class="shell"><header class="exam-header"><div><h1>' + examTitle + '</h1>'
    + '<p class="muted">' + examDetails + '</p></div><div class="actions">'
    + (assignment?.expiresAt && !state.finished ? '<span id="statgrad-timer" class="timer" role="timer" aria-label="Оставшееся время"></span>' : '')
    + '<button type="button" class="secondary" data-catalog>' + (assignment ? 'К входу' : 'Все варианты') + '</button>'
    + (assignment ? '' : '<button type="button" class="secondary" data-pdf>Открыть PDF варианта</button>')
    + (assignment && !state.finished ? '<button type="button" class="secondary" data-pause>Сохранить до следующего урока</button>' : '')
    + (state.finished ? '' : '<button type="button" class="primary" data-finish>Завершить работу</button>') + '</div></header>'
    + '<div class="layout"><aside class="panel"><h2>Задания</h2><nav class="question-nav" aria-label="Номера заданий">'
    + slots.map((n) => '<button type="button" data-go="' + n + '" aria-label="Задание ' + n + '" class="'
      + (n === slot ? 'current ' : '') + (completeSlot(n) ? 'answered' : '') + '"' + (n === slot ? ' aria-current="step"' : '') + '>' + n + '</button>').join('')
    + '</nav><p id="statgrad-progress">Сдано ' + slots.filter(completeSlot).length + ' из 16</p></aside><section class="workspace" aria-label="Рабочая область">'
    + (slot ? '<h2 tabindex="-1" id="task-title">Задание ' + code + '</h2>' + subtypeButtons
      + sourceMarkup(code) + (state.finished ? reviewMarkup(slot, code) : workingMarkup(slot, code))
      + '<p id="statgrad-status" class="statgrad-status" role="status"></p>' : resultMarkup())
    + navigation + '</section></div></div>';
  loadTaskImages(assignment ? 'Изображение не загрузилось. Откройте текст условия.' : 'Изображение не загрузилось. Откройте PDF варианта.');
  if (!state.finished) updateStatus();
  tickStatgradTimer();
}

function download(url, filename) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
}

async function submit() {
  const code = taskCode(state.slot);
  const office = state.slot <= 14;
  const file = document.querySelector('#solution')?.files[0];
  const program = state.programs[code]?.trim();
  const status = document.querySelector('#statgrad-status');
  if (office ? !file : !program) {
    status.textContent = office ? 'Сначала выберите файл решения.' : 'Сначала введите программу.';
    return;
  }
  const fileLimit = assignment ? 8 : 35;
  if (file?.size > fileLimit * 1024 * 1024) {
    status.textContent = 'Размер файла решения должен быть не больше ' + fileLimit + ' МБ.';
    return;
  }
  busy = true;
  const controls = [...app.querySelectorAll('button:not(:disabled), input, textarea')];
  for (const control of controls) control.disabled = true;
  status.textContent = 'Принимаю решение…';
  try {
    let result;
    if (state.slot === 13) result = await checkOffice(code, file, manifest);
    else if (state.slot === 14) result = await checkSpreadsheet(file, await archive.get('assets/' + (variant.assets ?? manifest.assets)['14'][0]).read(), variant.spreadsheet);
    else if (state.slot === 15) result = checkRobot(program, variant.robot);
    else result = await checkPython(program, variant.python);
    if (assignment && file) {
      await classworkFile(assignment.attempt, code, file);
      if (state.fileIds) delete state.fileIds[code];
      result.hasFile = true;
    }
    state.submissions[code] = result;
    save();
    updateStatus();
  } catch (error) {
    status.textContent = error.message || 'Решение не удалось прочитать. Проверьте формат файла.';
  } finally {
    busy = false;
    for (const control of controls) control.disabled = false;
  }
}

app.addEventListener('change', async (event) => {
  if (event.target.name === 'entryMode' && event.target.form?.id === 'classwork-start') {
    const action = event.target.value;
    const form = event.target.form;
    const code = form.elements.entryCode;
    const label = form.querySelector('[data-entry-code-label]');
    const length = action === 'resume' ? 4 : 6;
    label.hidden = code.disabled = action === 'start';
    label.querySelector('span').textContent = action === 'resume' ? 'Код продолжения' : 'Код учителя';
    code.pattern = '[0-9]{' + length + '}';
    code.maxLength = length;
    code.value = '';
    form.querySelector('button').textContent = { start: 'Получить вариант', resume: 'Продолжить работу', reopen: 'Открыть для пересдачи' }[action];
    return;
  }
  if (classworkMode || event.target.id !== 'package' || !event.target.files.length || busy) return;
  busy = true;
  const file = event.target.files[0];
  event.target.disabled = true;
  document.querySelector('#statgrad-status').textContent = 'Загружаю комплект…';
  try {
    await openPackage(file);
    const requested = Number(new URLSearchParams(location.search).get('variant'));
    showCatalog();
    if (requested) setVariant(requested);
    packageStorage('readwrite', file).catch(() => {});
  } catch (error) {
    showCatalog(error.message || 'Не удалось прочитать комплект.');
  } finally {
    busy = false;
  }
});

app.addEventListener('input', (event) => {
  if (!variant || state.finished || busy) return;
  const code = taskCode(state.slot);
  if (event.target.id === 'short-answer') state.answers[state.slot] = event.target.value;
  else if (event.target.id === 'program') {
    state.programs[code] = event.target.value;
    delete state.submissions[code];
  } else return;
  save();
  updateStatus();
});

app.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button || busy || button.disabled) return;
  const data = button.dataset;
  if ('pauseDone' in data) { showCatalog(); return; }
  if (data.variant) { setVariant(Number(data.variant)); return; }
  if ('classworkResume' in data) {
    busy = true;
    button.disabled = true;
    try { await openAssignment(loadAssignment()); }
    catch (error) { showCatalog(error.message || 'Не удалось открыть работу.'); }
    finally { busy = false; }
    return;
  }
  if (previewKeys) {
    const status = document.querySelector('#statgrad-status');
    if ('previewExit' in data) showCatalog();
    else if ('previewList' in data) { preview = null; clearVariantFiles(); renderPreview(); }
    else if (data.previewTask) { preview.task = data.previewTask; renderPreview(); document.querySelector('#task-title')?.focus(); }
    else if (data.previewVariant) {
      const number = Number(data.previewVariant);
      const code = manifest.variants[number - 1]?.code;
      busy = true;
      button.disabled = true;
      status.textContent = 'Открываю вариант…';
      try {
        const { entries, data: opened } = await openSealedVariant(number, previewKeys[code]);
        clearVariantFiles();
        privateEntries = entries;
        preview = { number, item: opened.variant, task: '1' };
        renderPreview();
      } catch (error) {
        status.textContent = error.message || 'Не удалось открыть вариант.';
      } finally { busy = false; button.disabled = false; }
    } else if (data.download && preview) {
      const [path, name] = (preview.item.assets ?? manifest.assets)[data.download];
      download(await assetUrl('assets/' + path, 'application/octet-stream'), name);
    }
    return;
  }
  if (!variant) return;
  if ('sendRetry' in data) {
    await syncClasswork();
  } else if ('pause' in data && assignment && !state.finished) {
    await pauseClasswork();
  } else if ('classworkNext' in data) {
    releaseClasswork(assignment);
    showCatalog();
  } else if (data.go) {
    if (assignment && state.finished && !state.received) return;
    if (state.finished) review = Number(data.go);
    else { state.slot = Number(data.go); save(); }
    render();
    document.querySelector('#task-title')?.focus();
  } else if (data.subtype) {
    state.subtype = data.subtype;
    save();
    render();
  } else if ('catalog' in data) {
    if (assignment && state.received) releaseClasswork(assignment);
    history.replaceState(null, '', './');
    showCatalog();
  } else if ('results' in data) {
    review = null;
    render();
  } else if ('finish' in data || 'reset' in data) {
    const reset = 'reset' in data;
    dialog.returnValue = '';
    dialog.dataset.mode = reset ? 'reset' : 'finish';
    dialog.querySelector('h2').textContent = reset ? 'Начать новую попытку?' : 'Завершить работу?';
    dialog.querySelector('#finish-text').textContent = reset ? 'Ответы текущей попытки будут сброшены.'
      : 'Сдано ' + slots.filter(completeSlot).length + ' из 16 заданий. После завершения откроется результат.';
    dialog.querySelector('[value="finish"]').textContent = reset ? 'Начать заново' : 'Показать результат';
    dialog.showModal();
  } else if ('submit' in data) {
    await submit();
  } else if (data.download || 'pdf' in data) {
    const status = document.querySelector('#statgrad-status');
    try {
      if (data.download) {
        const [path, name] = (variant.assets ?? manifest.assets)[data.download];
        download(await assetUrl('assets/' + path, 'application/octet-stream'), name);
      } else if (!assignment) {
        const code = variant.code;
        const path = variant.pdf ?? 'variants/' + (manifest.variants.indexOf(variant) + 1) + '.pdf';
        download(await assetUrl(path, 'application/pdf'), code + '.pdf');
      }
    } catch {
      if (status) status.textContent = 'Файл не удалось открыть. Попробуйте загрузить комплект заново.';
    }
  }
});

dialog.addEventListener('close', () => {
  if (dialog.returnValue !== 'finish' || !variant) return;
  if (dialog.dataset.mode === 'reset') {
    state = { slot: 1, subtype: '13.1', answers: {}, submissions: {}, programs: {}, finished: false };
  } else state.finished = true;
  save();
  review = null;
  render();
  if (assignment) void syncClasswork();
});

const requested = Number(new URLSearchParams(location.search).get('variant'));
app.innerHTML = '<div class="shell"><p role="status">Загружаю СтатГрад…</p></div>';
try {
  await openHosted();
} catch { /* Continue with a locally selected archive. */ }
if (!archive && !classworkMode) {
  try {
    const previous = await packageStorage('readonly');
    if (previous) await openPackage(previous);
  } catch { /* The archive can be selected again. */ }
}
let catalogMessage = classworkMode && !archive ? 'Материалы временно недоступны. Обновите страницу.' : '';
if (classworkMode && archive) {
  try {
    const result = await classworkRequest('classes', { classKey });
    availableClasses = result.classes;
    if (!availableClasses.length) catalogMessage = 'Классы пока не добавлены. Сообщите учителю.';
  } catch (error) { catalogMessage = error.message || 'Не удалось загрузить список классов.'; }
}
showCatalog(catalogMessage);
if (classworkMode && loadAssignment()) {
  try { if (manifest) await openAssignment(loadAssignment()); }
  catch (error) { showCatalog(error.message); }
} else if (!classworkMode && requested) setVariant(requested);
globalThis.addEventListener?.('online', () => { if (assignment) void syncClasswork(); });
if (classworkMode) setInterval(tickStatgradTimer, 1000);
