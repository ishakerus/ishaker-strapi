module.exports = ({ env }) => {
  const maxFileSizeMb = env.int("STRAPI_UPLOAD_MAX_FILE_SIZE_MB", 256);

  return {
    upload: {
      config: {
        sizeLimit: maxFileSizeMb * 1024 * 1024,
      },
    },
  };
};
