'use strict';

module.exports = (plugin) => {
  const passwordAttribute = plugin.contentTypes.user.schema?.attributes?.password;

  if (passwordAttribute) {
    delete passwordAttribute.minLength;
  }

  return plugin;
};
