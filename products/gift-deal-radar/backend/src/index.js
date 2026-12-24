export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' || url.pathname === '/') {
      return Response.json({ ok: true, service: 'gift-deal-radar-api', version: '0.1.0' });
    }
    if (url.pathname === '/api/snapshot') {
      const r = await fetch('https://ygift.app/api/public/snapshot');
      const data = await r.json();
      return Response.json({ ok: true, as_of: data.as_of, count: (data.collections||[]).length });
    }
    return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
  },
  async scheduled(event, env, ctx) {
    // TODO: fetch snapshot, store collections, evaluate alerts, drain outbox
  }
};
