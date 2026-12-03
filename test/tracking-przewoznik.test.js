'use strict';
// Mail z trackingiem (3.12.2026): wysyłka brała nazwę USŁUGI zamiast przewoźnika —
// Intersport Pradas dostał „Kurier: Paczka do 5kg Regional Economy” i link parcelsapp.com,
// choć podgląd pokazywał „FedEX” i fedex.com. Pozycje jak z listy zleceń GK (/v1/orders).
const test = require('node:test');
const assert = require('node:assert/strict');
const { przewoznikPaczki, buildTrackingUrl } = require('../src/services/tracking-urls');

const FEDEX = { number: 'GK261203741762', productName: 'Paczka do 5kg Regional Economy', carrier: { id: 134, name: 'FedEX', brandName: 'FedEX' }, trackingNumber: '386034238608' };
const DPD = { number: 'GK261203915721', productName: 'Paczka do 1kg - DPD', carrier: { id: 11, name: 'DPD', brandName: 'DPD' }, trackingNumber: '13629700057601' };
const INPOST = { number: 'GK261203067960', productName: 'Paczka do 5kg - InPost Kurier', carrier: { id: 74, name: 'inPost-Kurier', brandName: 'InPost' }, trackingNumber: '520000010720250048975147' };

test('przewoźnik z listy zleceń GK: nazwa kuriera, nie usługi', () => {
  assert.equal(przewoznikPaczki(FEDEX), 'FedEX');
  assert.equal(przewoznikPaczki(DPD), 'DPD');
  assert.equal(przewoznikPaczki(INPOST), 'inPost-Kurier');
  assert.equal(przewoznikPaczki({ courierName: 'UPS', productName: 'Paczka do 5kg' }), 'UPS');
  assert.equal(przewoznikPaczki({ carrier: 'GLS' }), 'GLS', 'kurier jako tekst');
  assert.equal(przewoznikPaczki({ productName: 'Paczka do 1kg - DPD' }), 'Paczka do 1kg - DPD', 'bez kuriera — nazwa usługi');
  assert.equal(przewoznikPaczki({ carrier: { brandName: 'DHL' } }), 'DHL');
  assert.equal(przewoznikPaczki(null), '');
});

test('link do śledzenia u przewoźnika (jak w podglądzie), nie parcelsapp', () => {
  assert.equal(buildTrackingUrl(przewoznikPaczki(FEDEX), FEDEX.trackingNumber), 'https://www.fedex.com/fedextrack/?trknbr=386034238608');
  assert.equal(buildTrackingUrl(przewoznikPaczki(DPD), DPD.trackingNumber), 'https://tracktrace.dpd.com.pl/parcelDetails?typ=1&p1=13629700057601');
  assert.match(buildTrackingUrl(przewoznikPaczki(INPOST), INPOST.trackingNumber), /^https:\/\/inpost\.pl\/sledzenie-przesylek\?number=520000010720250048975147$/);
  assert.match(buildTrackingUrl(FEDEX.productName, FEDEX.trackingNumber), /parcelsapp/, 'tak było: nazwa usługi → parcelsapp');
});
