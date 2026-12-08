import { chars, inspect, toReading, generator, entryKey, parseBackup, dictionaryRow } from './core.js';
import { getHistory, addCard, clearHistory } from './storage.js';

const $ = id => document.getElementById(id);
const initialOriginal = '今日の天気は雨でした';
const initialReading = 'きょうのてんきはあめでした';
function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}
function store(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    $('storage-status').textContent = '端末への保存に失敗しました。空き容量やブラウザの設定を確認してください。';
    return false;
  }
}

let settings = load('ryakugo-settings', {
  original: initialOriginal, reading: initialReading, length: 4, mode: 'random', index: 0, theme: 'system'
});
let entries = load('ryakugo-dictionary', []);
let active = null;
let revision = 0;
let conversion = 0;
let convertTimer;
let generationTimer;
let tokenizer;
let busy = false;
let allowHistoryStorage = true;
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const dark = matchMedia('(prefers-color-scheme: dark)');
const bookmark = '<svg viewBox="0 0 20 22" aria-hidden="true"><path d="M5 3h10a1 1 0 0 1 1 1v15l-6-4-6 4V4a1 1 0 0 1 1-1Z"/></svg>';

function route() {
  const dictionary = location.hash === '#dictionary';
  $('generate').hidden = dictionary;
  $('dictionary').hidden = !dictionary;
  if (!dictionary) $('data-menu').open = false;
  for (const page of ['generate', 'dictionary']) {
    const link = $('nav-' + page);
    if (page === (dictionary ? 'dictionary' : 'generate')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (dictionary) renderDictionary();
}
window.addEventListener('hashchange', route);

function theme() {
  const enabled = settings.theme === 'dark' || (settings.theme === 'system' && dark.matches);
  document.documentElement.dataset.theme = enabled ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = enabled ? '#17231f' : '#f5f4ee';
  $('theme').textContent = enabled ? '☀' : '☾';
  $('theme').setAttribute('aria-label', enabled ? 'ライトモードに切り替え' : 'ダークモードに切り替え');
}
dark.addEventListener('change', theme);
$('theme').onclick = () => {
  settings.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  store('ryakugo-settings', settings);
  theme();
};

function readingInfo() {
  return inspect($('reading').value);
}
function refreshFields() {
  const { letters } = readingInfo();
  const length = Number($('length').value);
  $('source-count').textContent = letters.length + '文字';
  $('clear-input').disabled = !$('original').value && !$('reading').value;
  $('length').max = Math.max(1, letters.length);
  $('less').disabled = length <= 1;
  $('more').disabled = length >= letters.length;
}

function syncSettings() {
  settings.original = $('original').value;
  settings.reading = $('reading').value;
  settings.length = $('length').value;
  settings.mode = new FormData($('settings')).get('mode');
  store('ryakugo-settings', settings);
  refreshFields();
}

function keyFor(original, reading, size, mode) {
  return JSON.stringify([original, reading, size, mode]);
}

function settingsChanged() {
  revision++;
  busy = false;
  active = null;
  settings.index = 0;
  syncSettings();
  $('settings-status').textContent = '';
  renderCard();
}

function paintReading(container, reading, positions) {
  const picked = new Set(positions);
  const fragment = document.createDocumentFragment();
  let plain = '';
  chars(reading).forEach((letter, index) => {
    if (!picked.has(index)) {
      plain += letter;
      return;
    }
    if (plain) fragment.append(plain);
    plain = '';
    const mark = document.createElement('mark');
    mark.textContent = letter;
    fragment.append(mark);
  });
  if (plain) fragment.append(plain);
  container.replaceChildren(fragment);
}

function currentEntry() {
  const candidate = active?.cards[active.index];
  return candidate && { word: candidate.word, positions: candidate.positions,
    original: active.original, reading: active.reading,
    length: active.size, mode: active.mode };
}
function renderCard(direction = 0) {
  const entry = currentEntry();
  const saved = !!entry && entries.some(item => entryKey(item) === entryKey(entry));
  $('word').textContent = entry?.word ?? (busy ? '生成中…' : '略語がここに表示されます');
  $('word').toggleAttribute('data-empty', !entry);
  $('word').toggleAttribute('data-long', (entry?.length ?? 0) > 7);
  $('position').textContent = entry ? (active.index + 1) + ' / ' + active.cards.length : '';
  $('card-original').textContent = entry?.original ?? '';
  $('highlight').replaceChildren();
  if (entry) paintReading($('highlight'), entry.reading, entry.positions);
  $('source-count').title = '抽出できるひらがなの文字数';
  $('prev').disabled = busy || !entry || active.index <= 0;
  $('next').disabled = busy || !entry || (active.exhausted && active.index === active.cards.length - 1);
  $('reset').disabled = busy || !active?.cards.length;
  for (const id of ['save', 'card-save']) {
    const button = $(id);
    button.disabled = !entry;
    button.innerHTML = bookmark + (id === 'save' ? '<span>保存</span>' : '');
    button.setAttribute('aria-label', saved ? 'ブックマークを解除' : 'ブックマークに保存');
    button.setAttribute('aria-pressed', String(saved));
  }
  $('result-status').textContent = active?.message ?? '';
  if (direction && entry && !motion.matches) {
    $('card').getAnimations().forEach(animation => animation.cancel());
    $('card').animate([{ transform: 'translateX(' + (direction * 15) + 'px)', opacity: .78 },
      { transform: 'translateX(0)', opacity: 1 }], { duration: 170, easing: 'ease-out' });
  }
}

function reportHistoryError() {
  allowHistoryStorage = false;
  $('storage-status').textContent = '閲覧履歴を端末に保存できません。この画面を開いている間は生成と閲覧を続けられます。';
}

async function start(restore = false, scroll = false, forceNew = false) {
  const { letters, invalid } = readingInfo();
  const original = $('original').value;
  const size = Number($('length').value);
  const mode = new FormData($('settings')).get('mode');
  const status = $('settings-status');
  if (!original.trim()) status.textContent = '元の文章を入力してください。';
  else if (invalid.length) status.textContent = 'ひらがな欄の「' + invalid.slice(0, 8).join('、') + '」の読み方を修正してください。';
  else if (!letters.length) status.textContent = '抽出できる文字がありません。ひらがなに変換するか、読み方を入力してください。';
  else if (!Number.isInteger(size) || size < 1) status.textContent = '略語の文字数を1以上の整数で指定してください。';
  else if (size > letters.length) status.textContent = '元の文章は' + letters.length + '文字です。文字数を減らしてください。';
  else status.textContent = '';
  if (status.textContent) return;

  const reading = letters.join('');
  const key = keyFor(original, reading, size, mode);
  if (busy) return;
  if (active?.key === key) {
    await navigate(1);
    return;
  }
  const token = ++revision;
  busy = true;
  renderCard();
  let history = [];
  if (allowHistoryStorage) {
    try { history = await getHistory(key); }
    catch { reportHistoryError(); }
  }
  if (token !== revision) return;
  active = { key, original, reading, size, mode, cards: history,
    seen: new Set(history.map(card => card.word)), index: restore
      ? Math.max(0, Math.min(Number(settings.index) || 0, history.length - 1))
      : Math.max(0, history.length - 1),
    generate: generator(letters, size, mode === 'fixed'), message: '', exhausted: false };
  busy = false;
  if (!history.length || forceNew) await navigate(1);
  else renderCard();
  if (scroll && token === revision && matchMedia('(max-width: 690px)').matches) {
    $('card').scrollIntoView({ block: 'start', behavior: motion.matches ? 'instant' : 'smooth' });
  }
}

async function navigate(direction) {
  if (!active || busy) return;
  const session = active;
  const next = session.index + direction;
  if (next >= 0 && next < session.cards.length) {
    session.index = next;
    session.message = '';
  } else if (direction > 0 && !session.exhausted) {
    const token = revision;
    busy = true;
    session.message = '';
    renderCard();
    const card = await session.generate(session.seen, () => token !== revision);
    if (token !== revision) return;
    if (card) {
      const index = session.cards.length;
      if (allowHistoryStorage) {
        try { await addCard(session.key, index, card); }
        catch { reportHistoryError(); }
      }
      if (token !== revision) return;
      session.cards.push(card);
      session.seen.add(card.word);
      session.index = index;
    } else if (card === null) {
      session.exhausted = true;
      session.message = 'すべての略語を表示しました';
    } else session.message = '新しい略語を探しています。もう一度「次の略語」を押すと検索を続けます。';
    busy = false;
  } else return;

  settings.index = session.index;
  store('ryakugo-settings', settings);
  renderCard(direction);
}

$('prev').onclick = () => navigate(-1);
$('next').onclick = () => navigate(1);
$('settings').onsubmit = event => {
  event.preventDefault();
  clearTimeout(generationTimer);
  start(false, true);
};
$('settings').noValidate = true;
$('reset').onclick = async () => {
  if (!active || busy) return;
  const session = active;
  busy = true;
  renderCard();
  if (allowHistoryStorage) {
    try { await clearHistory(session.key); }
    catch {
      reportHistoryError();
      if (active === session) {
        busy = false;
        renderCard();
      }
      return;
    }
  }
  if (active !== session) return;
  session.cards = [];
  session.seen.clear();
  session.index = 0;
  session.exhausted = false;
  session.generate = generator(chars(session.reading), session.size, session.mode === 'fixed');
  busy = false;
  await navigate(1);
};

function onConditionChange() {
  clearTimeout(generationTimer);
  settingsChanged();
  generationTimer = setTimeout(() => start(), 160);
}

$('length').addEventListener('input', onConditionChange);
document.querySelectorAll('[name=mode]').forEach(radio => radio.addEventListener('change', onConditionChange));
for (const [id, increment] of [['less', -1], ['more', 1]]) {
  $(id).onclick = () => {
    const size = Math.min(readingInfo().letters.length, Math.max(1, Number($('length').value) + increment));
    $('length').value = size;
    onConditionChange();
  };
}

function loadTokenizer() {
  if (!tokenizer) {
    tokenizer = new Promise((resolve, reject) => {
      const build = () => window.kuromoji.builder({ dicPath: './vendor/dict/' })
        .build((error, value) => error ? reject(error) : resolve(value));
      if (window.kuromoji) { build(); return; }
      const script = document.createElement('script');
      script.src = './vendor/kuromoji.js';
      script.onload = build;
      script.onerror = reject;
      document.head.append(script);
    }).catch(error => { tokenizer = undefined; throw error; });
  }
  return tokenizer;
}
async function convert() {
  const original = $('original').value;
  const token = ++conversion;
  const status = $('settings-status');
  if (!original.trim()) {
    status.textContent = '元の文章を入力してください。';
    return;
  }
  $('convert').disabled = true;
  status.textContent = 'ひらがなに変換しています…';
  try {
    const normalized = original.normalize('NFKC');
    const source = inspect(normalized);
    const word = source.invalid.length ? toReading(normalized, await loadTokenizer()) : normalized;
    if (token !== conversion) return;
    const parsed = inspect(word);
    $('reading').value = parsed.invalid.length ? word : parsed.letters.join('');
    settingsChanged();
    if (parsed.invalid.length) {
      status.textContent = 'ひらがな欄の「' + parsed.invalid.slice(0, 8).join('、') + '」の読み方を修正してください。';
    } else if (!parsed.letters.length) {
      status.textContent = '抽出できる文字がありません。';
    } else {
      status.textContent = '読み方はひらがな欄で修正できます。';
    }
  } catch {
    if (token === conversion) status.textContent = 'ひらがなに変換できませんでした。もう一度試すか、読み方を入力してください。';
  } finally {
    if (token === conversion) $('convert').disabled = false;
  }
}
function cancelConversion() {
  conversion++;
  clearTimeout(convertTimer);
  $('convert').disabled = false;
}
$('convert').onclick = () => { clearTimeout(convertTimer); convert(); };
$('clear-input').onclick = () => {
  cancelConversion();
  clearTimeout(generationTimer);
  $('original').value = '';
  $('reading').value = '';
  $('original').focus();
  settingsChanged();
};
$('original').addEventListener('input', event => {
  cancelConversion();
  clearTimeout(generationTimer);
  $('reading').value = '';
  settingsChanged();
  if (!event.isComposing && $('original').value.trim()) convertTimer = setTimeout(convert, 450);
});
$('original').addEventListener('compositionend', () => {
  clearTimeout(convertTimer);
  if ($('original').value.trim()) convertTimer = setTimeout(convert, 450);
});
$('reading').addEventListener('input', () => {
  cancelConversion();
  clearTimeout(generationTimer);
  settingsChanged();
});

window.addEventListener('keydown', event => {
  if ($('generate').hidden || $('detail').open || event.defaultPrevented || event.isComposing ||
      event.altKey || event.metaKey || event.ctrlKey ||
      event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    navigate(event.key === 'ArrowLeft' ? -1 : 1);
  }
});

let swipe;
const cardElement = $('card');
cardElement.addEventListener('pointerdown', event => {
  if (!currentEntry() || !event.isPrimary || event.pointerType !== 'touch' || event.target.closest('button')) return;
  swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false };
  cardElement.setPointerCapture(event.pointerId);
});
cardElement.addEventListener('pointermove', event => {
  if (swipe?.id !== event.pointerId) return;
  const dx = event.clientX - swipe.x;
  const dy = event.clientY - swipe.y;
  if (!swipe.horizontal && Math.abs(dx) > 9 && Math.abs(dx) > Math.abs(dy)) swipe.horizontal = true;
  if (swipe.horizontal && !motion.matches) cardElement.style.transform = 'translateX(' + dx * .55 + 'px)';
});
function releaseSwipe(event, cancelled) {
  if (swipe?.id !== event.pointerId) return;
  const dx = event.clientX - swipe.x;
  const dy = event.clientY - swipe.y;
  const direction = !cancelled && Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 1 : -1) : 0;
  swipe = undefined;
  cardElement.style.transform = '';
  if (direction) navigate(direction);
}
cardElement.addEventListener('pointerup', event => releaseSwipe(event, false));
cardElement.addEventListener('pointercancel', event => releaseSwipe(event, true));
cardElement.addEventListener('lostpointercapture', event => releaseSwipe(event, true));

