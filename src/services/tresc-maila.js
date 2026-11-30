'use strict';

/* TREŚĆ MAILA — co napisał nadawca, co idzie do modelu, co na Telegram.
 *
 * 30.11.2026, KS-Sport AG (delivery@, „AW: KS - Sport - Sonnenschutz…”): klient
 * napisał jedną linię nad podpisem („…bitte vom Newsletter löschen…”), a pod
 * podpisem Outlook zacytował nasz mailing BEZ „-----Ursprüngliche Nachricht-----”,
 * samym blokiem „Von: / Gesendet: / An: / Betreff:”. Model dostawał pierwsze 800
 * znaków CAŁEGO maila i przetłumaczył nasz mailing — Telegram pokazał nasz tekst
 * zamiast odpowiedzi klienta, razem z obrazkami z jego podpisu. Prośby o wypis
 * nie rozpoznał żaden wzorzec, więc do Bell Outreach poszła jako „odpowiedz”
 * i adres nie trafił na czarną listę.
 *
 * Moduł bez zależności od pollera (require pollera uruchamia polling):
 *  - czescWlasna(tekst) — własna część nadawcy. Kończy się na pierwszej linii
 *    cytatu: nagłówek „Von:/From:/De :/Da:/Od:/Van:”, gdy w kolejnych liniach jest
 *    „Gesendet:/Sent:/Date:/Datum:/Envoyé :/Inviato:/Data:/Wysłano:/Enviado:/
 *    Verzonden:/Odesláno:”; „Am … schrieb …:”, „On … wrote:” i odpowiedniki
 *    (także zawinięte na dwie linie); „-----Original Message-----” i podobne;
 *    linia zaczynająca się od „>”;
 *  - tekstDlaAi(mail) — odpowiedź: tylko własna część; przekazanie (Fwd:/WG:/TR:…),
 *    zwykły mail albo pusta własna część: cała treść;
 *  - obrazekZPodpisu(zalacznik, html) — ~WRD0000.jpg, małe image001.png /
 *    Outlook-….png i małe obrazki inline (cid w HTML) nie idą na Telegram;
 *  - wykryjWypis(mail) — prośba o wypis z mailingu (wzorce w językach kampanii). */

// ---------- granica cytatu ----------

