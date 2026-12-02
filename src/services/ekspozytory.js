'use strict';

/* WYMIARY EKSPOZYTORÓW I ILE WEJDZIE DO KARTONU (2.12.2026).
 *
 * Właściciel: „Wpisz w system wymiary kartoników, żeby dało się oszacować, ile
 * pudełek gotowych w ekspozytorach wejdzie w dany karton” — Surf Collection
 * 27×23×14, Surf Girl mascara 17×14×16, Stick 19×23×6 (cm, ostatni = wysokość).
 * Wymiary są w katalogu: Product.extras.ekspozytorCm {dlugosc, szerokosc,
 * wysokosc} przy boxach BOX-*-30 (zmiana: PUT /api/magazyn/ekspozytory/:ean).
 *
 * Same obliczenia, bez bazy:
 *  - ekspozytor można obracać dowolnie (właściciel: „możesz dowolnie obracać
 *    ekspozytor” — to zamknięte pudełka); podparcia nie sprawdzamy;
 *  - ileWejdzie(karton, ekspozytor) — jeden rodzaj, siatka w najlepszym ustawieniu;
 *  - upakuj(karton, lista) — mieszane ekspozytory: maksymalne wolne przestrzenie,
 *    kilka kolejności i reguł układania. To szacunek: magazyn czasem upchnie
 *    więcej, rzadko mniej;
 *  - ileKartonow(karton, lista) (+ rozkład na kartony), najmniejszyKarton(kartony, lista);
 *  - kartonDlaEkspozytorow(items, kontekst) — karton do szacunku kuriera, gdy
 *    zamówienie to same zatowarowane ekspozytory o znanych wymiarach. */

const objetosc = (w) => w[0] * w[1] * w[2];
const poprawne = (w) => Array.isArray(w) && w.length === 3 && w.every(v => Number.isFinite(v) && v > 0);

/** [długość, szerokość, wysokość] z tablicy, {dlugoscCm…} albo {dlugosc…}. */
function wymiary(x) {
  if (!x) return null;
  const w = Array.isArray(x)
    ? x.map(Number)
    : [Number(x.dlugoscCm ?? x.dlugosc), Number(x.szerokoscCm ?? x.szerokosc), Number(x.wysokoscCm ?? x.wysokosc)];
  return poprawne(w) ? w : null;
}

/** Wymiary ekspozytora z produktu katalogu (Product.extras.ekspozytorCm) albo null. */
function wymiaryEkspozytora(produkt) {
  const ex = produkt && typeof produkt.extras === 'object' && produkt.extras ? produkt.extras : {};
  return wymiary(ex.ekspozytorCm);
}

// Każda krawędź kartonu może być pionem — trzy ustawienia [poziom, poziom, pion]
// (przy dowolnym obracaniu pudełek to tylko dodatkowe próby układania warstwami).
const ustawieniaKartonu = ([a, b, c]) => [[a, b, c], [a, c, b], [b, c, a]];
// Ekspozytor można obracać dowolnie (właściciel, 2.12.2026: „możesz dowolnie obracać
// ekspozytor” — to zamknięte pudełka) — wszystkie różne ustawienia z 6.
function obroty([d, s, w]) {
  const widziane = new Set();
  return [[d, s, w], [s, d, w], [d, w, s], [w, d, s], [s, w, d], [w, s, d]].filter((o) => {
    const k = o.join('x');
    if (widziane.has(k)) return false;
    widziane.add(k);
    return true;
  });
}

/** Siatka: wszystkie pudełka ustawione tak samo, najlepsze ustawienie. */
function ileWSiatce(karton, ekspozytor) {
  const k = wymiary(karton);
  const e = wymiary(ekspozytor);
  if (!k || !e) return 0;
  let max = 0;
  for (const [kd, ks, kw] of ustawieniaKartonu(k)) {
    for (const [d, s, w] of obroty(e)) max = Math.max(max, Math.floor(kd / d) * Math.floor(ks / s) * Math.floor(kw / w));
  }
  return max;
}

/** Ile ekspozytorów jednego rodzaju wejdzie do kartonu: lepszy wynik z siatki i z układania
 *  (układanie łączy ustawienia — np. 4 Collection w „2x205” na krzyż, siatka widzi 2). */
function ileWejdzie(karton, ekspozytor) {
  const k = wymiary(karton);
  const e = wymiary(ekspozytor);
  if (!k || !e) return 0;
  const siatka = ileWSiatce(k, e);
  const gorna = Math.floor(objetosc(k) / objetosc(e)); // więcej nie wejdzie z samej objętości
  if (gorna <= siatka) return siatka;
  return Math.max(siatka, upakuj(k, Array.from({ length: gorna }, () => ({ wymiary: e }))).zmiescilo.length);
}