function saveDictionary(next) {
  if (!store('ryakugo-dictionary', next)) return false;
  entries = next;
  updateCount();
  renderCard();
  renderDictionary();
  return true;
}
function toggleBookmark() {
  const entry = currentEntry();
  if (!entry) return;
  const key = entryKey(entry);
  const saved = entries.some(item => entryKey(item) === key);
  const next = saved ? entries.filter(item => entryKey(item) !== key) :
    [...entries, { ...entry, id: crypto.randomUUID(), createdAt: new Date().toISOString() }];
  saveDictionary(next);
}
$('save').onclick = toggleBookmark;
$('card-save').onclick = toggleBookmark;

function updateCount() {
  $('nav-count').textContent = entries.length || '';
  $('entry-count').textContent = entries.length + '件';
}
const collator = new Intl.Collator('ja');
const groups = [...'あかさたなはまやらわ他'];
const findText = value => value.normalize('NFKC').toLocaleLowerCase('ja');
function renderDictionary() {
  if ($('dictionary').hidden) return;
  const search = findText($('search').value.trim());
  const matches = entries.filter(entry => findText(entry.word).includes(search) || findText(entry.original).includes(search));
  const recent = $('sort').value === 'recent';
  matches.sort((a, b) => recent ? Date.parse(b.createdAt) - Date.parse(a.createdAt) :
    groups.indexOf(dictionaryRow(a.word)) - groups.indexOf(dictionaryRow(b.word)) ||
    collator.compare(a.word, b.word) || collator.compare(a.original, b.original));
  const list = $('entries');
  list.replaceChildren();
  if (!matches.length) {
    const message = document.createElement('p');
    message.className = 'status';
    message.textContent = search ? '一致する略語がありません。' : '保存した略語がここに並びます。';
    list.append(message);
    return;
  }
  let group;
  let previous;
  for (const entry of matches) {
    if (recent) group = list;
    else {
      const row = dictionaryRow(entry.word);
      if (previous !== row) {
        const section = document.createElement('section');
        section.className = 'entry-group';
        const heading = document.createElement('h2');
        heading.textContent = row === '他' ? 'その他' : row + '行';
        group = document.createElement('div');
        section.append(heading, group);
        list.append(section);
        previous = row;
      }
    }
    const button = document.createElement('button');
    button.className = 'entry';
    button.type = 'button';
    const label = document.createElement('strong');
    label.textContent = entry.word;
    const size = document.createElement('small');
    size.textContent = entry.length + '文字';
    const definition = document.createElement('p');
    definition.textContent = entry.original;
    button.append(label, size, definition);
    button.onclick = () => showDetail(entry);
    group.append(button);
  }
}
$('search').oninput = renderDictionary;
$('sort').onchange = renderDictionary;

