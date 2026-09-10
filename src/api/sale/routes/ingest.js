'use strict';

// Machine-facing sales ingest. auth:false because the controller checks the same
// Bearer credential as /catalog, /planogram and /cell-state (fleet CATALOG_TOKEN or
// the machine's own secret) — a kiosk has no Strapi user.
module.exports = {
  routes: [
    {
      method: 'POST',
      path: '/machines/:serial/sales',
      handler: 'sale.ingest',
      config: { auth: false, policies: [] },
    },
  ],
};
