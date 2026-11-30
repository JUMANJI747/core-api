'use strict';
// Treść maila (30.11.2026): własna część nadawcy bez cytatu, tekst dla modelu,
// obrazki z podpisu i prośba o wypis. Przypadek wzorcowy: odpowiedź w układzie
// maila KS-Sport AG — jedna linia nad podpisem, a pod nim cytat Outlooka bez
// „-----Ursprüngliche Nachricht-----”, sam blok „Von: / Gesendet: / An: / Betreff:”.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { czescWlasna, czescWlasnaMaila, tekstDlaAi, obrazekZPodpisu, wykryjWypis } = require(path.join(__dirname, '..', 'src', 'services', 'tresc-maila'));
const { rodzajBellOutreach } = require(path.join(__dirname, '..', 'src', 'services', 'bell-outreach'));

const PODPIS = '**********************************************\nMuster Sport AG\nHauptstrasse 1\nCH-8000 Zürich\n\ntel. +41 (0)44 000 00 00\n**********************************************';
const NASZ_MAILING = 'Guten Tag,\n\nwir sind Surf Stick Bell und entwickeln die Surf Collection – eine Produktlinie mit hohem Sonnenschutz.\nKatalog und Preise senden wir gerne zu.\n\nWenn Sie keine weiteren E-Mails wünschen, können Sie sich hier abmelden.';
const CYTAT_OUTLOOK = 'Von: Surf Stick Bell <delivery@surfstickbell.com>\nGesendet: Montag, 30. November 2026 13:28\nAn: Muster Sport AG <info@muster-sport.ch>\nBetreff: Muster - Sport - Sonnenschutz für Piste und Berg – das ganze Jahr\n\n\n' + NASZ_MAILING;
const KS_SPORT = {
  fromEmail: 'info@muster-sport.ch',
  fromName: 'Muster Sport AG',
  subject: 'AW: Muster - Sport - Sonnenschutz für Piste und Berg – das ganze Jahr',
  inReplyTo: '<abc@surfstickbell.com>',
  direction: 'INBOUND',
  bodyText: `…bitte vom Newsletter löschen…\n\n\n\n\n${PODPIS}\n\n${CYTAT_OUTLOOK}`,
};

test('KS-Sport: własna część kończy się na „Von:” z „Gesendet:” pod spodem — model dostaje tylko odpowiedź klienta', () => {
  const wlasna = czescWlasnaMaila(KS_SPORT);
  assert.match(wlasna, /^…bitte vom Newsletter löschen…/);
  assert.match(wlasna, /CH-8000 Zürich/, 'podpis klienta zostaje');
  assert.doesNotMatch(wlasna, /Von:|Gesendet|Guten Tag|Surf Collection|abmelden/, 'nasz mailing odcięty');
  assert.equal(tekstDlaAi(KS_SPORT), czescWlasna(KS_SPORT.bodyText));
  assert.doesNotMatch(tekstDlaAi(KS_SPORT), /Surf Collection/);
});