function showDetail(entry) {
  $('detail-title').textContent = entry.word;
  const list = document.createElement('dl');
  const fields = [
    ['元の文章', entry.original], ['ひらがな', null],
    ['抽出位置', entry.positions.map(index => index + 1).join('、')],
    ['文字数', entry.length + '文字'], ['生成モード', entry.mode === 'fixed' ? '先頭固定' : '完全ランダム'],
    ['登録日時', new Date(entry.createdAt).toLocaleString('ja-JP')]
  ];
  for (const [label, value] of fields) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    if (value === null) paintReading(dd, entry.reading, entry.positions);
    else dd.textContent = value;
    list.append(dt, dd);
  }
  const actions = document.createElement('div');
  actions.className = 'detail-actions';
  const feedback = document.createElement('p');
  feedback.className = 'status';
  feedback.setAttribute('role', 'status');
  const copy = async value => {
    try { await navigator.clipboard.writeText(value); feedback.textContent = 'コピーしました。'; }
    catch { feedback.textContent = 'コピーできませんでした。'; }
  };
  const buttons = [
    ['略語をコピー', () => copy(entry.word)],
    ['元の文章をコピー', () => copy(entry.original)],
    ['生成画面で使う', () => {
      cancelConversion();
      clearTimeout(generationTimer);
      $('original').value = entry.original;
      $('reading').value = entry.reading;
      $('length').value = entry.length;
      document.querySelector('[name=mode][value=' + entry.mode + ']').checked = true;
      settingsChanged();
      $('detail').close();
      location.hash = 'generate';
      start(false, true, true);
    }],
    ['削除', () => {
      if (saveDictionary(entries.filter(item => item.id !== entry.id))) $('detail').close();
      else feedback.textContent = '削除内容を保存できませんでした。';
    }]
  ];
  for (const [label, handle] of buttons) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = handle;
    actions.append(button);
  }
  $('detail-body').replaceChildren(list, actions, feedback);
  $('detail').showModal();
}

