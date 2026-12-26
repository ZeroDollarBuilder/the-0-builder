// Agent Loop: autonomous niche hunting, $0. Scout -> Scorer -> Tester -> Reporter.
// Brain: Workers AI free tier (10,000 Neurons/day, hard fail on Free plan = no bill)
// with rule-based fallback when AI binding/quota unavailable. No spam, no fake claims.
export function scoreNiche(n){
  const clamp=v=>Math.max(0,Math.min(10,Number(v)||0));
  const demand=clamp(n.demand),competition=clamp(n.competition),noCapital=clamp(n.no_capital),monetization=clamp(n.monetization);
  // competition inverted; no-capital fit is a gate: below 4 caps total
  let s=demand*3+(10-competition)*2+noCapital*2.5+monetization*2.5;
  if(noCapital<4)s=Math.min(s,40);
  return Math.round(s*10)/10;
}
export function slugify(t){return String(t).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)||'niche';}
const SEEDS=[
 ['Telegram gift price alerts','https://t.me/TheGiftDealRadarBot',7,6,10,6],
 ['X post scoring tool','https://zerodollarbuilder.github.io/the-0-builder/x-post-checker.html',6,5,10,5],
 ['Idea validation checklist','https://zerodollarbuilder.github.io/the-0-builder/idea-validator.html',6,7,10,5],
 ['AI prompt packs for sellers','',7,8,9,7],
 ['Micro landing pages for local services','',6,6,8,7],
 ['Notion templates for freelancers','',7,9,9,6],
];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const now=()=>new Date().toISOString();
async function logRun(env,agent,summary){await env.DB.prepare('INSERT INTO runs(agent,summary,created_at) VALUES(?,?,?)').bind(agent,summary,now()).run();}
async function upsert(env,title,url,demand,competition,noCapital,monetization,source){
  const slug=slugify(title),score=scoreNiche({demand,competition,no_capital:noCapital,monetization});
  await env.DB.prepare(`INSERT INTO niches(slug,title,source,url,demand,competition,no_capital,monetization,score,created_at,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET demand=excluded.demand,competition=excluded.competition,score=excluded.score,updated_at=excluded.updated_at`)
   .bind(slug,title,source,url,demand,competition,noCapital,monetization,score,now(),now()).run();
  return slug;
}
export async function scout(env){
  let found=0;
  for(const [t,u,d,c,nc,m] of SEEDS){await upsert(env,t,u,d,c,nc,m,'seed');found++;}
  // Public signal: Hacker News Algolia (no key). Demand proxy = points+comments.
  try{
    const r=await fetch('https://hn.algolia.com/api/v1/search?query=Show%20HN%20tool&tags=story&hitsPerPage=10');
    if(r.ok){const j=await r.json();for(const h of j.hits||[]){
      const demand=Math.min(10,((h.points||0)+(h.num_comments||0))/30);
      if(demand>=2){await upsert(env,h.title,h.url||'',demand,6,8,5,'hn');found++;}
    }}
  }catch(e){}
  await logRun(env,'scout',`signals upserted: ${found}`);return found;
}
export async function scorer(env){
  const {results}=await env.DB.prepare('SELECT * FROM niches ORDER BY score DESC LIMIT 20').all();
  let aiNote='';
  if(env.AI&&results.length){
    try{const out=await env.AI.run('@cf/meta/llama-3.1-8b-instruct-fp8-fast',{messages:[
      {role:'system',content:'Rank earning niches for a $0 solo builder. No income promises. One line per niche: slug - reason.'},
      {role:'user',content:results.slice(0,5).map(r=>`${r.slug} score=${r.score}`).join('\n')}],max_tokens:200});
      aiNote=String(out.response||'').slice(0,1000);}catch(e){aiNote='AI unavailable, rule-based only';}
  }
  await logRun(env,'scorer',`top=${results[0]?.slug||'none'} ${aiNote}`);return results;
}
export async function tester(env){
  const top=await env.DB.prepare("SELECT * FROM niches WHERE score>=55 ORDER BY score DESC LIMIT 3").all();
  let made=0;
  for(const n of top.results){
    const slug='test-'+n.slug;
    await env.DB.prepare('INSERT OR IGNORE INTO tests(slug,niche_slug,headline,pitch,created_at) VALUES(?,?,?,?,?)')
      .bind(slug,n.slug,n.title,`We are testing demand for: ${n.title}. Join the waitlist if this solves a real problem for you. No payment, no spam.`,now()).run();made++;
  }
  await logRun(env,'tester',`landing tests active: ${made}`);return made;
}
export async function reporter(env){
  const day=now().slice(0,10);
  const niches=await env.DB.prepare('SELECT slug,score,status FROM niches ORDER BY score DESC LIMIT 10').all();
  const ev=await env.DB.prepare("SELECT test_slug,kind,COUNT(*) c FROM events GROUP BY test_slug,kind").all();
  const body=JSON.stringify({day,top_niches:niches.results,events:ev.results,revenue:0,note:'Analytics only. No income claimed until a real payment exists.'},null,2);
  await env.DB.prepare('INSERT INTO reports(day,body,created_at) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET body=excluded.body').bind(day,body,now()).run();
  await logRun(env,'reporter',`daily report ${day}`);return body;
}
async function cycle(env){
  const h=Math.floor(Date.now()/300000)%4;
  if(h===0)await scout(env);else if(h===1)await scorer(env);else if(h===2)await tester(env);else await reporter(env);
}
export default{
  async scheduled(event,env,ctx){ctx.waitUntil(cycle(env));},
  async fetch(req,env){
    const u=new URL(req.url);
    if(u.pathname==='/run'){await scout(env);await scorer(env);await tester(env);await reporter(env);return Response.json({ok:true,ran:['scout','scorer','tester','reporter'],time:now()});}
    if(u.pathname==='/health')return Response.json({ok:true,service:'agent-loop',time:now()});
    if(u.pathname==='/api/niches'){const {results}=await env.DB.prepare('SELECT * FROM niches ORDER BY score DESC LIMIT 50').all();return Response.json({niches:results});}
    if(u.pathname==='/api/report'){const r=await env.DB.prepare('SELECT * FROM reports ORDER BY day DESC LIMIT 1').first();return Response.json(r?JSON.parse(r.body):{note:'no report yet'});}
    if(u.pathname.startsWith('/t/')){
      const slug=u.pathname.slice(3);const t=await env.DB.prepare('SELECT * FROM tests WHERE slug=? AND active=1').bind(slug).first();
      if(!t)return new Response('Not found',{status:404});
      await env.DB.prepare('INSERT INTO events(test_slug,kind,created_at) VALUES(?,?,?)').bind(slug,'view',now()).run();
      return new Response(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(t.headline)}</title><main style="font-family:system-ui;max-width:560px;margin:40px auto;padding:20px"><h1>${esc(t.headline)}</h1><p>${esc(t.pitch)}</p><a href="/click/${esc(slug)}" style="display:inline-block;padding:14px 20px;background:#111;color:#fff;border-radius:12px;text-decoration:none">I want this</a><p style="color:#666">Demand test by The $0 Builder. No payment taken.</p></main>`,{headers:{'content-type':'text/html'}});
    }
    if(u.pathname.startsWith('/click/')){
      const slug=u.pathname.slice(7);
      await env.DB.prepare('INSERT INTO events(test_slug,kind,created_at) VALUES(?,?,?)').bind(slug,'click',now()).run();
      return new Response('Thanks — your interest was counted. We build only what people actually want.',{headers:{'content-type':'text/plain'}});
    }
    const tests=await env.DB.prepare('SELECT slug,headline FROM tests WHERE active=1 LIMIT 20').all();
    return new Response(`<!doctype html><title>Agent Loop</title><main style="font-family:system-ui;max-width:640px;margin:40px auto;padding:20px"><h1>Agent Loop — niche tests</h1><p>Autonomous $0 agents scout, score and test earning niches. Revenue so far: $0 until proven otherwise.</p><ul>${tests.results.map(t=>`<li><a href="/t/${esc(t.slug)}">${esc(t.headline)}</a></li>`).join('')}</ul><p><a href="/api/report">Daily report</a> · <a href="/api/niches">Niches API</a></p></main>`,{headers:{'content-type':'text/html'}});
  }
};
