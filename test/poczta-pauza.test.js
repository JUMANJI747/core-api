'use strict';
// Pauza logowania do skrzynek (1.12.2026): poller i kanarki pomijają wstrzymane skrzynki.
const test = require('node:test');
const assert = require('node:assert');
const pauza = require('../src/services/poczta-pauza');

const KONTA = [
  { inbox: 'info', user: 'info@x.pl', pass: 'stare', host: 'h22.seohost.pl' },
  { inbox: 'niko', user: 'niko@x.pl', pass: 'n1', host: 'h22.seohost.pl' },
  { inbox: 'inna', user: 'a@y.pl', pass: 'y1', host: 'mail.y.pl' },
];

function fakePrisma() {
  const db = new Map();
  return {
    db,
    config: {
      findUnique: async ({ where }) => (db.has(where.key) ? { key: where.key, value: db.get(where.key) } : null),
      upsert: async ({ where, update }) => { db.set(where.key, update.value); },
    },
  };
}

const T0 = Date.parse('2026-12-01T21:00:00Z');
const H = 60 * 60 * 1000;

test('host wstrzymuje wszystkie swoje skrzynki do terminu, inne działają', async () => {
  const p = fakePrisma();
  const w = await pauza.dodaj(p, KONTA, { hosty: ['H22.seohost.pl'], do: new Date(T0 + 10 * H).toISOString() }, T0);
  assert.deepStrictEqual(w.wstrzymane_teraz.sort(), ['info', 'niko']);
  const s = await pauza.stan(p);
  assert.deepStrictEqual([...pauza.wstrzymaneTeraz(s, KONTA, T0 + 9 * H).keys()].sort(), ['info', 'niko']);
  assert.strictEqual(pauza.wstrzymaneTeraz(s, KONTA, T0 + 10 * H).size, 0, 'po terminie koniec pauzy');
});

test('„aż do zmiany hasła": nowe hasło w IMAP_ACCOUNTS zwalnia skrzynkę przed terminem', async () => {
  const p = fakePrisma();
  await pauza.dodaj(p, KONTA, { skrzynki: ['info@x.pl'], do: new Date(T0 + 30 * H).toISOString(), az_do_zmiany_hasla: true }, T0);
  const s = await pauza.stan(p);
  assert.deepStrictEqual([...pauza.wstrzymaneTeraz(s, KONTA, T0 + H).keys()], ['info']);
  const poZmianie = KONTA.map(k => (k.inbox === 'info' ? { ...k, pass: 'nowe' } : k));
  assert.strictEqual(pauza.wstrzymaneTeraz(s, poZmianie, T0 + H).size, 0);
  const widok = pauza.podglad(s, poZmianie, T0 + H);
  assert.deepStrictEqual(widok.wpisy[0].zmienione_haslo, ['info']);
  // w bazie i w podglądzie nie ma hasła ani zwykłego skrótu
  assert.ok(!p.db.get(pauza.KLUCZ).includes('stare'));
  assert.ok(!JSON.stringify(widok).includes(pauza.odcisk('stare')));
});

test('dwa wpisy: host do rana, info aż do zmiany hasła', async () => {
  const p = fakePrisma();
  await pauza.dodaj(p, KONTA, { hosty: ['h22.seohost.pl'], do: new Date(T0 + 10 * H).toISOString() }, T0);
  await pauza.dodaj(p, KONTA, { skrzynki: ['info'], do: new Date(T0 + 35 * H).toISOString(), az_do_zmiany_hasla: true }, T0);
  const s = await pauza.stan(p);
  assert.deepStrictEqual([...pauza.wstrzymaneTeraz(s, KONTA, T0 + 11 * H).keys()], ['info'], 'rano wraca niko, info czeka na hasło');
});

test('błędne wywołania: bez skrzynek, termin w przeszłości lub za daleko, obca skrzynka', async () => {
  const p = fakePrisma();
  const za = (b) => pauza.dodaj(p, KONTA, b, T0).then(() => null, e => e.status);
  assert.strictEqual(await za({ do: new Date(T0 + H).toISOString() }), 400);
  assert.strictEqual(await za({ skrzynki: ['info'], do: new Date(T0 - H).toISOString() }), 400);
  assert.strictEqual(await za({ skrzynki: ['info'], do: new Date(T0 + 8 * 24 * H).toISOString() }), 400);
  assert.strictEqual(await za({ skrzynki: ['nieznana'], do: new Date(T0 + H).toISOString() }), 400);
  assert.strictEqual(await za({ hosty: ['inny.host'], do: new Date(T0 + H).toISOString() }), 400);
});

test('zdjęcie jednego wpisu i całej pauzy; zły odczyt = brak pauzy', async () => {
  const p = fakePrisma();
  const a = await pauza.dodaj(p, KONTA, { skrzynki: ['info'], do: new Date(T0 + H).toISOString() }, T0);
  await pauza.dodaj(p, KONTA, { skrzynki: ['niko'], do: new Date(T0 + H).toISOString() }, T0);
  const po = await pauza.zdejmij(p, KONTA, a.wpisy[0].id, T0);
  assert.deepStrictEqual(po.wstrzymane_teraz, ['niko']);
  assert.strictEqual(await pauza.zdejmij(p, KONTA, 'brak', T0).then(() => null, e => e.status), 404);
  assert.deepStrictEqual((await pauza.zdejmij(p, KONTA, null, T0)).wstrzymane_teraz, []);
  const zepsuta = { config: { findUnique: async () => { throw new Error('baza'); } } };
  assert.strictEqual((await pauza.wstrzymane(zepsuta, KONTA)).size, 0);
});