function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const dataMenu = $('data-menu');
function closeDataMenu() {
  dataMenu.open = false;
  dataMenu.querySelector('summary').focus();
}
document.addEventListener('click', event => {
  if (dataMenu.open && !dataMenu.contains(event.target)) dataMenu.open = false;
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && dataMenu.open && !$('detail').open) {
    event.preventDefault();
    closeDataMenu();
  }
});
dataMenu.querySelector('.data-actions').addEventListener('click', event => {
  if (event.target.closest('button')) closeDataMenu();
});
$('export-json').onclick = () => download('ryakugo.json', 'application/json;charset=utf-8',
  JSON.stringify({ version: 1, entries }, null, 2));
$('export-csv').onclick = () => {
  const quote = value => {
    const str = String(value);
    const safe = /^\s*[=+@\-]|^[\t\r\n]/u.test(str) ? "'" + str : str;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const rows = [['略語','元の文章','ひらがな','文字数','抽出位置（1始まり）','生成モード','登録日時','ID'],
    ...entries.map(entry => [entry.word, entry.original, entry.reading, entry.length,
      entry.positions.map(index => index + 1).join(' '), entry.mode === 'fixed' ? '先頭固定' : '完全ランダム',
      entry.createdAt, entry.id])];
  download('ryakugo.csv', 'text/csv;charset=utf-8', '\ufeff' + rows.map(row => row.map(quote).join(',')).join('\r\n'));
};
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file) return;
  const status = $('dictionary-status');
  try {
    const incoming = parseBackup(await file.text());
    const keys = new Set(entries.map(entryKey));
    const ids = new Set(entries.map(entry => entry.id));
    const merged = [...entries];
    for (const entry of incoming) {
      const key = entryKey(entry);
      if (keys.has(key)) continue;
      keys.add(key);
      const id = ids.has(entry.id) ? crypto.randomUUID() : entry.id;
      ids.add(id);
      merged.push({ ...entry, id });
    }
    const count = merged.length - entries.length;
    status.textContent = saveDictionary(merged) ? count + '件を追加しました。' : '読み込んだ辞書を保存できませんでした。';
  } catch {
    status.textContent = '辞書のJSONファイルを読み込めませんでした。ファイルの形式を確認してください。';
  }
};

$('original').value = settings.original;
$('reading').value = settings.reading;
$('length').value = settings.length;
document.querySelector('[name=mode][value="' + (settings.mode === 'fixed' ? 'fixed' : 'random') + '"]').checked = true;
refreshFields();
theme();
updateCount();
route();
renderCard();
if (settings.original.trim() && settings.reading.trim()) start(true);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
