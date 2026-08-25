'use strict';

/**
 * promo-code lifecycles
 *
 * The kiosk uppercases whatever the customer types or scans before it asks the
 * telemetry backend (PromoModule.AfterConfirmButtonPressed -> inputField.text.ToUpper()),
 * and that backend matches the code exactly. A code stored in any other case can
 * therefore never be redeemed, so normalise it here for every writer — portal,
 * admin panel or REST.
 */

const normalize = (data) => {
  if (data && typeof data.code === 'string') {
    data.code = data.code.trim().toUpperCase();
  }
};

module.exports = {
  beforeCreate(event) {
    normalize(event.params.data);
  },
  beforeUpdate(event) {
    normalize(event.params.data);
  },
};
