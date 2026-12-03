'use strict';
// List przewozowy od razu do pobrania (3.12.2026): DPD z dodatkiem „Kurier przywiezie
// etykietę” (#11, #16, #18) nie dawał listu — GK: „Błąd generowania pliku etykiety
// paczki”; #6 i #9 z „Zamawiam podjazd kuriera” miały list. GLS „kurier z etykietą”
// nie daje listu nigdy. Dane jak z API GK (słownik dodatków, produkty z wyceny).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const E = require('../src/services/etykieta-gk');

// /v1/product/addons dla DPD 464 (PL 05-410 → IT 39030), 3.12.2026 — fragment.
const DODATKI_DPD = [
  { id: 1310, addonName: 'Doręczenie do firmy', category: 'RECEIVER_TYPE_COMPANY', isRequired: false },
  { id: 1311, addonName: 'Doręczenie do osoby prywatnej', category: 'RECEIVER_TYPE_PRIVATE_PERSON', isRequired: false },
  { id: 2364, addonName: 'Kurier przywiezie etykietę na paczkę', category: 'COURIER_WITH_LABEL', isRequired: false, price: 0.99 },
  { id: 854, addonName: 'Mam już zamówionego kuriera', category: 'ORDERED_COURIER', isRequired: false, price: 0 },
  { id: 1345, addonName: 'Zamawiam podjazd kuriera', category: 'PAID_PICKUP', isRequired: false, price: 1.49 },
  { id: 9, addonName: 'Ubezpieczenie', category: 'INSURANCE', isRequired: false },
];
// InPost-Kurier 984 (#17): podjazd albo „mam już kuriera”.
const DODATKI_INPOST = [
  { id: 1322, addonName: 'Mam już zamówionego kuriera', category: 'ORDERED_COURIER', isRequired: false },
  { id: 1947, addonName: 'Powiadomienie sms-owe o nadaniu', category: 'SMS_ON_PICKUP', isRequired: false },
  { id: 1341, addonName: 'Zamawiam podjazd kuriera', category: 'PAID_PICKUP', isRequired: false },
];
// FedEx 3563 (#12, #15): bez wyboru sposobu podjazdu.
const DODATKI_FEDEX = [{ id: 1913, addonName: 'DAP', category: 'DUTY_DAP' }, { id: 1820, addonName: 'DDP', category: 'DUTY_DDP' }];

test('dodatek podjazdu: DPD i InPost → „Zamawiam podjazd kuriera”; FedEx, nadanie w punkcie i wybór już podany → nic', () => {
  assert.equal(E.dodatekPodjazdu(DODATKI_DPD, [], 'PICKUP'), 1345);
  assert.equal(E.dodatekPodjazdu(DODATKI_DPD, [{ id: 1311 }]), 1345, 'domyślnie podjazd kuriera (PICKUP)');
  assert.equal(E.dodatekPodjazdu(DODATKI_INPOST, []), 1341, 'InPost jak dotąd (#4, #13, #17 miały 1341)');
  assert.equal(E.dodatekPodjazdu(DODATKI_FEDEX, []), null, 'FedEx bez zmian');
  assert.equal(E.dodatekPodjazdu([{ id: 1345, category: 'PAID_PICKUP' }], []), null, 'sam podjazd bez wyboru — nie dokładamy płatnego dodatku');
  assert.equal(E.dodatekPodjazdu(DODATKI_DPD, [], 'POINT'), null, 'nadanie w punkcie — bez podjazdu');
  assert.equal(E.dodatekPodjazdu(DODATKI_DPD, [{ id: 2364 }]), null, 'świadomy wybór z grupy zostaje');
  assert.equal(E.dodatekPodjazdu(DODATKI_DPD, [{ id: 1345 }]), null, 'już jest');
  assert.equal(E.dodatekPodjazdu(null, []), null);
});

