import test from 'node:test';
import assert from 'node:assert/strict';
import kuromoji from 'kuromoji';
import { chars, inspect, toReading, randomPositions, generator, parseBackup, dictionaryRow } from '../app/core.js';

test('辞書変換・かなの保持・英数・未知の読み方', async () => {
  const tokenizer = await new Promise((resolve, reject) => {
    kuromoji.builder({ dicPath: 'node_modules/kuromoji/dict' })
      .build((error, value) => error ? reject(error) : resolve(value));
  });
  const reading = value => inspect(toReading(value, tokenizer));
  assert.equal(reading('今日の天気は雨でした。\n').letters.join(''), 'きょうのてんきはあめでした');
  assert.equal(reading('ﾊﾟｰﾃｨｰ ABC 7').letters.join(''), 'ぱーてぃーえーびーしーなな');
  assert.equal(reading('おはよう、こんにちは').letters.join(''), 'おはようこんにちは');
  assert.deepEqual(reading('𠮷').invalid, ['𠮷']);
  assert.deepEqual(inspect('は\u3099 は\u309a \n ぁゃっゎー').letters, [...'ばぱぁゃっゎー']);
  assert.equal(inspect('う\u309a').letters.length, 1);
});

test('選択位置の順序、文字数、先頭固定', () => {
  for (const fixed of [false, true]) {
    for (let size = 1; size <= 25; size++) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const positions = randomPositions(25, size, fixed);
        assert.equal(positions.length, size);
        assert.ok(positions.every((index, i) => index >= 0 && index < 25 && (!i || index > positions[i - 1])));
        if (fixed) assert.equal(positions[0], 0);
      }
    }
  }
  assert.deepEqual(randomPositions(1, 1, true), [0]);
});

function expected(letters, size, fixed) {
  const result = new Set();
  for (let mask = 0; mask < 2 ** letters.length; mask++) {
    if (fixed && !(mask & 1)) continue;
    const selected = letters.filter((_, i) => mask & (1 << i));
    if (selected.length === size) result.add(selected.join(''));
  }
  return result;
}

async function collect(letters, size, fixed, limit = Infinity) {
  const next = generator(letters, size, fixed);
  const seen = new Set();
  for (let i = 0; i < limit; i++) {
    const card = await next(seen);
    if (card === undefined) continue;
    if (card === null) return seen;
    assert.ok(!seen.has(card.word));
    assert.equal(card.word, card.positions.map(index => letters[index]).join(''));
    assert.equal(card.positions.length, size);
    assert.ok(card.positions.every((index, i) => index >= 0 && index < letters.length &&
      (!i || index > card.positions[i - 1])));
    if (fixed) assert.equal(card.positions[0], 0);
    seen.add(card.word);
  }
  assert.fail('候補の列挙が終わりませんでした');
}

test('同じ読みをまとめ、位置の異なる候補も含めて正しく終了する', async () => {
  for (const text of ['あ','ああいあ','ばぁばーぁ','あいうあえう']) {
    for (const fixed of [false, true]) {
      const letters = chars(text);
      for (let size = 1; size <= letters.length; size++) {
        assert.deepEqual(await collect(letters, size, fixed, 100), expected(letters, size, fixed));
      }
    }
  }
});

test('長い反復文で正しく終了し、大量組み合わせからは新規候補を取り出せる', async () => {
  const repeated = Array(18000).fill('あ');
  repeated[9000] = 'い';
  const size = 15;
  const all = new Set([Array(size).fill('あ').join('')]);
  for (let i = 0; i < size; i++) all.add('あ'.repeat(i) + 'い' + 'あ'.repeat(size - i - 1));
  assert.deepEqual(await collect(repeated, size, false, 100), all);

  const letters = Array.from({ length: 3000 }, (_, i) => 'あいうえおかきくけこ'[i % 10]);
  const next = generator(letters, 20, true);
  const seen = new Set();
  for (let i = 0; i < 150; i++) {
    const card = await next(seen);
    assert.ok(card);
    assert.equal(card.positions[0], 0);
    assert.equal(card.positions.length, 20);
    assert.ok(!seen.has(card.word));
    seen.add(card.word);
  }
});

test('辞書バックアップの復元と位置・IDの検証', () => {
  const entry = { id: 'sample', original: 'ぱーてぃー', reading: 'ぱーてぃー', word: 'ぱー',
    positions: [0, 4], mode: 'fixed', length: 2, createdAt: '2026-12-08T00:00:00.000Z' };
  const parse = entries => parseBackup(JSON.stringify({ version: 1, entries }));
  assert.deepEqual(parse([entry]), [entry]);
  assert.throws(() => parse([entry, entry]));
  assert.throws(() => parse([{ ...entry, positions: [4, 0] }]));
  assert.throws(() => parse([{ ...entry, word: 'ぱて' }]));
  assert.throws(() => parseBackup('{}'));
  assert.equal(dictionaryRow('ぱー'), 'は');
  assert.equal(dictionaryRow('っき'), 'た');
  assert.equal(dictionaryRow('ー'), '他');
});