test('nagłówki cytatu w językach kampanii (Outlook, Outlook Mac, Gmail, Apple Mail) i linie „>”', () => {
  const przypadki = [
    ['DE Outlook', 'Danke\n\nVon: Surf Stick Bell <a@b.de>\nGesendet: Montag\nAn: x\nBetreff: y\n\nNASZ'],
    ['DE Outlook Mac', 'Danke\n\nVon: Surf Stick Bell <a@b.de>\nDatum: 30. November 2026 um 13:28:00 MEZ\nAn: x\nBetreff: y\n\nNASZ'],
    ['EN Outlook', 'Thanks\n\nFrom: Surf Stick Bell <a@b.com>\nSent: Monday, November 30, 2026 1:28 PM\nTo: x\nSubject: y\n\nNASZ'],
    ['FR Outlook (spacja przed dwukropkiem)', 'Merci\n\nDe : Surf Stick Bell <a@b.fr>\nEnvoyé : lundi 30 novembre 2026 13:28\nÀ : x\nObjet : y\n\nNASZ'],
    ['FR twarda spacja', 'Merci\n\nDe : Surf Stick Bell <a@b.fr>\nEnvoyé : lundi 30 novembre 2026 13:28\n\nNASZ'],
    ['IT Outlook', 'Grazie\n\nDa: Surf Stick Bell <a@b.it>\nInviato: lunedì 30 novembre 2026 13:28\nA: x\nOggetto: y\n\nNASZ'],
    ['PL Outlook', 'Dzięki\n\nOd: Surf Stick Bell <a@b.pl>\nWysłano: poniedziałek, 30 listopada 2026 13:28\nDo: x\nTemat: y\n\nNASZ'],
    ['ES Outlook', 'Gracias\n\nDe: Surf Stick Bell <a@b.es>\nEnviado: lunes, 30 de noviembre de 2026 13:28\nPara: x\n\nNASZ'],
    ['pogrubione z HTML', 'Danke\n\n*Von:* Surf Stick Bell <a@b.de>\n*Gesendet:* Montag\n\nNASZ'],
    ['Outlook z kreską', 'Danke\n\n________________________________\nFrom: Surf Stick Bell <a@b.com>\nSent: Monday\n\nNASZ'],
    ['DE Gmail', 'Danke\n\nAm Mo., 30. Nov. 2026 um 13:28 Uhr schrieb Surf Stick Bell <delivery@surfstickbell.com>:\n\nNASZ'],
    ['EN Gmail zawinięty', 'Thanks\n\nOn Mon, Nov 30, 2026 at 1:28 PM Surf Stick Bell <\ndelivery@surfstickbell.com> wrote:\n\nNASZ'],
    ['FR Gmail', 'Merci\n\nLe lun. 30 nov. 2026 à 13:28, Surf Stick Bell <a@b.fr> a écrit :\n\nNASZ'],
    ['IT Gmail', 'Grazie\n\nIl giorno lun 30 nov 2026 alle ore 13:28 Surf Stick Bell <a@b.it> ha scritto:\n\nNASZ'],
    ['ES Gmail', 'Gracias\n\nEl lun, 30 nov 2026 a las 13:28, Surf Stick Bell (<a@b.es>) escribió:\n\nNASZ'],
    ['PL Gmail', 'Dzięki\n\nW dniu 30.11.2026 o 13:28 Surf Stick Bell <a@b.pl> napisał(a):\n\nNASZ'],
    ['separator', 'Danke\n\n-----Ursprüngliche Nachricht-----\nVon: x\n\nNASZ'],
    ['Apple Mail przekazanie', 'Siehe unten\n\nBegin forwarded message:\n\nFrom: x\nSubject: y\nDate: z\n\nNASZ'],
    ['cytat „>”', 'Danke\n\n> Guten Tag,\n> NASZ'],
  ];
  for (const [nazwa, tresc] of przypadki) {
    const w = czescWlasna(tresc);
    assert.doesNotMatch(w, /NASZ|Surf Stick Bell|^>/m, nazwa);
    assert.ok(w.length > 0 && w.length <= 14, `${nazwa}: zostaje sama odpowiedź („${w}”)`);
  }
});

test('własnej treści nie ucina: „From:” bez daty pod spodem, zdanie z „wrote:” bez daty, linia klienta nad atrybucją', () => {
  const t1 = 'From: Monday on we are open again.\nTo: all customers — new prices apply.\nBest regards';
  assert.equal(czescWlasna(t1), t1);
  const t2 = 'On my side I wrote:\nwe need 50 pcs';
  assert.equal(czescWlasna(t2), t2);
  const t3 = 'Le produit est super\nLe lun. 30 nov. 2026 à 13:28, Surf Stick Bell <a@b.fr> a écrit :\nNASZ';
  assert.equal(czescWlasna(t3), 'Le produit est super');
  const t4 = 'Am Montag sind wir wieder da.\nDanke';
  assert.equal(czescWlasna(t4), t4, '„Am …” bez „schrieb …:” to zwykłe zdanie');
});

test('tekst dla modelu: odpowiedź → tylko klient; przekazanie, zwykły mail i sam cytat → cała treść', () => {
  assert.equal(tekstDlaAi({ subject: 'AW: x', bodyText: 'Ja bitte\n\nVon: a\nGesendet: b\n\nNASZ' }), 'Ja bitte');
  assert.equal(tekstDlaAi({ subject: 'Anfrage', inReplyTo: '<m@x>', bodyText: 'Ja bitte\n\nVon: a\nGesendet: b\n\nNASZ' }), 'Ja bitte', 'In-Reply-To bez „AW:”');
  const przek = 'FYI\n\nVon: Kunde <k@x.de>\nGesendet: Montag\nBetreff: Bestellung\n\n100 Stück Surf Stick';
  assert.equal(tekstDlaAi({ subject: 'WG: Bestellung', bodyText: przek }), przek, 'przy przekazaniu sedno jest pod nagłówkiem');
  assert.equal(tekstDlaAi({ subject: 'Fwd: Bestellung', inReplyTo: '<m@x>', bodyText: przek }), przek);
  assert.equal(tekstDlaAi({ subject: 'Neue Bestellung', bodyText: przek }), przek, 'nie-odpowiedź bez zmian');
  const samCytat = '> Guten Tag\n> NASZ';
  assert.equal(tekstDlaAi({ subject: 'Re: x', bodyText: samCytat }), samCytat, 'pusta własna część → cała treść');
});