/* Wolne miejsce to „maksymalne przestrzenie” {x,y,z,d,s,w}, które mogą na siebie
 * zachodzić — dzięki temu warstwa nad kilkoma pudełkami jest jedną przestrzenią
 * (prosty podział gilotynowy kroił ją na kawałki wielkości jednego pudełka i
 * mieszanka #11 „nie wchodziła” do kartonu, w którym naprawdę pojechała). */
const przecina = (a, b) => a.x < b.x + b.d && b.x < a.x + a.d && a.y < b.y + b.s && b.y < a.y + a.s && a.z < b.z + b.w && b.z < a.z + a.w;
const zawiera = (a, b) => a.x <= b.x && a.y <= b.y && a.z <= b.z && a.x + a.d >= b.x + b.d && a.y + a.s >= b.y + b.s && a.z + a.w >= b.z + b.w;
function podziel(f, p) {
  const r = [];
  if (p.x > f.x) r.push({ x: f.x, y: f.y, z: f.z, d: p.x - f.x, s: f.s, w: f.w });
  if (p.x + p.d < f.x + f.d) r.push({ x: p.x + p.d, y: f.y, z: f.z, d: f.x + f.d - p.x - p.d, s: f.s, w: f.w });
  if (p.y > f.y) r.push({ x: f.x, y: f.y, z: f.z, d: f.d, s: p.y - f.y, w: f.w });
  if (p.y + p.s < f.y + f.s) r.push({ x: f.x, y: p.y + p.s, z: f.z, d: f.d, s: f.y + f.s - p.y - p.s, w: f.w });
  if (p.z > f.z) r.push({ x: f.x, y: f.y, z: f.z, d: f.d, s: f.s, w: p.z - f.z });
  if (p.z + p.w < f.z + f.w) r.push({ x: f.x, y: f.y, z: p.z + p.w, d: f.d, s: f.s, w: f.z + f.w - p.z - p.w });
  return r;
}
const lepsze = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };

// Kolejność wkładania: od największych, od najwyższych, od największej podstawy.
const POROZKI = [
  (a, b) => objetosc(b.w) - objetosc(a.w) || Math.max(...b.w) - Math.max(...a.w),
  (a, b) => b.w[2] - a.w[2] || b.w[0] * b.w[1] - a.w[0] * a.w[1],
  (a, b) => b.w[0] * b.w[1] - a.w[0] * a.w[1] || b.w[2] - a.w[2],
];
// Gdzie kłaść: jak najniżej, potem w głąb i w lewo; albo tam, gdzie zostaje najmniej luzu.
// Przy remisie obrót, w którym obok zmieści się więcej takich pudełek (2 sticki w warstwie, nie 1).
const obok = (f, o) => -(Math.floor(f.d / o[0]) * Math.floor(f.s / o[1]));
const REGULY = [
  (f, o) => [f.z, f.y, f.x, obok(f, o), f.d * f.s * f.w],
  (f, o) => [f.d * f.s * f.w - objetosc(o), obok(f, o), f.z, f.y, f.x],
];

function upakujRaz(k, lista, porzadek, regula) {
  let wolne = [{ x: 0, y: 0, z: 0, d: k[0], s: k[1], w: k[2] }];
  const kolejnosc = lista.map(p => ({ p, w: wymiary(p.wymiary) })).sort(porzadek);
  const zmiescilo = [];
  const niezmiescilo = [];
  for (const it of kolejnosc) {
    let best = null;
    for (const f of wolne) {
      for (const o of obroty(it.w)) {
        if (o[0] > f.d || o[1] > f.s || o[2] > f.w) continue;
        const ocena = regula(f, o);
        if (!best || lepsze(ocena, best.ocena)) best = { f, o, ocena };
      }
    }
    if (!best) { niezmiescilo.push(it.p); continue; }
    zmiescilo.push(it.p);
    const p = { x: best.f.x, y: best.f.y, z: best.f.z, d: best.o[0], s: best.o[1], w: best.o[2] };
    const nowe = [];
    for (const f of wolne) { if (przecina(f, p)) nowe.push(...podziel(f, p)); else nowe.push(f); }
    // Tylko przestrzenie maksymalne: bez zawartych w innych (z dwóch równych zostaje pierwsza).
    wolne = nowe.filter((a, i) => !nowe.some((b, j) => j !== i && zawiera(b, a) && (!zawiera(a, b) || j < i)));
  }
  return { zmiescilo, niezmiescilo };
}

/** Mieszane ekspozytory w jednym kartonie. lista: [{ean?, nazwa?, wymiary}] (sztuka = pozycja).
 *  → { zmiescilo, niezmiescilo } — najlepszy wynik z ustawień kartonu, kolejności i reguł. */
