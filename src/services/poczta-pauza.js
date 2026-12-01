'use strict';

/* PAUZA LOGOWANIA DO SKRZYNEK (1.12.2026).
 *
 * Powód: SeoHost po blokadzie z 30.11 zdjął ją 1.12, ale kazał ustawić nowe
 * hasło do info@. Poller co 5 min logował się starym hasłem, serwer uznał to
 * za zgadywanie hasła i zablokował adres serwera CRM — od tej chwili 535
 * „Incorrect authentication data" na KAŻDEJ skrzynce. Właściciel: „zatrzymaj
 * to logowanie do jutra". Wcześniej jedyną drogą była edycja IMAP_ACCOUNTS
 * w Railway.
 *
 * Pauza = poller (INBOX, Wysłane, rescan) i kanarki NIE łączą się ze
 * wstrzymanymi skrzynkami. Wysyłka na żądanie (odpowiedź z CRM, magazyn,
 * windykacja) działa jak dotąd — pauza dotyczy tylko logowań w tle.
 *
 * Config `poczta_pauza` = { wpisy: [{ id, skrzynki?: [inbox], hosty?: [host],
 *   do: ISO, odciski?: { inbox: hmac }, powod, kto, od }] }.
 * Wpis działa do `do` (najwyżej MAX_DNI naprzód). Wpis z odciskami
 * („aż do zmiany hasła") zwalnia skrzynkę wcześniej — gdy jej hasło
 * w IMAP_ACCOUNTS jest już inne niż w chwili wstrzymania. Odcisk to skrócony
 * HMAC z sekretem serwera, nie samo hasło ani jego zwykły skrót. */

const crypto = require('crypto');

const KLUCZ = 'poczta_pauza';
const MAX_DNI = 7;
const MAX_WPISOW = 20;

function odcisk(pass) {
  const sekret = process.env.API_KEY || process.env.PREPROCESS_TOKEN || 'poczta-pauza';
  return crypto.createHmac('sha256', sekret).update(String(pass || '')).digest('hex').slice(0, 16);
}

const host = konto => String((konto && konto.host) || '').trim().toLowerCase();

function pasuje(wpis, konto) {
  return (Array.isArray(wpis.skrzynki) && wpis.skrzynki.includes(konto.inbox))
    || (Array.isArray(wpis.hosty) && wpis.hosty.includes(host(konto)));
}

/** Czy wpis jeszcze trwa (bez patrzenia na hasła). */
function trwa(wpis, teraz) {
  const koniec = Date.parse(wpis && wpis.do);
  return Number.isFinite(koniec) && koniec > teraz;
}

/** Skrzynki wstrzymane TERAZ: Map inbox -> wpis. Czysta funkcja (testy). */
function wstrzymaneTeraz(stan, konta, teraz = Date.now()) {
  const out = new Map();
  for (const w of (stan && Array.isArray(stan.wpisy)) ? stan.wpisy : []) {
    if (!trwa(w, teraz)) continue;
    for (const k of konta || []) {
      if (!k || !k.inbox || out.has(k.inbox) || !pasuje(w, k)) continue;
      // Hasło zmienione od wstrzymania = koniec pauzy tej skrzynki.
      if (w.odciski && w.odciski[k.inbox] && w.odciski[k.inbox] !== odcisk(k.pass)) continue;
      out.set(k.inbox, w);
    }
  }
  return out;
}

async function stan(prisma) {
  const r = await prisma.config.findUnique({ where: { key: KLUCZ } });
  if (!r || !r.value) return { wpisy: [] };
  try {
    const s = JSON.parse(r.value);
    return { wpisy: Array.isArray(s && s.wpisy) ? s.wpisy : [] };
  } catch (_) {
    return { wpisy: [] };
  }
}

async function zapisz(prisma, s) {
  const value = JSON.stringify({ wpisy: s.wpisy });
  await prisma.config.upsert({ where: { key: KLUCZ }, update: { value }, create: { key: KLUCZ, value } });
}

/** Dla pollera: Set skrzynek do pominięcia w tym cyklu. Błąd odczytu = brak pauzy. */
async function wstrzymane(prisma, konta) {
  try {
    return new Set(wstrzymaneTeraz(await stan(prisma), konta).keys());
  } catch (e) {
    console.error('[poczta-pauza] odczyt nieudany:', e.message);
    return new Set();
  }
}