const NAGLOWEK_OD_RE = /^[\s*_]*(von|from|de|da|od|van)\s*:/i;
const NAGLOWEK_DATY_RE = /^[\s*_]*(gesendet|sent|date|datum|envoy(é|e)|inviato|data|wys(ł|l)ano|enviad[oa]|verzonden|odesl(á|a)no)\s*:/i;
const OKNO_NAGLOWKA = 6; // tyle linii po „Von:” szukamy „Gesendet:” / „Sent:”
// Atrybucja kończy się dwukropkiem i ma datę, godzinę albo adres — inaczej
// zdanie klienta „On Monday I wrote: …” ucięłoby jego własną treść.
const ATRYBUCJA_RE = /^\s*(am|on|le|il|el|w\s+dniu|op|em)\s.{3,160}\s(schrieb|wrote|a\s+(é|e)crit|ha\s+scritto|escribi(ó|o)|napisa(ł|l)|schreef|escreveu)[^\n]*:\s*$/i;
const ATRYBUCJA_ZNAK_RE = /\d{1,2}[:.]\d{2}|\b\d{4}\b|@/;
const SEPARATOR_RE = /^\s*[-_=]{2,}\s*(original(\s+message|nachricht)?|urspr(ü|ue|u)ngliche\s+nachricht|mensaje\s+original|message\s+d'origine|messaggio\s+originale|wiadomo(ś|s)(ć|c)\s+oryginalna|oorspronkelijk\s+bericht|mensagem\s+original|forwarded\s+message|weitergeleitete\s+nachricht|message\s+transf(é|e)r(é|e)|messaggio\s+inoltrato|mensaje\s+reenviado|wiadomo(ś|s)(ć|c)\s+przekazana)/i;
const POCZATEK_PRZEKAZANIA_RE = /^\s*(begin forwarded message|anfang der weitergeleiteten nachricht|d(é|e)but du message r(é|e)exp(é|e)di(é|e))\s*:?\s*$/i;
// Zapas, gdy treść z HTML-a straciła podziały linii: „Von: … Gesendet:” w jednym ciągu.
const NAGLOWEK_W_LINII_RE = /(^|[\s>*_])(von|from|de|da|od|van)\s*:\s[^\n]{3,300}?\s(gesendet|sent|date|datum|envoy(é|e)|inviato|wys(ł|l)ano|enviad[oa]|verzonden|odesl(á|a)no)\s*:/i;

const atrybucja = (s) => ATRYBUCJA_RE.test(s) && ATRYBUCJA_ZNAK_RE.test(s);

/** Indeks linii, od której zaczyna się cytat albo przekazana wiadomość; -1 = brak. */
function liniaCytatu(linie) {
  for (let i = 0; i < linie.length; i++) {
    const l = linie[i];
    if (/^\s*>/.test(l) || SEPARATOR_RE.test(l) || POCZATEK_PRZEKAZANIA_RE.test(l)) return i;
    if (atrybucja(l)) return i;
    // Atrybucja zawinięta na dwie linie („On Mon, … Bell <” + „delivery@… wrote:”).
    // Łączymy tylko, gdy pierwsza linia ma datę/godzinę/adres, a druga sama nie jest
    // atrybucją — inaczej „Le produit est super” nad prawdziwą atrybucją by przepadło.
    const nast = linie[i + 1] || '';
    if (ATRYBUCJA_ZNAK_RE.test(l) && !atrybucja(nast) && atrybucja(`${l} ${nast}`)) return i;
    if (NAGLOWEK_OD_RE.test(l)) {
      for (let j = i + 1; j <= i + OKNO_NAGLOWKA && j < linie.length; j++) {
        if (NAGLOWEK_DATY_RE.test(linie[j])) return i;
      }
    }
  }
  return -1;
}

/** Własna część nadawcy (bez cytatu i przekazanej wiadomości), bez limitu długości. */
function czescWlasna(tekst) {
  const body = String(tekst || '');
  const linie = body.split(/\r?\n/);
  const n = liniaCytatu(linie);
  let wlasna;
  if (n >= 0) wlasna = linie.slice(0, n).join('\n');
  else {
    const m = NAGLOWEK_W_LINII_RE.exec(body);
    wlasna = m ? body.slice(0, m.index + m[1].length) : body;
  }
  // Separator Outlooka „________________________________” nad nagłówkiem cytatu.
  return wlasna.replace(/(\n[ \t]*_{5,}[ \t]*)+\s*$/, '').replace(/\s+$/, '');
}

/** Własna część maila (pole bodyText) — do wzorców wypisu i Bell Outreach, max 1200 zn. */
function czescWlasnaMaila(mail) {
  return czescWlasna(mail && mail.bodyText).slice(0, 1200);
}

// ---------- co idzie do modelu (klasyfikacja + tłumaczenie na Telegram) ----------

const ODPOWIEDZ_TEMAT_RE = /^\s*(re|aw|odp|sv|antw|ref|r|rif|réf)\s*:/i;
const PRZEKAZANIE_TEMAT_RE = /^\s*(fwd?|wg|tr|enc|rv|i|pd|vs|vb|doorst|wtr)\s*:/i;

function tekstDlaAi(mail) {
  const tresc = String((mail && mail.bodyText) || '');
  const temat = String((mail && mail.subject) || '');
  if (PRZEKAZANIE_TEMAT_RE.test(temat)) return tresc; // sedno przekazania jest pod nagłówkiem
  const odpowiedz = !!(mail && mail.inReplyTo) || ODPOWIEDZ_TEMAT_RE.test(temat);
  if (!odpowiedz) return tresc;
  const wlasna = czescWlasna(tresc).trim();
  return wlasna || tresc;
}

// ---------- obrazki z podpisu ----------

const MAX_OBRAZEK_PODPISU = 100 * 1024; // logo i ikonki są małe; zrzut czy zdjęcie towaru — nie
function obrazekZPodpisu(zalacznik, html) {
  const a = zalacznik || {};
  const nazwa = String(a.filename || '');
  const typ = String(a.contentType || '');
  if (!/^image\//i.test(typ) && !/\.(png|jpe?g|gif|bmp)$/i.test(nazwa)) return false;
  if (/^~WRD\d+\.(jpe?g|png|gif|bmp)$/i.test(nazwa)) return true; // Word/Outlook: zawsze podpis
  const rozmiar = Number(a.size || (a.buffer ? a.buffer.length : 0) || (a.data ? a.data.length : 0)) || 0;
  if (rozmiar >= MAX_OBRAZEK_PODPISU) return false;
  if (/^(image\d{3,}|outlook-[\w-]+)\.(png|jpe?g|gif|bmp)$/i.test(nazwa)) return true;
  return !!(a.cid && html && String(html).includes(`cid:${a.cid}`));
}

// ---------- prośba o wypis z mailingu ----------

/* PROŚBA O WYPIS (13.10.2026; historia w inbox-poller.js). Wzorce w językach
 * kampanii, sprawdzane w temacie i we WŁASNEJ części maila. */
const WZORCE_WYPISU = [
  /unsubscrib/i, /\bopt[ -]?out\b/i, /\b(remove|take|delete)\s+(me|us|our\s+\w+)\s+(from|off)\b/i, /\bstop\s+(sending|emailing|contacting)/i, /\bdo\s+not\s+(contact|email)\s+(me|us)/i, /\bno\s+(more|further)\s+(e-?mails|messages)/i,
  /abmelden|abbestellen|austragen/i, /l(ö|oe)sch(t|en)\b.{0,40}\b(kontakt|adresse|uns)/i, /\b(aus|von)\s+(eurer|ihrer|der|eure|ihre)\s+(liste|verteiler)/i, /keine\s+(weiteren\s+)?(e-?mails|mails|werbung|nachrichten|newsletter)/i, /nicht\s+mehr\s+(kontaktieren|anschreiben|schreiben|zusenden|senden)/i, /\bkein\s+interesse\b/i,
  /wypisz|wypisa|usu(ń|n)\s+(mnie|nas|nasz)/i, /prosz(ę|e)\s+(nie|o\s+nie)\s+(wysy|pisa)/i,
  /d(é|e)sabonn|d(é|e)sinscri/i, /ne\s+(\S+\s+){0,2}plus\s+(recevoir|m'envoyer|nous\s+envoyer)/i, /(retirez|supprimez|enlevez)[- ]?(moi|nous|notre)/i,
  /darse\s+de\s+baja|dar(me|nos|se)\s+de\s+baja|baja\s+de\s+(la\s+)?lista/i, /no\s+(deseo|quiero|queremos|deseamos)\s+recibir/i, /dejen?\s+de\s+(enviar|mandar)/i, /elim(í|i)n(e|en|ar)(me|nos)/i,
  /rimuov|cancellat(e|emi|eci)|disiscri/i, /non\s+(voglio|vogliamo)\s+(più\s+)?ricevere/i,
  /uitschrijven|afmelden/i, /geen\s+(e-?mails|mails|berichten)\s+meer/i,
  /cancelar\s+(a\s+)?(subscri|inscri)|remover?\s+(o\s+)?(meu|nosso)\s+(e-?mail|contacto)/i,
  // 30.11.2026 (KS-Sport AG): „bitte vom Newsletter löschen”, „aus dem Verteiler nehmen”.
  // Lista + czasownik usunięcia w jednym zdaniu — samo „vom Newsletter erfahren” to nie wypis.
  /\b(vom|aus|von)\b[^.!?\n]{0,25}\b(newsletter|verteiler|mailing|liste|e-?mail-?liste|adressliste|kontaktliste)\w*\b[^.!?\n]{0,40}\b(l(ö|oe)sch|entfern|streich|austrag|nehm|abmeld|herausnehm|rausnehm)/i,
  /\b(l(ö|oe)sch|entfern|streich|nehm)\w*\b[^.!?\n]{0,40}\b(vom|aus|von)\b[^.!?\n]{0,25}\b(newsletter|verteiler|mailing|liste)/i,
  /\bremove\s+(me|us|my|our)\b/i,
];
/* Tylko to, co może być ludzką prośbą: ODPOWIEDŹ (Re:/AW:/inReplyTo) albo
 * krótki mail (≤400 zn. własnej treści). Długa ankieta Cegid z „darse de
 * baja” w stopce to nie wypis (fałszywy alarm 13.10.2026). Masówka
 * (List-Unsubscribe, noreply@/newsletter@/marketing@) nigdy. */
const NADAWCA_MASOWKI = /^(no-?reply|noreply|newsletter|news|marketing|mailer|notification|notifications|bounce|alerts?)[@._-]/i;
function wykryjWypis(mail) {
  if (mail.listUnsubscribe) return null;
  if (NADAWCA_MASOWKI.test(String(mail.fromEmail || ''))) return null;
  const subject = String(mail.subject || '');
  const wlasna = czescWlasnaMaila(mail);
  const jestOdpowiedzia = !!mail.inReplyTo || /^\s*(re|aw|odp|sv|antw|ref|r|fwd?|wg)\s*:/i.test(subject);
  if (!jestOdpowiedzia && wlasna.trim().length > 400) return null;
  const tekst = `${subject}\n${wlasna}`;
  const hit = WZORCE_WYPISU.find(re => re.test(tekst));
  return hit ? String(hit) : null;
}

module.exports = {
  czescWlasna, czescWlasnaMaila, tekstDlaAi, obrazekZPodpisu, wykryjWypis,
  WZORCE_WYPISU, NADAWCA_MASOWKI, MAX_OBRAZEK_PODPISU,
};
