'use strict';

/* LIST PRZEWOZOWY OD RAZU DO POBRANIA (3.12.2026).
 *
 * Właściciel: „utrudnia nam to, że DPD nie daje listów, tylko sami przywożą —
 * zamawiaj jak kiedyś, żeby list był od razu do pobrania”. Magazyn pakuje
 * i drukuje list przy paczce, więc list musi być w GK od razu.
 *
 * Co się stało: przy DPD trzeba wybrać jeden sposób podjazdu — „Zamawiam podjazd
 * kuriera” (PAID_PICKUP, 1,49 zł: list do pobrania), „Kurier przywiezie etykietę
 * na paczkę” (COURIER_WITH_LABEL, 0,99 zł: GK NIE odda etykiety — „Błąd
 * generowania pliku etykiety paczki”) albo „Mam już zamówionego kuriera”
 * (ORDERED_COURIER: bez podjazdu). Żaden nie jest „wymagany” w słowniku dodatków,
 * więc system brał to, co GK podał pierwsze; od ok. 27.11.2026 pierwsza była
 * etykieta od kuriera (#11, #16, #18 — wcześniej #6 i #9 miały podjazd i list).
 * Do tego GLS sprzedaje produkty „kurier z etykietą” (w opisie produktu:
 * „Kurier przywiezie etykietę na przesyłkę”) — tam listu nie ma nigdy.
 *
 * Reguły:
 *   1. zamówienie z podjazdem kuriera: gdy produkt daje wybór sposobu podjazdu,
 *      wybieramy wprost „Zamawiam podjazd kuriera”;
 *   2. grupa „wybierz jeden” z komunikatu odmowy GK: najpierw podjazd kuriera,
 *      nigdy etykieta od kuriera ani „mam już kuriera”, gdy jest inna opcja;
 *   3. auto-list magazynu (i jego szacunek ceny): najpierw oferty z listem do
 *      pobrania; „kurier z etykietą” tylko, gdy innych nie ma.
 */

const PODJAZD = 'PAID_PICKUP';
const INNY_SPOSOB_PODJAZDU = ['COURIER_WITH_LABEL', 'ORDERED_COURIER'];
// „Kurier przywiezie etykietę na przesyłkę” (GLS), „…przywozi ze sobą dokumenty przewozowe”.
// NIE: „Możliwy kurier z etykietą/odbiór na następny dzień roboczy” (DHL — list jest).
const ETYKIETA_OD_KURIERA = /przyw(iezie|ozi)\s+(ze\s+sob\S*\s+)?(etykiet|dokument\w*\s+przewozow|list)/i;
const NIE_PODJAZD = /przywie|przywoz|mam\s+ju[żz]|ju[żz]\s+zam[óo]wion/i;

/** Produkt GK, przy którym kurier przywozi etykietę — listu nie da się pobrać. */
function kurierPrzywoziEtykiete(produkt) {
  if (!produkt) return false;
  const nazwa = String(produkt.name || '');
  const opisy = Array.isArray(produkt.labels) ? produkt.labels.join(' ') : String(produkt.labels || '');
  return /kurier\s+z\s+etykiet/i.test(nazwa) || ETYKIETA_OD_KURIERA.test(opisy);
}

/** Oferty z listem do pobrania najpierw (kolejność cen w obu grupach bez zmian). */
function najpierwZListem(oferty) {
  const lista = Array.isArray(oferty) ? oferty : [];
  return [...lista.filter((o) => !(o && o.kurierPrzywoziEtykiete)), ...lista.filter((o) => o && o.kurierPrzywoziEtykiete)];
}

/** Id dodatku „Zamawiam podjazd kuriera”, gdy trzeba go dodać — albo null.
 *  Tylko przy podjeździe kuriera (PICKUP), tylko gdy produkt ma wybór sposobu
 *  podjazdu i tylko gdy w zamówieniu nie ma już żadnego z tej grupy. */
function dodatekPodjazdu(dodatkiProduktu, wybrane, collectionType = 'PICKUP') {
  if (String(collectionType || 'PICKUP').toUpperCase() !== 'PICKUP') return null;
  const lista = Array.isArray(dodatkiProduktu) ? dodatkiProduktu.filter(Boolean) : [];
  const podjazd = lista.find((a) => a.category === PODJAZD);
  if (!podjazd || !lista.some((a) => INNY_SPOSOB_PODJAZDU.includes(a.category))) return null;
  const kategoria = new Map(lista.map((a) => [Number(a.id), a.category]));
  const juzJest = (wybrane || []).some((w) => [PODJAZD, ...INNY_SPOSOB_PODJAZDU].includes(kategoria.get(Number(w && w.id))));
  return juzJest ? null : Number(podjazd.id);
}

/** Opcja z grupy „wybierz dokładnie jeden” z odmowy GK ({id, label}).
 *  `kategorie`: Map id → kategoria ze słownika dodatków produktu (może nie być). */
function wybierzZGrupy(opcje, { firma = false, kategorie = null } = {}) {
  const lista = Array.isArray(opcje) ? opcje : [];
  if (!lista.length) return null;
  const kat = (o) => (kategorie ? kategorie.get(Number(o.id)) : undefined);
  const podjazd = lista.find((o) => kat(o) === PODJAZD) || lista.find((o) => /zamawiam\s+podjazd/i.test(o.label || ''));
  if (podjazd) return podjazd;
  const typOdbiorcy = lista.find((o) => (firma ? /firm/i.test(o.label || '') : /(prywat|osob)/i.test(o.label || '')));
  if (typOdbiorcy) return typOdbiorcy;
  const bezpieczne = lista.filter((o) => !INNY_SPOSOB_PODJAZDU.includes(kat(o)) && !NIE_PODJAZD.test(o.label || ''));
  return bezpieczne[0] || lista[0];
}

module.exports = { kurierPrzywoziEtykiete, najpierwZListem, dodatekPodjazdu, wybierzZGrupy, PODJAZD, INNY_SPOSOB_PODJAZDU };
