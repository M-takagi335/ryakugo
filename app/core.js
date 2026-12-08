const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' });
export const chars = value => Array.from(segmenter.segment(value), part => part.segment);
export const isKana = value => /^[\u3041-\u3096\u309d\u309eー][\u3099\u309a]*$/u.test(value);
const ignorable = /^[\p{P}\p{Z}\p{White_Space}\p{S}\p{Cf}]/u;
export const normalize = value => value.normalize('NFKC').replace(/[ァ-ヶヽヾ]/gu,
  letter => String.fromCodePoint(letter.codePointAt(0) - 96)).normalize('NFC');

export function inspect(value) {
  const letters = chars(normalize(value)).filter(letter => isKana(letter) || !ignorable.test(letter));
  return { letters: letters.filter(isKana), invalid: [...new Set(letters.filter(letter => !isKana(letter)))] };
}

const names = ('えー びー しー でぃー いー えふ じー えいち あい じぇー けー える えむ えぬ おー ぴー きゅー あーる えす てぃー ゆー ぶい だぶりゅー えっくす わい ぜっと').split(' ');
const digits = 'ぜろ いち に さん よん ご ろく なな はち きゅう'.split(' ');
export function toReading(value, tokenizer) {
  return tokenizer.tokenize(value.normalize('NFKC')).map(token => {
    const surface = normalize(token.surface_form);
    if (chars(surface).every(letter => isKana(letter) || ignorable.test(letter))) return surface;
    return normalize(token.reading ?? surface.replace(/[a-z0-9]/gi, character =>
      /[0-9]/.test(character) ? digits[Number(character)] : names[character.toLowerCase().charCodeAt(0) - 97]));
  }).join('');
}

export function randomPositions(total, size, fixed, random = Math.random) {
  const offset = fixed ? 1 : 0;
  const chosen = new Set();
  for (let end = total - size; end < total - offset; end++) {
    const pick = Math.floor(random() * (end + 1));
    chosen.add(chosen.has(pick) ? end : pick);
  }
  const ordered = [...chosen].sort((a, b) => a - b).map(i => i + offset);
  return fixed ? [0, ...ordered] : ordered;
}

function* combinations(total, size, fixed) {
  const start = Number(fixed);
  const positions = Array.from({ length: size }, (_, i) => i);
  while (true) {
    yield positions.slice();
    let cursor = size - 1;
    while (cursor >= start && positions[cursor] === total - size + cursor) cursor--;
    if (cursor < start) return;
    positions[cursor]++;
    for (let i = cursor + 1; i < size; i++) positions[i] = positions[i - 1] + 1;
  }
}

function smallEnough(total, size, fixed) {
  const n = total - Number(fixed);
  const k = Math.min(size - Number(fixed), total - size);
  let count = 1;
  for (let i = 1; i <= k; i++) {
    count *= (n - i + 1) / i;
    if (count * size > 20000) return false;
  }
  return count * size <= 20000;
}

function firstAtOrAfter(positions, start) {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (positions[middle] < start) low = middle + 1;
    else high = middle;
  }
  return positions[low] ?? Infinity;
}

// The earliest occurrence of each next letter has every suffix that later
// occurrences have. Visiting only that occurrence enumerates distinct strings.
function* distinctPositions(letters, size, fixed) {
  const occurrences = new Map();
  letters.forEach((letter, index) => {
    if (!occurrences.has(letter)) occurrences.set(letter, []);
    occurrences.get(letter).push(index);
  });
  const choices = [...occurrences.values()];
  const path = fixed ? [0] : [];
  const floor = path.length;
  const cursors = [0];
  while (cursors.length) {
    const depth = path.length;
    if (depth === size) {
      yield path.slice();
      cursors.pop();
      if (depth > floor) path.pop();
      continue;
    }
    const slot = cursors.length - 1;
    if (cursors[slot] === choices.length) {
      cursors.pop();
      if (depth > floor) path.pop();
      continue;
    }
    const next = firstAtOrAfter(choices[cursors[slot]++], (path.at(-1) ?? -1) + 1);
    if (next <= letters.length - (size - depth)) {
      path.push(next);
      cursors.push(0);
    }
    yield null;
  }
}

export function generator(letters, size, fixed) {
  const text = positions => positions.map(index => letters[index]).join('');
  const small = smallEnough(letters.length, size, fixed);
  const remaining = small ? new Map() : null;
  if (small) {
    for (const positions of combinations(letters.length, size, fixed)) {
      const word = text(positions);
      if (!remaining.has(word)) remaining.set(word, []);
      remaining.get(word).push(positions);
    }
  }
  const fallback = small ? null : distinctPositions(letters, size, fixed);
  let exhausted = false;
  return async (seen, cancelled = () => false) => {
    if (small) {
      for (const word of seen) remaining.delete(word);
      let count = 0;
      for (const positions of remaining.values()) count += positions.length;
      let pick = Math.floor(Math.random() * count);
      for (const [word, positions] of remaining) {
        if (pick < positions.length) return { word, positions: positions[pick] };
        pick -= positions.length;
      }
      return null;
    }
    if (exhausted) return null;
    const deadline = performance.now() + 8;
    for (let attempt = 0; attempt < 32; attempt++) {
      const positions = randomPositions(letters.length, size, fixed);
      const word = text(positions);
      if (!seen.has(word)) return { word, positions };
      if (performance.now() > deadline) break;
    }
    for (let batch = 0; batch < 24 && !cancelled(); batch++) {
      const until = performance.now() + 8;
      do {
        const step = fallback.next();
        if (step.done) {
          exhausted = true;
          return null;
        }
        if (step.value) {
          const word = text(step.value);
          if (!seen.has(word)) return { word, positions: step.value };
        }
      } while (performance.now() < until);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    return undefined;
  };
}

export const entryKey = entry => JSON.stringify([entry.original, entry.word]);

export function parseBackup(text) {
  const data = JSON.parse(text);
  if (data?.version !== 1 || !Array.isArray(data.entries)) throw new Error('format');
  const ids = new Set();
  for (const entry of data.entries) {
    if (!entry || typeof entry.id !== 'string' || !entry.id || ids.has(entry.id) ||
        typeof entry.original !== 'string' || !entry.original.trim() ||
        typeof entry.reading !== 'string' || typeof entry.word !== 'string' ||
        !['random', 'fixed'].includes(entry.mode) ||
        typeof entry.createdAt !== 'string' || !Number.isFinite(Date.parse(entry.createdAt)) ||
        !Number.isInteger(entry.length) || entry.length < 1 || !Array.isArray(entry.positions) ||
        entry.length !== entry.positions.length) throw new Error('entry');
    const letters = chars(entry.reading);
    if (!letters.every(isKana) || (entry.mode === 'fixed' && entry.positions[0] !== 0) ||
        !entry.positions.every((i, index) => Number.isInteger(i) && i >= 0 && i < letters.length &&
          (!index || i > entry.positions[index - 1])) ||
        entry.positions.map(i => letters[i]).join('') !== entry.word) throw new Error('positions');
    ids.add(entry.id);
  }
  return data.entries;
}

export function dictionaryRow(word) {
  const first = [...word.normalize('NFD')][0];
  const rows = ['あぁいぃうぅえぇおぉ','かきくけこゕゖ','さしすせそ','たちつってと','なにぬねの',
    'はひふへほ','まみむめも','やゃゆゅよょ','らりるれろ','わゎゐゑをん'];
  return rows.find(row => row.includes(first))?.[0] ?? '他';
}
