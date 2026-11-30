export const createWebsiteApi = (options: { getWebsiteBaseUrl: () => string }) => ({
  website: {
    getBaseUrl: () => options.getWebsiteBaseUrl(),
  },
});
