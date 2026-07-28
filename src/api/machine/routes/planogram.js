'use strict';

// Custom route: a ShakerView machine pulls its cell assignment (planogram).
// auth:false — the controller checks the shared Bearer CATALOG_TOKEN itself
// (same token as /catalog, i.e. Config/fleet.json.token on the machine).
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/machines/:serial/planogram',
      handler: 'machine.planogram',
      config: { auth: false, policies: [] },
    },
  ],
};
