'use strict';

/* Stałe sesje IMAP pollera (services/imap-sesje.js, 4.12.2026).
 *
 * Podstawiona biblioteka node-imap, zero sieci. Sprawdzamy zachowanie:
 * jedno logowanie na skrzynkę, kolejka prac, limity czasu, zerwane
 * połączenie, przerwa po odrzuconym logowaniu, zgłoszenie nowej poczty
 * (IDLE), powrót do INBOX tylko do odczytu, zamykanie sesji i przełącznik
 * POCZTA_STALE_SESJE=0. Uruchomienie: npm test */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { EventEmitter } = require('events');

const SRC = path.join(__dirname, '..', 'src');

// ── podstawiona biblioteka node-imap ────────────────────────────────────────
class FakeImap extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.ops = [];
    this.zniszczone = false;
    this.zakonczone = false;
    this._box = undefined;
    FakeImap.instancje.push(this);
  }
  connect() {
    const tryb = FakeImap.tryby.get(this.opts.user) || 'ok';
    if (tryb === 'trzymaj') { this.zwolnij = () => this.emit('ready'); return; }
    if (tryb === 'zle_haslo') {
      setImmediate(() => this.emit('error', Object.assign(new Error('Invalid credentials (Failure)'), { source: 'authentication' })));
      return;
    }
    setImmediate(() => this.emit('ready'));
  }
  end() { this.zakonczone = true; this.ops.push('end'); }
  destroy() { this.zniszczone = true; this.ops.push('destroy'); }
  serverSupports(c) { return c === 'IDLE'; }
  openBox(nazwa, tylkoOdczyt, cb) {
    this.ops.push(`${tylkoOdczyt ? 'EXAMINE' : 'SELECT'} ${nazwa}`);
    if (FakeImap.zawieszone.has(this)) return;           // serwer nie odpowiada
    this._box = { name: nazwa, readOnly: !!tylkoOdczyt, messages: { total: 0 } };
    setImmediate(() => cb(null, this._box));
  }
}
FakeImap.instancje = [];
FakeImap.tryby = new Map();
FakeImap.zawieszone = new Set();

require.cache[require.resolve('imap', { paths: [SRC] })] = {
  id: 'imap', filename: require.resolve('imap', { paths: [SRC] }), loaded: true, exports: FakeImap,
};

const sesje = require(path.join(SRC, 'services/imap-sesje'));
const { rodzajBledu } = require(path.join(SRC, 'services/alarmy-poczty'));

const K = { inbox: 'info', user: 'info@surfstickbell.com', pass: 'tajne-haslo-123', host: 'imap.test', port: 993 };
const K2 = { inbox: 'niko', user: 'niko@surfstickbell.com', pass: 'inne-haslo-456', host: 'imap.test', port: 993 };

// Logi modułu przechwycone (ostrzeżenia o sesjach) — do sprawdzenia, że nie ma w nich haseł.
const logi = [];
const oryginalne = { log: console.log, warn: console.warn, error: console.error };
const lap = (...a) => logi.push(a.map(String).join(' '));
console.log = lap; console.warn = lap; console.error = lap;
test.after(() => { Object.assign(console, oryginalne); });

function reset() {
  sesje._test.resetuj();
  sesje.ustaw({});
  FakeImap.instancje.length = 0;
  FakeImap.tryby.clear();
  FakeImap.zawieszone.clear();
  logi.length = 0;
  delete process.env.POCZTA_STALE_SESJE;
}

const czekajAz = async (warunek, opis, ile = 2000) => {
  for (let i = 0; i < ile; i++) { if (warunek()) return; await new Promise(r => setImmediate(r)); }
  throw new Error(`nie doczekałem się: ${opis}`);
};
const stanSkrzynki = (inbox) => sesje.stan().skrzynki.find(s => s.skrzynka === inbox);

// ── 1. jedno logowanie ──────────────────────────────────────────────────────

