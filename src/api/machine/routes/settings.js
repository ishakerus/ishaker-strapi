'use strict';

// Custom route: a ShakerView machine pulls the settings that are not catalog and
// not planogram — today, the interface language.
// auth:false — the controller checks the same Bearer credential as /catalog and
// /planogram itself (shared CATALOG_TOKEN or the machine's own secret, i.e.
// Config/fleet.json.token on the machine).
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/machines/:serial/settings',
      handler: 'machine.settings',
      config: { auth: false, policies: [] },
    },
  ],
};
