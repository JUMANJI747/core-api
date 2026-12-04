'use strict';

/* STAŁE SESJE IMAP POLLERA (4.12.2026, decyzja właściciela: „w Bell mamy
 * stałe połączenie — tak samo trzeba zrobić z CRM, żeby nie robił logowania
 * co 5 min").
 *
 * Było: każdy cykl pollera (co 5 min) logował się do każdej skrzynki osobno
 * po INBOX i osobno po Wysłane, a co godzinę jeszcze raz po rescan — przy
 * 12 skrzynkach na jednym serwerze ok. 300 logowań na godzinę. Lawina nowych
 * połączeń, a przy starym haśle (info@, 30.11 i 1.12) lawina nieudanych
 * logowań, kończyła się blokadą adresu serwera CRM u dostawcy poczty.
 *
 * Teraz każda skrzynka ma JEDNO stałe połączenie: logowanie raz, potem ta
 * sama sesja dla INBOX, Wysłanych, rescanu i kasowania kanarka. Między pracą
 * sesja czeka w INBOX otwartym tylko do odczytu (EXAMINE) w trybie IDLE:
 * node-imap sam ją podtrzymuje (IDLE odnawiany co 3 min), a serwer od razu
 * zgłasza nową pocztę — wtedy `naNowaPoczte(inbox)` (poller czyta samą tę
 * skrzynkę, src/inbox-poller.js).
 *
 * Zasady:
 *  - jedna praca naraz na skrzynkę (kolejka); praca ma limit czasu, a po jego
 *    przekroczeniu albo zerwaniu połączenia sesja idzie do kosza i następna
 *    praca loguje się od nowa;
 *  - sesja bez pracy dłużej niż SPRAWDZ_PO_MS jest przed pracą sprawdzana
 *    (EXAMINE INBOX, limit 20 s): martwe połączenie, którego serwer nie
 *    zamknął jawnie, nie zjada limitu pracy i nie wstrzymuje cyklu;
 *  - po odrzuconym logowaniu (złe hasło) kolejna próba najwcześniej po 15,
 *    potem 30 i 60 min — do tego czasu praca kończy się od razu tym samym
 *    błędem (alarmy działają jak dotąd), bez łączenia z serwerem;
 *  - zmienione dane skrzynki = nowa sesja; skrzynka wstrzymana
 *    (services/poczta-pauza.js) albo usunięta z IMAP_ACCOUNTS = sesja
 *    zamknięta (`zamknijPoza`); porzucony cykl przerywa trwającą pracę
 *    (`porzucZajete`), żeby nowy cykl nie czekał za nią w kolejce;
 *  - POCZTA_STALE_SESJE=0 = jak dawniej: logowanie na każdą pracę i
 *    zamknięcie po niej (bez IDLE) — do wycofania bez zmiany kodu.
 * W logach i w GET /poczta/poller tylko skrzynka, czasy i treść błędu — bez
 * haseł i bez treści maili. */

const Imap = require('imap');
const crypto = require('crypto');
const { rodzajBledu } = require('./alarmy-poczty');

const MIN = 60 * 1000;
const LIMIT_POLACZENIA_MS = 60 * 1000;      // jak dawne polaczZLimitem w pollerze
const LIMIT_PRACY_MS = 10 * MIN;            // siatka bezpieczeństwa; poller daje własne, krótsze limity
const SPRAWDZ_PO_MS = 60 * 1000;            // sesja bez pracy dłużej = sprawdzenie przed pracą
const LIMIT_SPRAWDZENIA_MS = 20 * 1000;
const LIMIT_POWROTU_MS = 30 * 1000;         // powrót do INBOX po pracy
const PRZERWY_PO_ZLYM_LOGOWANIU_MS = [15 * MIN, 30 * MIN, 60 * MIN];
const LOGOUT_MS = 5000;                     // tyle czeka LOGOUT, potem gniazdo zamykamy twardo

