'use strict';
// Wymiary ekspozytorów i ile wejdzie do kartonu (2.12.2026): Surf Collection 27×23×14,
// Surf Girl mascara 17×14×16, Stick 19×23×6 (cm, ostatni = wysokość, ekspozytor stoi).
// Kartony jak w magazynie (WarehouseBox). Sprawdzane z tym, co magazyn naprawdę spakował.
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/services/ekspozytory');
const { szacujPaczke } = require('../src/services/kurier-szacunek');

const WYMIARY = { 'BOX-COLLECTION-30': [27, 23, 14], 'BOX-MASCARA-30': [17, 14, 16], 'BOX-STICK-30': [19, 23, 6] };
const KARTONY = [
  { nazwa: '205', dlugoscCm: 37, szerokoscCm: 27, wysokoscCm: 18 },
  { nazwa: 'pud/164', dlugoscCm: 29, szerokoscCm: 19, wysokoscCm: 10 },
  { nazwa: '2x205', dlugoscCm: 37, szerokoscCm: 27, wysokoscCm: 38 },
  { nazwa: 'sklepowy', dlugoscCm: 20, szerokoscCm: 12, wysokoscCm: 8 },
  { nazwa: 'pud/pom', dlugoscCm: 50, szerokoscCm: 32, wysokoscCm: 33 },
];
const KONTEKST = { ekspozytory: WYMIARY, kartony: KARTONY };
const sztuki = (pozycje) => E.rozwin(pozycje, WYMIARY).lista;
const karton = (nazwa) => KARTONY.find(k => k.nazwa === nazwa);

test('ile ekspozytorów jednego rodzaju wejdzie do standardowych kartonów', () => {
  const tabela = Object.fromEntries(KARTONY.map(k => [k.nazwa, Object.values(WYMIARY).map(w => E.ileWejdzie(k, w))]));
  assert.deepEqual(tabela, {
    '205': [1, 2, 3], // Collection, tusz, stick
    'pud/164': [0, 0, 1],
    '2x205': [4, 4, 12], // 4 Collection na krzyż (2 płasko + 2 na boku), siatka widzi 2
    'sklepowy': [0, 0, 0],
    'pud/pom': [4, 12, 14], // układanie z różnymi ustawieniami; siatka: 4, 8, 10
  });
  assert.deepEqual(Object.values(WYMIARY).map(w => E.ileWSiatce(karton('pud/pom'), w)), [4, 8, 10]);
  assert.equal(E.ileWejdzie({ dlugoscCm: 0, szerokoscCm: 10, wysokoscCm: 10 }, [5, 5, 5]), 0, 'złe wymiary = 0');
});

test('mieszanka: #11 (1 Collection + 2 sticki + 4 tusze) wchodzi do „pud/pom” — tam pojechała; mniejsze nie', () => {
  const moga = sztuki([{ ean: 'BOX-COLLECTION-30', qty: 1 }, { ean: 'BOX-STICK-30', qty: 2 }, { ean: 'BOX-MASCARA-30', qty: 4 }]);
  assert.equal(E.upakuj(karton('pud/pom'), moga).niezmiescilo.length, 0);
  assert.ok(E.upakuj(karton('2x205'), moga).niezmiescilo.length > 0);
  assert.equal(E.najmniejszyKarton(KARTONY, moga).nazwa, 'pud/pom');
});

test('układanie mieszanki nie daje mniej niż siatka jednego rodzaju (żaden karton, żaden ekspozytor)', () => {
  for (const k of KARTONY) {
    for (const [ean, w] of Object.entries(WYMIARY)) {
      const siatka = E.ileWSiatce(k, w);
      assert.ok(E.upakuj(k, sztuki([{ ean, qty: siatka + 1 }])).zmiescilo.length >= siatka, `${k.nazwa} ${ean}`);
    }
  }
});

test('najmniejszy karton i liczba kartonów', () => {
  assert.equal(E.najmniejszyKarton(KARTONY, sztuki([{ ean: 'BOX-COLLECTION-30', qty: 2 }])).nazwa, '2x205', '#6 i #7: 2 Collection pojechały w „2x205”');
  assert.equal(E.najmniejszyKarton(KARTONY, sztuki([{ ean: 'BOX-STICK-30', qty: 2 }])).nazwa, '205', '2 sticki leżą jeden na drugim — 12 cm');
  assert.equal(E.najmniejszyKarton(KARTONY, sztuki([{ ean: 'BOX-STICK-30', qty: 1 }])).nazwa, 'pud/164');
  assert.equal(E.najmniejszyKarton(KARTONY, sztuki([{ ean: 'BOX-COLLECTION-30', qty: 9 }])), null, 'do żadnego jednego');
  assert.equal(E.ileKartonow(karton('pud/pom'), sztuki([{ ean: 'BOX-COLLECTION-30', qty: 9 }])).kartonow, 3);
  assert.deepEqual(E.ileKartonow(karton('205'), sztuki([{ ean: 'BOX-COLLECTION-30', qty: 3 }])).rozklad, [{ 'BOX-COLLECTION-30': 1 }, { 'BOX-COLLECTION-30': 1 }, { 'BOX-COLLECTION-30': 1 }]);
  const nieWchodzi = E.ileKartonow(karton('sklepowy'), sztuki([{ ean: 'BOX-COLLECTION-30', qty: 1 }]));
  assert.equal(nieWchodzi.kartonow, null);
  assert.equal(nieWchodzi.nieWchodzi.ean, 'BOX-COLLECTION-30');
  assert.deepEqual(E.rozwin([{ ean: 'BOX-NOWY-30', qty: 2 }], WYMIARY), { lista: [], brak: ['BOX-NOWY-30'] }, 'bez wymiarów — zgłoszony');
});

