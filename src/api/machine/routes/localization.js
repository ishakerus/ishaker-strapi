'use strict';

// Custom route: a ShakerView machine pulls the interface texts it should render.
//
// Same Bearer credential as /catalog, /planogram and /settings (shared
// CATALOG_TOKEN or the machine's own secret, i.e. Config/fleet.json.token).
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/machines/:serial/localization',
      handler: 'machine.localization',
      config: { auth: false, policies: [] },
    },
  ],
};