const sesje = new Map();                    // inbox -> sesja
let sluchaczPoczty = null;                  // (inbox) => void — ustawia poller

const wlaczone = () => String(process.env.POCZTA_STALE_SESJE || '').trim() !== '0';
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const godzina = (ms) => new Date(ms).toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' });
const tekstBledu = (e) => String((e && e.message) || e || '');

// Odcisk danych logowania tylko w pamięci — zmiana hasła, hosta albo loginu = nowa sesja.
function odciskKonta(k) {
  return crypto.createHash('sha256')
    .update([k.user, k.pass, k.host, k.port].map((x) => String(x == null ? '' : x)).join('\n'))
    .digest('hex').slice(0, 16);
}

function sesjaDla(inbox) {
  let s = sesje.get(inbox);
  if (!s) {
    s = {
      inbox, imap: null, zywa: false, odcisk: null,
      ogon: Promise.resolve(), zajeta: false, zadanie: null, zamknijPoPracy: false,
      smierc: null, zabij: null,          // obietnica odrzucana, gdy BIEŻĄCE połączenie padnie
      polaczonoO: 0, ostatniaPracaO: 0, nowaPocztaO: 0, logowan: 0,
      zleLogowania: 0, bladLogowania: null, nastepnaProbaO: 0,
      ostatniBlad: null, ostatniBladO: 0,
    };
    sesje.set(inbox, s);
  }
  return s;
}

// Budzik, który nie trzyma procesu przy życiu (praca porzucona przez zerwane
// połączenie albo przerwanie nie czeka do końca swojego limitu).
function budzikBezBlokady(fn, ms) {
  const t = setTimeout(fn, ms);
  if (t && typeof t.unref === 'function') t.unref();
  return t;
}

