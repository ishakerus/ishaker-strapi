'use strict';

// Custom routes: per-machine free mode, writable from BOTH sides.
//
//   GET/POST /machines/:serial/free-mode  — the kiosk. auth:false, the controller
//     checks the same Bearer credential as /catalog, /planogram and /settings
//     (shared CATALOG_TOKEN or the machine's own secret = Config/fleet.json.token).
//     POST carries base_rev and is rejected if the portal moved first.
//
//   PUT /machines/:id/free-mode — the portal BFF, normal users-permissions auth.
//     Grant `machine.setFreeMode` to the service-account role; it is declared in
//     src/index.js ROLE_ACTIONS_BY_API, so a redeploy applies it.
//
// The kiosk can also be switched at the machine itself (service menu), which is
// why the write-back exists at all: whatever a technician does in front of the
// machine has to become visible in the portal.
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/machines/:serial/free-mode',
      handler: 'machine.getFreeMode',
      config: { auth: false, policies: [] },
    },
    {
      method: 'POST',
      path: '/machines/:serial/free-mode',
      handler: 'machine.putFreeMode',
      config: { auth: false, policies: [] },
    },
    {
      method: 'PUT',
      path: '/machines/:id/free-mode',
      handler: 'machine.setFreeMode',
      config: { policies: [] },
    },
  ],
};
