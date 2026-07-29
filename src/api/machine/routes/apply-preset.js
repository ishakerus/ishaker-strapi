'use strict';

// Custom route: copy a machine's bound preset into the OWNING CLIENT's own
// catalog — client-owned product lines, client-owned products, and the
// machine's own machine-cell rows.
//
// WHY it exists: registration binds a machine to a client and stops there
// (portal `POST /api/portal/register-machine`, step "PUT /api/machines/:id").
// The preset keeps driving /catalog and /planogram only because the machine has
// no cells of its own, so the client opens the portal and sees an empty
// catalog — nothing to price, nothing to edit. This endpoint materialises the
// preset as editable client data.
//
// Auth: normal users-permissions auth. Grant `machine.applyPreset` to the
// portal's service-account role (Settings -> Roles -> machine).
module.exports = {
  routes: [
    {
      method: 'POST',
      path: '/machines/:id/apply-preset',
      handler: 'machine.applyPreset',
      config: { policies: [] },
    },
  ],
};