const blad = (status, msg) => Object.assign(new Error(msg), { status });

/** Nowy wpis. konta = IMAP_ACCOUNTS. Zwraca podgląd. */
async function dodaj(prisma, konta, b = {}, teraz = Date.now()) {
  const skrzynki = (Array.isArray(b.skrzynki) ? b.skrzynki : []).map(s => String(s).trim().replace(/@.*$/, '').toLowerCase()).filter(Boolean);
  const hosty = (Array.isArray(b.hosty) ? b.hosty : []).map(h => String(h).trim().toLowerCase()).filter(Boolean);
  if (!skrzynki.length && !hosty.length) throw blad(400, 'podaj skrzynki: ["info", ...] albo hosty: ["h22.seohost.pl"]');
  const koniec = Date.parse(b.do);
  if (!Number.isFinite(koniec) || koniec <= teraz) throw blad(400, 'do: data i godzina końca pauzy w przyszłości (ISO)');
  if (koniec - teraz > MAX_DNI * 24 * 60 * 60 * 1000) throw blad(400, `do: najwyżej ${MAX_DNI} dni naprzód`);
  const znane = new Set((konta || []).map(k => k.inbox));
  const obce = skrzynki.filter(s => !znane.has(s));
  if (obce.length) throw blad(400, `nie ma takich skrzynek w IMAP_ACCOUNTS: ${obce.join(', ')}`);
  const wpis = { id: crypto.randomBytes(4).toString('hex'), do: new Date(koniec).toISOString(), od: new Date(teraz).toISOString(),
    powod: String(b.powod || '').slice(0, 200) || null, kto: String(b.kto || '').slice(0, 60) || null };
  if (skrzynki.length) wpis.skrzynki = skrzynki;
  if (hosty.length) wpis.hosty = hosty;
  const objete = (konta || []).filter(k => pasuje(wpis, k));
  if (!objete.length) throw blad(400, 'żadna skrzynka z IMAP_ACCOUNTS nie pasuje do tej pauzy');
  if (b.az_do_zmiany_hasla) {
    wpis.odciski = {};
    for (const k of objete) wpis.odciski[k.inbox] = odcisk(k.pass);
  }
  const s = await stan(prisma);
  s.wpisy = s.wpisy.filter(w => trwa(w, teraz)).concat(wpis).slice(-MAX_WPISOW);
  await zapisz(prisma, s);
  return podglad(s, konta, teraz);
}

/** Zdejmuje jeden wpis (id) albo wszystkie. */
async function zdejmij(prisma, konta, id, teraz = Date.now()) {
  const s = await stan(prisma);
  const przed = s.wpisy.length;
  s.wpisy = id ? s.wpisy.filter(w => w.id !== id) : [];
  if (id && s.wpisy.length === przed) throw blad(404, 'nie ma pauzy o tym id');
  await zapisz(prisma, s);
  return podglad(s, konta, teraz);
}

/** Widok bez odcisków: wpisy, które trwają, i skrzynki wstrzymane teraz. */
function podglad(s, konta, teraz = Date.now()) {
  const teraz_ = wstrzymaneTeraz(s, konta, teraz);
  return {
    wstrzymane_teraz: [...teraz_.keys()],
    wpisy: (s.wpisy || []).filter(w => trwa(w, teraz)).map(w => ({
      id: w.id, skrzynki: w.skrzynki || [], hosty: w.hosty || [], do: w.do, od: w.od, powod: w.powod, kto: w.kto,
      az_do_zmiany_hasla: !!w.odciski,
      // skrzynki zwolnione wcześniej, bo hasło w IMAP_ACCOUNTS już inne
      zmienione_haslo: w.odciski ? (konta || []).filter(k => w.odciski[k.inbox] && w.odciski[k.inbox] !== odcisk(k.pass)).map(k => k.inbox) : [],
    })),
  };
}

module.exports = { wstrzymane, wstrzymaneTeraz, stan, dodaj, zdejmij, podglad, odcisk, KLUCZ, MAX_DNI };