test('jedno logowanie na skrzynkę: kolejne prace idą tą samą sesją, połączenie zostaje otwarte', async () => {
  reset();
  const wyniki = [];
  for (let i = 0; i < 3; i++) wyniki.push(await sesje.uzyj(K, {}, async (imap) => { imap.ops.push('praca'); return i; }));
  assert.deepEqual(wyniki, [0, 1, 2]);
  assert.equal(FakeImap.instancje.length, 1, 'jedno połączenie na trzy prace');
  const imap = FakeImap.instancje[0];
  assert.equal(imap.zakonczone || imap.zniszczone, false, 'połączenie nie jest zamykane po pracy');
  // Po pierwszej pracy sesja wraca do INBOX tylko do odczytu i tam czeka.
  assert.deepEqual(imap.ops, ['praca', 'EXAMINE INBOX', 'praca', 'praca']);
  const st = stanSkrzynki('info');
  assert.equal(st.polaczona, true);
  assert.equal(st.logowanOdStartu, 1);
  assert.equal(st.idle, true);
});

test('kolejka: druga praca tej skrzynki czeka na koniec pierwszej, inna skrzynka nie czeka', async () => {
  reset();
  const zdarzenia = [];
  let puscA = null;
  const a = sesje.uzyj(K, {}, async () => { zdarzenia.push('A start'); await new Promise(r => { puscA = r; }); zdarzenia.push('A koniec'); });
  const b = sesje.uzyj(K, {}, async () => { zdarzenia.push('B start'); });
  await sesje.uzyj(K2, {}, async () => { zdarzenia.push('C inna skrzynka'); });
  await czekajAz(() => puscA, 'A trwa');
  assert.ok(zdarzenia.includes('C inna skrzynka'), 'inna skrzynka nie czekała');
  assert.ok(!zdarzenia.includes('B start'), 'B czeka, aż A skończy');
  puscA();
  await Promise.all([a, b]);
  assert.ok(zdarzenia.indexOf('A koniec') < zdarzenia.indexOf('B start'), 'B ruszyła po A');
  assert.equal(FakeImap.instancje.filter(i => i.opts.user === K.user).length, 1, 'A i B jedną sesją');
});

// ── 2. limity czasu ─────────────────────────────────────────────────────────

test('praca ponad limit czasu: sesja do kosza, następna praca loguje się od nowa', async (t) => {
  reset();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let ruszyla = false;
  const p = sesje.uzyj(K, { limitPracyMs: 1000, opisPracy: 'info: INBOX' }, () => { ruszyla = true; return new Promise(() => {}); });
  await czekajAz(() => ruszyla, 'praca ruszyła');
  t.mock.timers.tick(1000);
  await assert.rejects(p, /info: INBOX: przekroczono 1 s/);
  assert.equal(FakeImap.instancje[0].zniszczone, true, 'zawieszone połączenie zniszczone');
  assert.equal(stanSkrzynki('info').polaczona, false);
  assert.equal(await sesje.uzyj(K, {}, async () => 'dalej'), 'dalej');
  assert.equal(FakeImap.instancje.length, 2, 'nowe logowanie po zniszczonej sesji');
});

test('połączenie po limicie: praca dostaje błąd limitu, spóźnione połączenie jest od razu zamykane', async (t) => {
  reset();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  FakeImap.tryby.set(K.user, 'trzymaj');
  const p = sesje.uzyj(K, { opisPolaczenia: 'info: polaczenie IMAP' }, async () => 'nie powinno');
  await czekajAz(() => FakeImap.instancje.length === 1, 'połączenie wisi');
  t.mock.timers.tick(60 * 1000);
  await assert.rejects(p, /info: polaczenie IMAP: przekroczono 60 s/);
  const spoznione = FakeImap.instancje[0];
  assert.equal(spoznione.zniszczone, false, 'próba w toku nie jest niszczona przed gotowością');
  spoznione.zwolnij();
  await czekajAz(() => spoznione.zniszczone, 'spóźnione połączenie zamknięte');
  assert.equal(stanSkrzynki('info').polaczona, false, 'spóźnione połączenie nie zostało sesją');
});

// ── 3. odrzucone logowanie ──────────────────────────────────────────────────

