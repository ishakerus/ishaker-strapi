'use strict';

// Custom route: a ShakerView machine pulls its product/taste catalog.
// auth:false — the controller checks the shared Bearer CATALOG_TOKEN itself
// (matches Config/fleet.json.token on the machine).
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/machines/:serial/catalog',
      handler: 'machine.catalog',
      config: { auth: false, policies: [] },
    },
  ],
};