test('obrazki z podpisu (~WRD0000.jpg, małe image001.png, małe inline z cid) nie idą na Telegram; zdjęcia i duże zrzuty — tak', () => {
  const html = '<p>Danke</p><img src="cid:logo123">';
  assert.equal(obrazekZPodpisu({ filename: '~WRD0000.jpg', contentType: 'image/jpeg', size: 400 * 1024 }, html), true, '~WRD zawsze podpis');
  assert.equal(obrazekZPodpisu({ filename: 'image001.png', contentType: 'image/png', size: 8 * 1024 }, ''), true);
  assert.equal(obrazekZPodpisu({ filename: 'Outlook-abc123.png', contentType: 'image/png', size: 3 * 1024 }, ''), true);
  assert.equal(obrazekZPodpisu({ filename: 'logo.png', contentType: 'image/png', size: 12 * 1024, cid: 'logo123' }, html), true, 'małe inline z HTML');
  assert.equal(obrazekZPodpisu({ filename: 'image003.png', contentType: 'image/png', size: 600 * 1024 }, ''), false, 'duży wklejony zrzut zostaje');
  assert.equal(obrazekZPodpisu({ filename: 'IMG_2041.jpg', contentType: 'image/jpeg', size: 15 * 1024 }, html), false, 'zwykły załącznik-zdjęcie zostaje');
  assert.equal(obrazekZPodpisu({ filename: 'zamowienie.pdf', contentType: 'application/pdf', size: 5 * 1024 }, html), false);
  assert.equal(obrazekZPodpisu({ filename: 'image001.png', contentType: 'image/png', data: Buffer.alloc(2048) }, ''), true, 'wiersz z bazy: rozmiar z danych');
});

test('wypis: zwroty z listy właściciela w odpowiedzi rozpoznane; „vom Newsletter erfahren” i stopka naszego cytatu — nie', () => {
  const odp = (tresc) => ({ subject: 'AW: Sonnenschutz', inReplyTo: '<m@x>', fromEmail: 'kunde@shop.de', bodyText: `${tresc}\n\nVon: Surf Stick Bell <d@surfstickbell.com>\nGesendet: Montag\n\n${NASZ_MAILING}` });
  for (const zwrot of [
    '…bitte vom Newsletter löschen…', 'Bitte abmelden.', 'Bitte austragen', 'Bitte aus dem Verteiler nehmen, danke.',
    'Wir möchten keine weiteren E-Mails erhalten.', 'Unsubscribe', 'Please remove me', 'Merci de me désinscrire.',
    'Je ne souhaite plus recevoir vos e-mails.', 'Merci de ne plus recevoir ces messages.', 'Cancellatemi dalla lista', 'Wypiszcie mnie proszę',
    'Löschen Sie uns bitte aus dem Verteiler.', 'Nehmen Sie mich bitte aus Ihrem Newsletter.',
  ]) assert.ok(wykryjWypis(odp(zwrot)), zwrot);
  assert.equal(wykryjWypis(odp('Wir haben vom Newsletter erfahren und hätten gerne einen Katalog.')), null);
  assert.equal(wykryjWypis(odp('Danke, bitte senden Sie uns die Preisliste.')), null, '„abmelden” / „keine weiteren E-Mails” w NASZEJ stopce pod cytatem się nie liczą');
});

test('Bell Outreach: odpowiedź KS-Sport idzie jako „wypisz” (czarna lista), także bez funkcji wstrzykniętych przez poller', () => {
  const r = rodzajBellOutreach(KS_SPORT);
  assert.equal(r.rodzaj, 'wypisz', JSON.stringify(r));
  const zPollera = rodzajBellOutreach({ ...KS_SPORT, wypis: wykryjWypis(KS_SPORT) }, { wykryjWypis, czescWlasnaMaila });
  assert.equal(zPollera.rodzaj, 'wypisz');
  const zwykla = rodzajBellOutreach({ ...KS_SPORT, bodyText: `Gerne, bitte Katalog und Preise senden.\n\n${PODPIS}\n\n${CYTAT_OUTLOOK}` });
  assert.equal(zwykla.rodzaj, 'zainteresowany', 'zainteresowanie z treści klienta, nie z naszego cytatu');
});