test('odrzucone logowanie: kolejna próba najwcześniej po 15, potem 30 min; do tego czasu ten sam błąd bez łączenia', async (t) => {
  reset();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-04T10:00:00Z') });
  FakeImap.tryby.set(K.user, 'zle_haslo');
  const praca = async () => 'x';
  await assert.rejects(sesje.uzyj(K, {}, praca), /Invalid credentials/);
  assert.equal(FakeImap.instancje.length, 1);
  assert.equal(FakeImap.instancje[0].zniszczone, true, 'odrzucone połączenie zamknięte');
  assert.equal(rodzajBledu('Invalid credentials (Failure)'), 'logowanie', 'alarmy widzą to jako złe hasło');

  // 11:00 w Warszawie: bez logowania do 11:15.
  await assert.rejects(sesje.uzyj(K, {}, praca), (e) => /Invalid credentials/.test(e.message) && /bez ponownego logowania do 11:15/.test(e.message));
  assert.equal(FakeImap.instancje.length, 1, 'w przerwie żadnej próby logowania');
  assert.ok(stanSkrzynki('info').kolejneLogowanieNajwczesniej);

  t.mock.timers.tick(15 * 60 * 1000);
  await assert.rejects(sesje.uzyj(K, {}, praca), /Invalid credentials/);
  assert.equal(FakeImap.instancje.length, 2, 'po 15 min jedna nowa próba');
  await assert.rejects(sesje.uzyj(K, {}, praca), /bez ponownego logowania do 11:45/, 'druga przerwa: 30 min');
  assert.equal(FakeImap.instancje.length, 2);

  // Hasło poprawione na serwerze, ale w IMAP_ACCOUNTS to samo — przerwa trwa.
  FakeImap.tryby.set(K.user, 'ok');
  await assert.rejects(sesje.uzyj(K, {}, praca), /bez ponownego logowania/);
  // Nowe hasło w IMAP_ACCOUNTS = nowe dane skrzynki: logowanie od razu, bez przerwy.
  assert.equal(await sesje.uzyj({ ...K, pass: 'nowe-haslo-789' }, {}, praca), 'x');
  assert.equal(FakeImap.instancje.length, 3);
  assert.equal(stanSkrzynki('info').kolejneLogowanieNajwczesniej, null);
});

test('zmienione dane skrzynki: stara sesja zamknięta (LOGOUT), nowa zalogowana', async () => {
  reset();
  await sesje.uzyj(K, {}, async () => 1);
  await sesje.uzyj({ ...K, pass: 'zmienione' }, {}, async () => 2);
  assert.equal(FakeImap.instancje.length, 2);
  assert.equal(FakeImap.instancje[0].zakonczone, true, 'stara sesja wylogowana');
  assert.equal(FakeImap.instancje[1].zakonczone, false);
});

// ── 4. zerwane połączenie ───────────────────────────────────────────────────

test('serwer zamyka bezczynną sesję: następna praca loguje się od nowa', async () => {
  reset();
  await sesje.uzyj(K, {}, async () => 1);
  FakeImap.instancje[0].emit('close', false);
  assert.equal(stanSkrzynki('info').polaczona, false);
  assert.equal(FakeImap.instancje[0].zniszczone, true);
  assert.equal(await sesje.uzyj(K, {}, async () => 2), 2);
  assert.equal(FakeImap.instancje.length, 2);
});

test('zerwane połączenie w trakcie pracy: praca kończy się od razu błędem, który alarmy biorą za awarię serwera', async () => {
  reset();
  const p = sesje.uzyj(K, {}, (imap) => {
    setImmediate(() => imap.emit('error', new Error('read ECONNRESET')));
    return new Promise(() => {});                         // praca, która sama by nie skończyła
  });
  const blad = await p.then(() => null, e => e);
  assert.match(blad.message, /^info: połączenie IMAP zerwane w trakcie pracy \(read ECONNRESET\)$/);
  assert.equal(rodzajBledu(blad.message), 'serwer');
  assert.equal(await sesje.uzyj(K, {}, async () => 'nowa'), 'nowa');
  assert.equal(FakeImap.instancje.length, 2);
  // Drugi błąd starego gniazda nie wywraca procesu (stały słuchacz 'error').
  FakeImap.instancje[0].emit('error', new Error('drugi błąd'));
});