test('grupa „wybierz jeden” z odmowy GK: podjazd kuriera, potem firma/prywatna; etykieta od kuriera i „mam już kuriera” na końcu', () => {
  const grupa = [
    { id: 2364, label: 'Kurier przywiezie etykietę na paczkę (id 2364)' },
    { id: 854, label: 'Mam już zamówionego kuriera (id 854)' },
    { id: 1345, label: 'Zamawiam podjazd kuriera (id 1345)' },
  ];
  assert.equal(E.wybierzZGrupy(grupa).id, 1345, 'po nazwie, bez słownika dodatków');
  const kategorie = new Map(DODATKI_DPD.map(a => [a.id, a.category]));
  assert.equal(E.wybierzZGrupy([{ id: 2364, label: 'x (id 2364)' }, { id: 1345, label: 'y (id 1345)' }], { kategorie }).id, 1345, 'po kategorii');
  const typ = [{ id: 1310, label: 'Doręczenie do firmy (id 1310)' }, { id: 1311, label: 'Doręczenie do osoby prywatnej (id 1311)' }];
  assert.equal(E.wybierzZGrupy(typ, { firma: true }).id, 1310);
  assert.equal(E.wybierzZGrupy(typ, { firma: false }).id, 1311);
  assert.equal(E.wybierzZGrupy([{ id: 2364, label: 'Kurier przywiezie etykietę na paczkę (id 2364)' }, { id: 77, label: 'Coś innego (id 77)' }]).id, 77, 'inna opcja przed etykietą od kuriera');
  assert.equal(E.wybierzZGrupy([{ id: 2364, label: 'Kurier przywiezie etykietę (id 2364)' }]).id, 2364, 'jedyna opcja — bierzemy');
  assert.equal(E.wybierzZGrupy([]), null);
});

test('produkty z wyceny GK: GLS „kurier z etykietą” oznaczony; DHL „możliwy kurier z etykietą”, DPD, InPost — nie', () => {
  const gls = { id: 1017, carrierName: 'GLS', name: 'Paczka do 5kg kurier z etykietą', labels: ['Odbiór i doręczenie przez kuriera', 'Kurier przywiezie etykietę na przesyłkę', 'Anulacja podjazdu dodatkowo płatna wg cennika'] };
  const glsKoperta = { id: 1622, carrierName: 'GLS', name: 'koperta do 0,5kg kurier z etykietą', labels: [] };
  const dhl = { id: 259, carrierName: 'DHL', name: 'Paczka DHL Parcel do 5kg', labels: ['Odbiór i doręczenie przez kuriera', '<b>Możliwy kurier z etykietą/odbiór na następny dzień roboczy</b>'] };
  const dpd = { id: 464, carrierName: 'DPD', name: 'Paczka do 1kg - DPD', labels: ['Odbiór i doręczenie przez kuriera', 'Transport drogowy'] };
  const inpost = { id: 984, carrierName: 'inPost-Kurier', name: 'Paczka do 5kg - InPost Kurier', labels: ['Odbiór i doręczenie przez kuriera', 'Możliwa etykieta zwrotna'] };
  assert.equal(E.kurierPrzywoziEtykiete(gls), true);
  assert.equal(E.kurierPrzywoziEtykiete(glsKoperta), true, 'po nazwie');
  assert.equal(E.kurierPrzywoziEtykiete({ name: 'X', labels: ['Kurier przywozi ze sobą dokumenty przewozowe'] }), true, 'po opisie');
  assert.equal(E.kurierPrzywoziEtykiete(dhl), false);
  assert.equal(E.kurierPrzywoziEtykiete(dpd), false);
  assert.equal(E.kurierPrzywoziEtykiete(inpost), false);
  assert.equal(E.kurierPrzywoziEtykiete(null), false);
});

test('auto-list: oferty z listem najpierw (ceny w grupach bez zmian); same „z etykietą” — zostają', () => {
  const oferty = [
    { productId: 1017, carrier: 'GLS', price: 14.9, kurierPrzywoziEtykiete: true },
    { productId: 984, carrier: 'inPost-Kurier', price: 15.85 },
    { productId: 1622, carrier: 'GLS', price: 16.2, kurierPrzywoziEtykiete: true },
    { productId: 1638, carrier: 'DPD', price: 22.2 },
  ];
  assert.deepEqual(E.najpierwZListem(oferty).map(o => o.productId), [984, 1638, 1017, 1622]);
  assert.deepEqual(E.najpierwZListem([oferty[0]]).map(o => o.productId), [1017]);
  assert.deepEqual(E.najpierwZListem(undefined), []);
});

/* ---------- /glob/order z udawanym GlobKurierem: co naprawdę idzie w zleceniu ---------- */
const zlecenia = [];
let slownikDodatkow = DODATKI_DPD;
let odpowiedziZlecenia = [];
const sciezkaKlienta = require.resolve(path.join(__dirname, '..', 'src', 'glob-client.js'));
require.cache[sciezkaKlienta] = {
  id: sciezkaKlienta, filename: sciezkaKlienta, loaded: true,
  exports: new Proxy({}, {
    get: (_, nazwa) => {
      if (nazwa === 'getAddons') return async () => { if (slownikDodatkow instanceof Error) throw slownikDodatkow; return { addons: slownikDodatkow }; };
      if (nazwa === 'createOrder') return async (body) => { zlecenia.push(JSON.parse(JSON.stringify(body))); return odpowiedziZlecenia.shift() || { error: 'GK: koniec testu' }; };
      return async () => { throw new Error(`GK niedostępne w teście (${String(nazwa)})`); };
    },
  }),
};
const router = require('../src/routes/glob-quote');
const prismaPusty = new Proxy({}, { get: () => new Proxy({}, { get: () => async () => null }) });