function zLimitem(obietnica, ms, opis) {
  let budzik;
  const limit = new Promise((_, odrzuc) => {
    budzik = budzikBezBlokady(() => odrzuc(new Error(`${opis}: przekroczono ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([obietnica, limit]).finally(() => clearTimeout(budzik));
}

/** Gniazdo do kosza od razu. node-imap destroy() tylko kończy gniazdo (FIN) —
 *  serwer, który nie odpowiada, trzymałby je dalej otwarte. */
function zniszczPolaczenie(imap) {
  if (!imap) return;
  try { imap.destroy(); } catch (_) {}
  try { if (imap._sock && typeof imap._sock.destroy === 'function') imap._sock.destroy(); } catch (_) {}
}

function przyjmijPolaczenie(s, imap) {
  s.imap = imap;
  s.zywa = true;
  s.polaczonoO = Date.now();
  s.smierc = new Promise((_, odrzuc) => { s.zabij = odrzuc; });
  s.smierc.catch(() => {});
}

/** Odpina połączenie od sesji (bez zamykania) i zwraca je. */
function odlacz(s) {
  const imap = s.imap;
  s.imap = null;
  s.zywa = false;
  s.smierc = null;
  s.zabij = null;
  return imap;
}

/** Obietnica, która odrzuci się, gdy to połączenie padnie (już padło = od razu). */
function smiercPolaczenia(s, imap) {
  if (s.imap === imap && s.smierc) return s.smierc;
  return Promise.reject(new Error(`${s.inbox}: połączenie IMAP zerwane w trakcie pracy`));
}

function zniszczSesje(s) {
  zniszczPolaczenie(odlacz(s));
}

/** Zamknięcie grzeczne (LOGOUT); gdy serwer nie odpowie w LOGOUT_MS — twarde. */
function zamknijSesje(s) {
  s.zamknijPoPracy = false;
  const imap = odlacz(s);
  if (!imap) return;
  try { imap.end(); } catch (_) { zniszczPolaczenie(imap); return; }
  const t = setTimeout(() => zniszczPolaczenie(imap), LOGOUT_MS);
  if (t && typeof t.unref === 'function') t.unref();
}

/** Połączenie padło ('error' / 'close' / 'end' po gotowości). Liczy się tylko
 *  bieżące połączenie sesji — stare i spóźnione są już nieważne. */
function koniecPolaczenia(s, imap, blad) {
  if (s.imap !== imap) return;
  const zabij = s.zabij;
  odlacz(s);
  zniszczPolaczenie(imap);
  const opis = blad && blad.message ? blad.message : 'serwer zamknął połączenie';
  // W trakcie pracy: praca (albo sprawdzenie sesji przed nią) dostaje błąd od razu.
  if (s.zajeta) { if (zabij) zabij(new Error(`${s.inbox}: połączenie IMAP zerwane w trakcie pracy (${opis})`)); }
  else console.warn(`[imap-sesje] ${s.inbox}: sesja zamknięta między pracami (${opis}) — następna praca zaloguje się od nowa`);
}

/** Nowa poczta zgłoszona przez serwer (EXISTS w IDLE). W trakcie pracy
 *  'mail' przychodzi też przy samym otwarciu skrzynki — liczy się tylko
 *  sesja bezczynna, która czeka w INBOX. */
function nowaPoczta(s, imap) {
  if (s.imap !== imap || !s.zywa || s.zajeta) return;
  s.nowaPocztaO = Date.now();
  if (typeof sluchaczPoczty !== 'function') return;
  try { sluchaczPoczty(s.inbox); } catch (e) { console.error(`[imap-sesje] ${s.inbox}: obsługa nowej poczty nieudana:`, e.message); }
}

function nowePolaczenie(account) {
  return new Imap({
    user: account.user,
    password: account.pass,
    host: account.host,
    port: account.port,
    tls: true,
    tlsOptions: { rejectUnauthorized: false },
    connTimeout: 30000,
    authTimeout: 15000,
    // IDLE odnawiany co 3 min daje ruch na gnieździe; 5 min ciszy = martwe połączenie.
    socketTimeout: 5 * MIN,
    // Serwer bez IDLE dostaje NOOP co 30 s (też przynosi zgłoszenia nowej poczty).
    keepalive: { interval: 30000, idleInterval: 3 * MIN, forceNoop: false },
  });
}

/** Nowe połączenie pod limitem czasu. Połączenie, które dojdzie po limicie,
 *  zamykamy od razu (bez osieroconych sesji — 22.10.2026). */
function polacz(s, account, limitMs, opis) {
  return new Promise((resolve, reject) => {
    let imap;
    try { imap = nowePolaczenie(account); } catch (e) { reject(e); return; }
    let gotowe = false;
    let rozstrzygniete = false;
    const budzik = budzikBezBlokady(() => {
      if (rozstrzygniete) return;
      rozstrzygniete = true;
      reject(new Error(`${opis}: przekroczono ${Math.round(limitMs / 1000)} s`));
    }, limitMs);
    const odrzuc = (blad) => {
      if (rozstrzygniete) return;
      rozstrzygniete = true;
      clearTimeout(budzik);
      reject(blad);
    };
    // Stały słuchacz 'error': bez niego drugi błąd gniazda wywróciłby proces.
    // Błąd przed gotowością (np. odrzucone logowanie) = gniazdo do kosza od razu.
    imap.on('error', (e) => {
      if (gotowe) { koniecPolaczenia(s, imap, e); return; }
      odrzuc(e);
      zniszczPolaczenie(imap);
    });
    imap.once('close', () => { if (gotowe) koniecPolaczenia(s, imap, null); else odrzuc(new Error('polaczenie IMAP zamkniete przed gotowoscia')); });
    imap.once('end', () => { if (gotowe) koniecPolaczenia(s, imap, null); else odrzuc(new Error('polaczenie IMAP zakonczone przed gotowoscia')); });
    imap.on('mail', () => nowaPoczta(s, imap));
    imap.once('ready', () => {
      gotowe = true;
      if (rozstrzygniete) { zniszczPolaczenie(imap); return; }   // spóźnione — po limicie
      rozstrzygniete = true;
      clearTimeout(budzik);
      resolve(imap);
    });
    try { imap.connect(); } catch (e) { odrzuc(e); }
  });
}

function otworzInbox(imap) {
  return new Promise((resolve, reject) => {
    try { imap.openBox('INBOX', true, (e) => (e ? reject(e) : resolve())); } catch (e) { reject(e); }
  });
}

/** Po pracy sesja wraca do INBOX tylko do odczytu — tam IDLE zgłasza nową pocztę. */
async function wrocDoInbox(s, imap) {
  const box = imap._box;
  if (box && box.name === 'INBOX' && box.readOnly === true) return;
  await zLimitem(otworzInbox(imap), LIMIT_POWROTU_MS, `${s.inbox}: powrót do INBOX`);
}

const przerwana = (s) => new Error(`${s.inbox}: praca IMAP przerwana`);

/** Gotowe połączenie dla pracy: żywa sesja albo nowe logowanie. */
async function gotowePolaczenie(s, account, o, z) {
  const odcisk = odciskKonta(account);
  if (s.imap && s.odcisk !== odcisk) {
    console.log(`[imap-sesje] ${s.inbox}: zmienione dane skrzynki — nowa sesja`);
    zamknijSesje(s);
  }
  if (s.imap && s.zywa) {
    if (Date.now() - s.ostatniaPracaO < SPRAWDZ_PO_MS) return s.imap;
    const imap = s.imap;
    try {
      await Promise.race([
        zLimitem(otworzInbox(imap), LIMIT_SPRAWDZENIA_MS, `${s.inbox}: sprawdzenie sesji`),
        smiercPolaczenia(s, imap),
      ]);
    } catch (e) {
      if (!z.przerwane && s.imap === imap) {
        console.warn(`[imap-sesje] ${s.inbox}: sesja nie odpowiada (${e.message}) — loguję się od nowa`);
        zniszczSesje(s);
      }
    }
    if (z.przerwane) throw przerwana(s);
    if (s.imap === imap && s.zywa) return imap;
  }
  if (s.odcisk !== odcisk) {
    s.odcisk = odcisk;
    s.zleLogowania = 0;
    s.bladLogowania = null;
    s.nastepnaProbaO = 0;
  }
  if (s.bladLogowania && Date.now() < s.nastepnaProbaO) {
    throw new Error(`${s.bladLogowania} (bez ponownego logowania do ${godzina(s.nastepnaProbaO)})`);
  }
  s.logowan++;
  let imap;
  try {
    imap = await polacz(s, account, o.limitPolaczeniaMs || LIMIT_POLACZENIA_MS, o.opisPolaczenia || `${s.inbox}: polaczenie IMAP`);
  } catch (e) {
    s.ostatniBlad = tekstBledu(e).slice(0, 200);
    s.ostatniBladO = Date.now();
    if (rodzajBledu(tekstBledu(e)) === 'logowanie') {
      s.zleLogowania++;
      s.bladLogowania = tekstBledu(e).slice(0, 200);
      s.nastepnaProbaO = Date.now() + PRZERWY_PO_ZLYM_LOGOWANIU_MS[Math.min(s.zleLogowania, PRZERWY_PO_ZLYM_LOGOWANIU_MS.length) - 1];
      console.warn(`[imap-sesje] ${s.inbox}: serwer odrzucił logowanie — kolejna próba najwcześniej o ${godzina(s.nastepnaProbaO)}`);
    }
    throw e;
  }
  if (z.przerwane) { zniszczPolaczenie(imap); throw przerwana(s); }
  przyjmijPolaczenie(s, imap);
  s.zleLogowania = 0;
  s.bladLogowania = null;
  s.nastepnaProbaO = 0;
  return imap;
}

/** Po nieudanej pracy: przekroczony czas albo przerwanie = sesja do kosza
 *  (połączenie może być w połowie polecenia); zwykły błąd pracy (np. brak
 *  folderu) zostawia sesję, jeśli wróci do INBOX. */
async function posprzataj(s, imap, e, przerwanie) {
  if (!imap || s.imap !== imap) return;
  if ((e && e.przerwanie) || /przekroczono/.test(tekstBledu(e))) { zniszczSesje(s); return; }
  if (!wlaczone()) return;
  try {
    await Promise.race([wrocDoInbox(s, imap), przerwanie, smiercPolaczenia(s, imap)]);
    s.ostatniaPracaO = Date.now();
  } catch (_) {
    if (s.imap === imap) zniszczSesje(s);
  }
}

async function wykonaj(s, account, o, praca) {
  const z = { przerwane: false, przerwij: null };
  const przerwanie = new Promise((_, odrzuc) => {
    z.przerwij = (blad) => {
      if (z.przerwane) return;
      z.przerwane = true;
      blad.przerwanie = true;
      odrzuc(blad);
    };
  });
  przerwanie.catch(() => {});
  s.zajeta = true;
  s.zadanie = z;
  let imap = null;
  let budzikPracy = null;
  try {
    imap = await Promise.race([gotowePolaczenie(s, account, o, z), przerwanie]);
    // Limit pracy z własnym budzikiem: kasowany w finally także wtedy, gdy
    // pracę skończyło zerwane połączenie albo przerwanie.
    const limitPracyMs = o.limitPracyMs || LIMIT_PRACY_MS;
    const limitPracy = new Promise((_, odrzuc) => {
      budzikPracy = budzikBezBlokady(() => odrzuc(new Error(`${o.opisPracy || `${s.inbox}: praca IMAP`}: przekroczono ${Math.round(limitPracyMs / 1000)} s`)), limitPracyMs);
    });
    limitPracy.catch(() => {});
    const wynik = await Promise.race([
      Promise.resolve().then(() => praca(imap)),
      limitPracy,
      przerwanie,
      smiercPolaczenia(s, imap),
    ]);
    s.ostatniaPracaO = Date.now();
    if (wlaczone() && s.imap === imap) {
      // Praca się udała — kłopot z powrotem do INBOX psuje tylko sesję, nie wynik.
      try { await Promise.race([wrocDoInbox(s, imap), przerwanie, smiercPolaczenia(s, imap)]); }
      catch (e) {
        if (s.imap === imap) zniszczSesje(s);
        if (!e.przerwanie) console.warn(`[imap-sesje] ${e.message} — sesja do wymiany`);
      }
    }
    return wynik;
  } catch (e) {
    await posprzataj(s, imap, e, przerwanie);
    throw e;
  } finally {
    clearTimeout(budzikPracy);
    s.zajeta = false;
    s.zadanie = null;
    if (s.zamknijPoPracy || !wlaczone()) {
      if (s.imap) zamknijSesje(s);
      s.zamknijPoPracy = false;
    }
  }
}

/**
 * Praca na sesji skrzynki: `praca(imap)` dostaje gotowe połączenie, wynik
 * pracy wraca do wołającego. Jedna praca naraz na skrzynkę.
 * opcje: { opisPolaczenia, limitPolaczeniaMs, opisPracy, limitPracyMs }.
 * Błąd połączenia ma treść jak dawniej („<opis>: przekroczono 60 s", błąd
 * serwera), więc bezpiecznik i alarmy pollera rozpoznają go jak dotąd.
 */
async function uzyj(account, opcje, praca) {
  if (!account || !account.inbox) throw new Error('imap-sesje: brak skrzynki');
  if (typeof praca !== 'function') throw new Error('imap-sesje: brak pracy');
  const s = sesjaDla(account.inbox);
  const poprzednia = s.ogon;
  let zwolnij;
  s.ogon = new Promise((r) => { zwolnij = r; });
  try {
    await poprzednia;
    return await wykonaj(s, account, opcje || {}, praca);
  } finally {
    zwolnij();
  }
}

/** Porzucony cykl pollera: trwające prace dostają błąd od razu, ich sesje
 *  idą do kosza, a kolejka skrzynki rusza dalej. Zwraca liczbę przerwanych. */
function porzucZajete(powod) {
  let n = 0;
  for (const s of sesje.values()) {
    if (!s.zadanie) continue;
    s.zadanie.przerwij(new Error(`${s.inbox}: praca IMAP przerwana — ${powod || 'cykl porzucony'}`));
    n++;
  }
  return n;
}

/** Zamyka sesję skrzynki (zajętą — zaraz po bieżącej pracy). */
function zamknij(inbox) {
  const s = sesje.get(inbox);
  if (!s || !s.imap) return false;
  if (s.zajeta) { s.zamknijPoPracy = true; return true; }
  zamknijSesje(s);
  return true;
}

/** Zamyka sesje skrzynek spoza listy (pauza, usunięte z IMAP_ACCOUNTS). */
function zamknijPoza(konta) {
  const zostaja = new Set((konta || []).map((k) => k && k.inbox).filter(Boolean));
  const zamkniete = [];
  for (const s of sesje.values()) {
    if (zostaja.has(s.inbox) || !s.imap) continue;
    zamknij(s.inbox);
    zamkniete.push(s.inbox);
  }
  if (zamkniete.length) console.log(`[imap-sesje] zamknięte sesje skrzynek poza cyklem (pauza albo spoza IMAP_ACCOUNTS): ${zamkniete.join(', ')}`);
  return zamkniete;
}

/** Zamknięcie serwera (SIGTERM): przerwane prace, LOGOUT wszystkich sesji. */
function zamknijWszystkie() {
  for (const s of sesje.values()) {
    if (s.zadanie) s.zadanie.przerwij(new Error(`${s.inbox}: praca IMAP przerwana — zamykanie serwera`));
    if (s.imap) zamknijSesje(s);
  }
}

/** Poller rejestruje tu odczyt nowej poczty (null = bez reakcji na IDLE). */
function ustaw({ naNowaPoczte } = {}) {
  sluchaczPoczty = typeof naNowaPoczte === 'function' ? naNowaPoczte : null;
}

/** Diagnostyka do GET /poczta/poller — bez haseł i bez treści maili. */
function stan() {
  const teraz = Date.now();
  return {
    wlaczone: wlaczone(),
    skrzynki: [...sesje.values()].map((s) => ({
      skrzynka: s.inbox,
      polaczona: !!(s.imap && s.zywa),
      zajeta: s.zajeta,
      polaczonaOd: s.imap && s.zywa ? iso(s.polaczonoO) : null,
      logowanOdStartu: s.logowan,
      idle: s.imap && typeof s.imap.serverSupports === 'function' ? !!s.imap.serverSupports('IDLE') : null,
      ostatniaPraca: iso(s.ostatniaPracaO),
      nowaPocztaZgloszona: iso(s.nowaPocztaO),
      ostatniBlad: s.ostatniBlad,
      ostatniBladO: iso(s.ostatniBladO),
      kolejneLogowanieNajwczesniej: s.nastepnaProbaO > teraz ? iso(s.nastepnaProbaO) : null,
    })),
  };
}

module.exports = {
  uzyj, porzucZajete, zamknij, zamknijPoza, zamknijWszystkie, ustaw, stan,
  SPRAWDZ_PO_MS, PRZERWY_PO_ZLYM_LOGOWANIU_MS,
  _test: {
    sesje,
    resetuj() {
      for (const s of sesje.values()) {
        if (s.zadanie) s.zadanie.przerwij(new Error(`${s.inbox}: reset testu`));
        zniszczPolaczenie(s.imap);
      }
      sesje.clear();
    },
  },
};
