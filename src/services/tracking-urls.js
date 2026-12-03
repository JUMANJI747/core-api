'use strict';

// Build a public tracking URL for a parcel given the carrier name and
// tracking number. Each carrier gets its own URL pattern with the tracking
// number pre-filled, so clicking the link lands directly on the shipment
// history page (not a generic landing). Locale-aware where the carrier
// supports it — pass receiver country as ISO-2 to get a localized UI.
//
// Returns null only when trackingNumber is missing. Unknown carrier falls
// back to parcelsapp.com which auto-detects most major couriers.
function buildTrackingUrl(carrierName, trackingNumber, country) {
  if (!trackingNumber) return null;
  const tn = String(trackingNumber).trim();
  if (!tn) return null;
  const c = String(carrierName || '').toLowerCase();
  const cc = String(country || '').toUpperCase();

  if (c.includes('inpost')) {
    return `https://inpost.pl/sledzenie-przesylek?number=${encodeURIComponent(tn)}`;
  }
  if (c.includes('dpd')) {
    // DPD's tracking is split per-country (each national DPD hosts its own
    // parcel database). Polish-origin parcels live only on tracktrace.dpd.com.pl
    // and won't resolve on tracking.dpd.de.
    // parcelDetails (typ=1, p1=<number>) lands directly on the shipment
    // page — findParcel?q= was a search-page redirect that sometimes
    // didn't resolve.
    return `https://tracktrace.dpd.com.pl/parcelDetails?typ=1&p1=${encodeURIComponent(tn)}`;
  }
  if (c.includes('dhl')) {
    // DHL has one global database; the page locale just affects UI text.
    // Use the global-en page so customers in any country get a working
    // link in a neutral language (auto-detect doesn't always pick up
    // recipient locale and PL-pl on a French recipient is ugly).
    return `https://www.dhl.com/global-en/home/tracking.html?tracking-id=${encodeURIComponent(tn)}`;
  }
  if (c.includes('fedex')) {
    // FedEx auto-detects locale; trknbr lands directly on the history page.
    return `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(tn)}`;
  }
  if (c.includes('ups')) {
    // UPS global tracker.
    return `https://www.ups.com/track?tracknum=${encodeURIComponent(tn)}`;
  }
  if (c.includes('gls')) {
    return `https://gls-group.com/track/parcel?match=${encodeURIComponent(tn)}`;
  }
  if (c.includes('pocztex') || c.includes('poczta')) {
    return `https://emonitoring.poczta-polska.pl/?numer=${encodeURIComponent(tn)}`;
  }

  // Multi-carrier fallback — parcelsapp auto-detects most couriers from
  // the tracking number format, so the customer still gets a working link
  // even when we don't recognize the carrier name.
  return `https://parcelsapp.com/en/tracking/${encodeURIComponent(tn)}`;
}

// PRZEWOŹNIK PACZKI Z LISTY ZLECEŃ GK (3.12.2026) — wspólne dla podglądu i wysyłki
// maila z trackingiem. Wysyłka brała najpierw productName (nazwę USŁUGI): klient
// dostawał „Kurier: Paczka do 5kg Regional Economy”, a link szedł na parcelsapp.com
// zamiast fedex.com, choć podgląd pokazywał „FedEX” i link FedEx. Najpierw kurier,
// nazwa usługi tylko, gdy kuriera brak. Kurier z GK bywa obiektem {name}.
function przewoznikPaczki(shipment) {
  if (!shipment) return '';
  const nazwa = (v) => ((v && typeof v === 'object') ? (v.name || v.brandName || '') : (v || ''));
  return String(nazwa(shipment.courierName) || nazwa(shipment.carrier) || nazwa(shipment.productName) || nazwa(shipment.product) || '').trim();
}

module.exports = { buildTrackingUrl, przewoznikPaczki };