test('zamówienie 2.12.2026: 5 Collection + 5 Stick + 1 Mascara (dowolny obrót) → 2 największe kartony, rozkład sumuje się do zamówienia', () => {
  const zam = sztuki([{ ean: 'BOX-COLLECTION-30', qty: 5 }, { ean: 'BOX-STICK-30', qty: 5 }, { ean: 'BOX-MASCARA-30', qty: 1 }]);
  assert.ok(E.upakuj(karton('pud/pom'), zam).niezmiescilo.length > 0, 'do jednego nie wejdzie (objętość 1,14 kartonu)');
  const r = E.ileKartonow(karton('pud/pom'), zam);
  assert.equal(r.kartonow, 2);
  const suma = {};
  for (const k of r.rozklad) for (const [ean, n] of Object.entries(k)) suma[ean] = (suma[ean] || 0) + n;
  assert.deepEqual(suma, { 'BOX-COLLECTION-30': 5, 'BOX-STICK-30': 5, 'BOX-MASCARA-30': 1 });
});

test('wymiary z katalogu: Product.extras.ekspozytorCm', () => {
  assert.deepEqual(E.wymiaryEkspozytora({ extras: { ekspozytorCm: { dlugosc: 27, szerokosc: 23, wysokosc: 14 } } }), [27, 23, 14]);
  assert.equal(E.wymiaryEkspozytora({ extras: { totalQty: 30 } }), null);
  assert.equal(E.wymiaryEkspozytora({ extras: null }), null);
});

// Linie jak w WarehouseOrderItem: nagłówek boxa z packaging, kolory i stojak z parentEan.
const naglowek = (ean, qty, packaging) => ({ ean, name: ean, qty, packaging, parentEan: null });
const kolor = (ean, qty, parentEan) => ({ ean, name: 'kolor', qty, packaging: null, parentEan });

test('szacunek kuriera: same ekspozytory o znanych wymiarach → najmniejszy pasujący karton; luz albo brak wymiarów → po staremu', () => {
  // #6 (prawdziwe linie): 2 Collection w ekspozytorach, stojaki z parentEan → „2x205”, jak spakował magazyn.
  const n6 = [naglowek('BOX-COLLECTION-30', 2, 'ekspozytor'), kolor('5902082579052', 24, 'BOX-COLLECTION-30'), kolor('5902082579021', 12, 'BOX-COLLECTION-30'), kolor('EKSPOZYTOR', 2, 'BOX-COLLECTION-30')];
  assert.deepEqual(szacujPaczke(n6, 2.2, KONTEKST), { dlugoscCm: 37, szerokoscCm: 27, wysokoscCm: 38, karton: '2x205', wagaKg: 2.2, szt: 36, ekspozytory: 2 });
  // 2 sticki w ekspozytorach: dawniej 37×27×38 (19 cm na ekspozytor), teraz „205” 37×27×18.
  const sticki = [naglowek('BOX-STICK-30', 2, 'ekspozytor'), kolor('5902082556022', 10, 'BOX-STICK-30'), kolor('EKSPOZYTOR', 2, 'BOX-STICK-30')];
  assert.equal(szacujPaczke(sticki, 1.2).wysokoscCm, 38, 'bez kontekstu — jak dawniej');
  assert.deepEqual(szacujPaczke(sticki, 1.2, KONTEKST).karton, '205');
  assert.equal(szacujPaczke(sticki, 1.2, KONTEKST).wysokoscCm, 18);
  // #11: boxy „w kartonie” + towar luzem → stara reguła.
  const n11 = [naglowek('BOX-COLLECTION-30', 1, 'karton'), kolor('5902082579052', 12, 'BOX-COLLECTION-30'), { ean: '5902082579021', name: 'gel', qty: 45, packaging: null, parentEan: null }];
  assert.equal(E.kartonDlaEkspozytorow(n11, KONTEKST), null);
  // Ekspozytor + towar luzem → stara reguła.
  assert.equal(E.kartonDlaEkspozytorow([...sticki, { ean: '5902082579021', name: 'gel', qty: 5, packaging: null, parentEan: null }], KONTEKST), null);
  // Box bez wymiarów w katalogu → stara reguła.
  assert.equal(E.kartonDlaEkspozytorow([naglowek('BOX-NOWY-30', 1, 'ekspozytor')], KONTEKST), null);
  // Za dużo na jeden karton → stara reguła (37×27×19·n, max 76).
  const duzo = [naglowek('BOX-COLLECTION-30', 9, 'ekspozytor')];
  assert.equal(E.kartonDlaEkspozytorow(duzo, KONTEKST), null);
  assert.equal(szacujPaczke(duzo, 5, KONTEKST).wysokoscCm, 76);
});
