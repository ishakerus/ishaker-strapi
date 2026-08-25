'use strict';

// Custom routes: promo codes, answered by STRAPI instead of the telemetry cabinet.
//
//   GET  /machines/:serial/promo/:code   — the kiosk validates a code a customer typed
//   POST /machines/:serial/promo-redeem  — the kiosk reports the code was actually spent
//
// Both are machine-facing and use the same bearer as /catalog, /planogram, /settings
// and /free-mode (shared CATALOG_TOKEN or the machine's own secret = fleet.json.token).
//
// The response body deliberately mirrors the telemetry WS answer
// (`promoCodeCheckRequestExport` -> body{id,success,type,amount,reason}) so the kiosk
// side is a swap of transport, not of contract, and `reason` stays a key the shipped
// Localization CSVs already translate (NOT_FOUND / EXPIRED / USE_EXCEED / WRONG_TIME /
// Inactive).
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/machines/:serial/promo/:code',
      handler: 'machine.checkPromo',
      config: { auth: false, policies: [] },
    },
    {
      method: 'POST',
      path: '/machines/:serial/promo-redeem',
      handler: 'machine.redeemPromo',
      config: { auth: false, policies: [] },
    },
  ],
};