let licznik = 0;
function zamow(wycena) {
  const warstwa = router.stack.find(l => l.route && l.route.path === '/glob/order' && l.route.methods.post);
  const quoteId = String(1764750000000 + (licznik++));
  const req = { body: { quoteId, productId: wycena.offers[0].productId }, app: { locals: { prisma: prismaPusty, quoteStore: { [quoteId]: wycena } } } };
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(j) { resolve({ status: this.statusCode, json: j }); }, setHeader() {} };
    Promise.resolve(warstwa.route.stack[0].handle(req, res, reject)).catch(reject);
  });
}
const WYCENA_DPD_IT = {
  sender: { name: 'Surf Stick Bell - Michał Urbaniak', street: 'Hłaski', houseNumber: '7', postCode: '05-410', city: 'Józefów', country: 'PL', countryId: 1, phone: '+48600000000', email: 'delivery@surfstickbell.com' },
  receiver: { name: 'Le Ski Point Tamers Elvis', street: 'Strada Senes', houseNumber: '21', postCode: '39030', city: 'San Vigilio di Marebbe', country: 'IT', phone: '+393333535051', email: 'info@leskipoint.com' },
  quoteParams: { weight: 0.5, length: 29, width: 19, height: 10, senderCountryId: 1, senderPostCode: '05-410', receiverCountryId: 33, receiverPostCode: '39030', collectionType: 'PICKUP', deliveryType: 'PICKUP' },
  offers: [{ productId: 464, carrier: 'DPD', name: 'Paczka do 1kg - DPD', price: 49.71, nearestPickup: { date: '2026-12-04', timeFrom: '09:00', timeTo: '17:00' } }],
};
const idDodatkow = (z) => (z.addons || []).map(a => a.id).sort((a, b) => a - b);

test('/glob/order DPD: „Zamawiam podjazd kuriera” wprost w zleceniu — list do pobrania (jak #6, #9)', async () => {
  zlecenia.length = 0; slownikDodatkow = DODATKI_DPD; odpowiedziZlecenia = [];
  const r = await zamow(WYCENA_DPD_IT);
  assert.equal(r.json.ok, false, 'udawany GK odmawia na końcu testu');
  assert.ok(zlecenia.length >= 1);
  assert.deepEqual(idDodatkow(zlecenia[0]), [1345], 'podjazd kuriera, bez 2364 i 854');
});

test('/glob/order: odmowa GK z grupą sposobu podjazdu (słownik dodatków niedostępny) → ponowienie z „Zamawiam podjazd kuriera”', async () => {
  zlecenia.length = 0; slownikDodatkow = new Error('addons timeout');
  odpowiedziZlecenia = [{ fields: {
    addons: 'Wymagany jest jeden z dodatków: Kurier przywiezie etykietę na paczkę (id 2364) / Mam już zamówionego kuriera (id 854) / Zamawiam podjazd kuriera (id 1345)',
    'addons[receiver]': 'Wymagany dodatek: Doręczenie do firmy (id 1310) / Doręczenie do osoby prywatnej (id 1311)',
  } }];
  await zamow(WYCENA_DPD_IT);
  assert.equal(zlecenia.length, 2, 'pierwsze odrzucone, drugie z dodatkami z odmowy');
  assert.deepEqual(idDodatkow(zlecenia[0]), []);
  assert.deepEqual(idDodatkow(zlecenia[1]), [1311, 1345], 'podjazd kuriera + osoba prywatna (nazwa bez formy prawnej)');
});

test('/glob/order InPost i FedEx: dodatki jak dotąd', async () => {
  zlecenia.length = 0; slownikDodatkow = DODATKI_INPOST; odpowiedziZlecenia = [];
  await zamow({ ...WYCENA_DPD_IT, receiver: { ...WYCENA_DPD_IT.receiver, country: 'PL', postCode: '20-250', city: 'Lublin' }, quoteParams: { ...WYCENA_DPD_IT.quoteParams, receiverCountryId: 1, receiverPostCode: '20-250' }, offers: [{ ...WYCENA_DPD_IT.offers[0], productId: 984, carrier: 'inPost-Kurier' }] });
  assert.deepEqual(idDodatkow(zlecenia[0]), [1341]);
  zlecenia.length = 0; slownikDodatkow = DODATKI_FEDEX;
  await zamow({ ...WYCENA_DPD_IT, offers: [{ ...WYCENA_DPD_IT.offers[0], productId: 3561, carrier: 'FedEX' }] });
  assert.deepEqual(idDodatkow(zlecenia[0]), []);
});
