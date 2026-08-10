module.exports = ({ env }) => {
  const maxFileSizeMb = env.int("STRAPI_UPLOAD_MAX_FILE_SIZE_MB", 256);

  return {
    graphql: {
      config: {
        maxLimit: 2000,
      },
    },
    upload: {
      config: {
        sizeLimit: maxFileSizeMb * 1024 * 1024,
      },
    },
  };
};