function upakuj(karton, lista) {
  const k = wymiary(karton);
  if (!k) return { zmiescilo: [], niezmiescilo: (lista || []).slice() };
  let najlepszy = null;
  for (const ustawienie of ustawieniaKartonu(k)) {
    for (const porzadek of POROZKI) {
      for (const regula of REGULY) {
        const r = upakujRaz(ustawienie, lista || [], porzadek, regula);
        if (!r.niezmiescilo.length) return r;
        if (!najlepszy || r.zmiescilo.length > najlepszy.zmiescilo.length) najlepszy = r;
      }
    }
  }
  return najlepszy;
}

/** Ile takich kartonów potrzeba na całą listę (+ `rozklad`: co do którego kartonu,
 *  {ean: sztuk}); null, gdy coś nie wchodzi nawet do pustego. */
function ileKartonow(karton, lista) {
  let reszta = (lista || []).slice();
  const rozklad = [];
  while (reszta.length) {
    const r = upakuj(karton, reszta);
    if (!r.zmiescilo.length) return { kartonow: null, nieWchodzi: reszta[0] };
    const w = {};
    for (const p of r.zmiescilo) w[p.ean || p.nazwa || '?'] = (w[p.ean || p.nazwa || '?'] || 0) + 1;
    rozklad.push(w);
    reszta = r.niezmiescilo;
  }
  return { kartonow: rozklad.length, rozklad };
}

/** Najmniejszy (objętością) karton z listy, do którego wejdzie cała lista; null = żaden. */
function najmniejszyKarton(kartony, lista) {
  const posortowane = (kartony || [])
    .map(k => ({ k, w: wymiary(k) }))
    .filter(x => x.w)
    .sort((a, b) => objetosc(a.w) - objetosc(b.w));
  for (const { k, w } of posortowane) if (!upakuj(w, lista).niezmiescilo.length) return k;
  return null;
}

/** Pozycje [{ean, qty}] → sztuki z wymiarami; ean bez wymiarów trafia do `brak`. */
function rozwin(pozycje, wymiaryPoEan) {
  const lista = [];
  const brak = [];
  for (const p of pozycje || []) {
    const ean = String(p.ean || '').toUpperCase();
    const w = wymiary((wymiaryPoEan || {})[ean]);
    const ile = Math.max(0, Math.floor(Number(p.qty) || 0));
    if (!w) { if (ile) brak.push(ean); continue; }
    for (let i = 0; i < ile; i++) lista.push({ ean, nazwa: p.nazwa || p.name || ean, wymiary: w });
  }
  return { lista, brak };
}

/* Karton do szacunku kuriera: tylko gdy zamówienie to SAME zatowarowane
 * ekspozytory o znanych wymiarach (nagłówki boxów z packaging 'ekspozytor';
 * ich rozbicie na kolory ma parentEan). Towar luzem, box „w kartonie” albo pusty
 * ekspozytor = null (szacunek po staremu). kontekst: { ekspozytory: {ean: wymiary},
 * kartony: [{nazwa, dlugoscCm, szerokoscCm, wysokoscCm}] }. */
function kartonDlaEkspozytorow(items, kontekst) {
  if (!kontekst || !kontekst.ekspozytory || !Array.isArray(kontekst.kartony) || !kontekst.kartony.length) return null;
  const naglowki = (items || []).filter(i => i.packaging === 'ekspozytor');
  if (!naglowki.length) return null;
  const wEkspozytorach = new Set(naglowki.map(i => String(i.ean).toUpperCase()));
  for (const i of items || []) {
    if (i.packaging === 'ekspozytor') continue;
    if (i.packaging) return null; // box „w kartonie” — sztuki luzem
    if (i.parentEan && wEkspozytorach.has(String(i.parentEan).toUpperCase())) continue;
    if ((Number(i.qty) || 0) > 0) return null; // luz albo pusty ekspozytor
  }
  const { lista, brak } = rozwin(naglowki.map(i => ({ ean: i.ean, qty: i.qty, nazwa: i.name })), kontekst.ekspozytory);
  if (brak.length || !lista.length) return null;
  const k = najmniejszyKarton(kontekst.kartony, lista);
  if (!k) return null;
  const [d, s, w] = wymiary(k);
  return { dlugoscCm: d, szerokoscCm: s, wysokoscCm: w, karton: k.nazwa || null };
}

module.exports = {
  wymiary, wymiaryEkspozytora, ileWejdzie, ileWSiatce, upakuj, ileKartonow, najmniejszyKarton, rozwin, kartonDlaEkspozytorow,
};
