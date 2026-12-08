import { handleChat, handleModels, health } from './proxy.mjs';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/chat') return handleChat(request, env);
    if (url.pathname === '/api/models') return handleModels(request, env);
    if (url.pathname === '/api/health') return health(env);

    return env.ASSETS.fetch(request);
  },
};