test('sesja bez pracy dłużej niż minutę jest sprawdzana przed pracą; martwa = nowe logowanie', async (t) => {
  reset();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-04T10:00:00Z') });
  await sesje.uzyj(K, {}, async () => 1);
  const imap = FakeImap.instancje[0];
  const opsPo1 = imap.ops.length;
  t.mock.timers.tick(30 * 1000);
  await sesje.uzyj(K, {}, async () => 2);
  assert.equal(imap.ops.length, opsPo1, 'pół minuty po pracy: bez sprawdzania');
  t.mock.timers.tick(2 * 60 * 1000);
  await sesje.uzyj(K, {}, async () => 3);
  assert.equal(imap.ops[opsPo1], 'EXAMINE INBOX', 'po 2 min: sprawdzenie sesji przed pracą');
  assert.equal(FakeImap.instancje.length, 1, 'żywa sesja bez nowego logowania');

  // Połączenie martwe bez zamknięcia (serwer milczy): sprawdzenie 20 s, potem nowe logowanie.
  t.mock.timers.tick(2 * 60 * 1000);
  FakeImap.zawieszone.add(imap);
  const opsPrzed = imap.ops.length;
  const p = sesje.uzyj(K, {}, async () => 4);
  await czekajAz(() => imap.ops.length === opsPrzed + 1, 'sprawdzenie wysłane');
  t.mock.timers.tick(20 * 1000);
  assert.equal(await p, 4);
  assert.equal(imap.zniszczone, true, 'martwa sesja zniszczona');
  assert.equal(FakeImap.instancje.length, 2, 'praca poszła nowym połączeniem');
  assert.ok(logi.some(l => l.includes('sesja nie odpowiada')));
});

// ── 5. nowa poczta (IDLE) ───────────────────────────────────────────────────

test('IDLE: zgłoszenie nowej poczty w bezczynnej sesji idzie do pollera, w trakcie pracy jest pomijane', async () => {
  reset();
  const zgloszenia = [];
  sesje.ustaw({ naNowaPoczte: (inbox) => zgloszenia.push(inbox) });
  await sesje.uzyj(K, {}, async (imap) => { imap.emit('mail', 5); });   // otwarcie skrzynki w pracy
  assert.deepEqual(zgloszenia, [], 'zgłoszenie z własnej pracy pominięte');
  FakeImap.instancje[0].emit('mail', 1);                                // serwer w IDLE
  assert.deepEqual(zgloszenia, ['info']);
  assert.ok(stanSkrzynki('info').nowaPocztaZgloszona);
  sesje.ustaw({});
  FakeImap.instancje[0].emit('mail', 1);
  assert.deepEqual(zgloszenia, ['info'], 'bez słuchacza nic się nie dzieje');
});

test('po pracy w innym folderze sesja wraca do INBOX tylko do odczytu', async () => {
  reset();
  const otworz = (nazwa, ro) => (imap) => new Promise((ok, zle) => imap.openBox(nazwa, ro, e => (e ? zle(e) : ok())));
  await sesje.uzyj(K, {}, otworz('Sent', true));
  const imap = FakeImap.instancje[0];
  assert.deepEqual(imap.ops.slice(-2), ['EXAMINE Sent', 'EXAMINE INBOX']);
  await sesje.uzyj(K, {}, otworz('INBOX', false));                     // kasowanie kanarka: SELECT
  assert.deepEqual(imap.ops.slice(-2), ['SELECT INBOX', 'EXAMINE INBOX']);
  await sesje.uzyj(K, {}, otworz('INBOX', true));
  assert.equal(imap.ops[imap.ops.length - 1], 'EXAMINE INBOX', 'już w INBOX tylko do odczytu: bez ponownego otwierania');
  assert.equal(imap.ops.filter(o => o === 'EXAMINE INBOX').length, 3);
});

test('zwykły błąd pracy (np. brak folderu) nie psuje sesji', async () => {
  reset();
  await assert.rejects(sesje.uzyj(K, {}, async () => { throw new Error('Mailbox doesn\'t exist: Wysłane'); }), /doesn't exist/);
  assert.equal(stanSkrzynki('info').polaczona, true);
  assert.equal(await sesje.uzyj(K, {}, async () => 'ok'), 'ok');
  assert.equal(FakeImap.instancje.length, 1);
});

// ── 6. zamykanie sesji ──────────────────────────────────────────────────────

test('porzucZajete: wisząca praca przerwana od razu, kolejka skrzynki rusza dalej', async () => {
  reset();
  let ruszyla = false;
  const wiszaca = sesje.uzyj(K, {}, () => { ruszyla = true; return new Promise(() => {}); });
  await czekajAz(() => ruszyla, 'praca wisi');
  const nastepna = sesje.uzyj(K, {}, async () => 'B');
  assert.equal(sesje.porzucZajete('poprzedni cykl porzucony'), 1);
  await assert.rejects(wiszaca, /^Error: info: praca IMAP przerwana — poprzedni cykl porzucony$/);
  assert.equal(await nastepna, 'B');
  assert.equal(FakeImap.instancje[0].zniszczone, true, 'sesja przerwanej pracy do kosza');
  assert.equal(FakeImap.instancje.length, 2);
});

test('zamknijPoza: sesje skrzynek spoza listy (pauza, usunięte) zamknięte, reszta zostaje; zajęta — po pracy', async () => {
  reset();
  await sesje.uzyj(K, {}, async () => 1);
  await sesje.uzyj(K2, {}, async () => 2);
  assert.deepEqual(sesje.zamknijPoza([K2]), ['info']);
  assert.equal(FakeImap.instancje[0].zakonczone, true);
  assert.equal(FakeImap.instancje[1].zakonczone, false);
  assert.equal(stanSkrzynki('info').polaczona, false);

  let pusc = null;
  const praca = sesje.uzyj(K2, {}, () => new Promise(r => { pusc = r; }));
  await czekajAz(() => pusc, 'praca niko trwa');
  sesje.zamknijPoza([]);
  assert.equal(FakeImap.instancje[1].zakonczone, false, 'zajęta sesja czeka na koniec pracy');
  pusc('gotowe');
  assert.equal(await praca, 'gotowe');
  assert.equal(FakeImap.instancje[1].zakonczone, true, 'zamknięta zaraz po pracy');
});

test('zamknijWszystkie (SIGTERM): LOGOUT każdej sesji, wisząca praca przerwana', async () => {
  reset();
  await sesje.uzyj(K, {}, async () => 1);
  let ruszyla = false;
  const wiszaca = sesje.uzyj(K2, {}, () => { ruszyla = true; return new Promise(() => {}); });
  await czekajAz(() => ruszyla, 'praca niko trwa');
  sesje.zamknijWszystkie();
  await assert.rejects(wiszaca, /zamykanie serwera/);
  assert.equal(FakeImap.instancje[0].zakonczone, true);
  assert.ok(FakeImap.instancje[1].zakonczone || FakeImap.instancje[1].zniszczone);
  assert.ok(sesje.stan().skrzynki.every(s => !s.polaczona));
});

test('POCZTA_STALE_SESJE=0: jak dawniej — logowanie na każdą pracę i zamknięcie po niej', async () => {
  reset();
  process.env.POCZTA_STALE_SESJE = '0';
  try {
    await sesje.uzyj(K, {}, async () => 1);
    await sesje.uzyj(K, {}, async () => 2);
    assert.equal(FakeImap.instancje.length, 2, 'dwa logowania');
    assert.ok(FakeImap.instancje.every(i => i.zakonczone), 'każde połączenie zamknięte po pracy');
    assert.ok(FakeImap.instancje.every(i => !i.ops.includes('EXAMINE INBOX')), 'bez powrotu do INBOX (bez IDLE)');
    assert.equal(sesje.stan().wlaczone, false);
  } finally {
    delete process.env.POCZTA_STALE_SESJE;
  }
});

test('stan() i logi: bez haseł i bez loginów', async () => {
  reset();
  FakeImap.tryby.set(K2.user, 'zle_haslo');
  await sesje.uzyj(K, {}, async () => 1);
  await assert.rejects(sesje.uzyj(K2, {}, async () => 2));
  const tekst = JSON.stringify(sesje.stan()) + logi.join('\n');
  for (const tajne of [K.pass, K2.pass, K.user, K2.user]) assert.ok(!tekst.includes(tajne), `w stanie albo logu: ${tajne}`);
  assert.deepEqual(sesje.stan().skrzynki.map(s => s.skrzynka).sort(), ['info', 'niko']);
});
