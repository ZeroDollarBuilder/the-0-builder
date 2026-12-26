// Agent Loop: autonomous niche hunting, $0. Scout -> Scorer -> Builder -> Tester -> Reporter.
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
// Buyer-pain signals, not maker showcases. Each query = people trying to sell/price/package something.
export const PAIN_QUERIES=[
 ['how to sell digital product',1.2],['gumroad sales pricing',1.2],['pricing template freelancer',1.1],
 ['checklist template sell',1.0],['notion template sell',1.0],['landing page conversion customers',0.9],
 ['sell ebook course revenue',1.0],['invoice template freelancer clients',0.9],['digital product customers launch',1.1],
];
const PAIN=/\b(how|sell|sales|pricing|price|template|checklist|gumroad|customers?|revenue|freelanc\w*|notion|landing|ebook|course|invoice|clients?|launch|product)\b/i;
const JUNK=/^(show hn|launch hn|ask hn: who is hiring|who wants to be hired)/i;
export function isPainSignal(title){return !!title&&!JUNK.test(title.trim())&&PAIN.test(title);}
const hash=t=>{let h=0;for(const c of String(t))h=(h*31+c.charCodeAt(0))>>>0;return h;};
// Varied, deterministic estimates: log-scaled engagement (no flat 70.5), keyword priors, small hash jitter.
export function painMetrics(hit,weight=1){
  const title=String(hit.title||''),t=title.toLowerCase();
  const engage=Math.log10(1+(hit.points||0)+2*(hit.num_comments||0)); // comments = pain discussion
  const ageDays=hit.created_at_i?Math.max(0,(Date.now()/1000-hit.created_at_i)/86400):365;
  const recency=ageDays<30?1:ageDays<180?0.6:ageDays<730?0.3:0.1;
  const jitter=((hash(title)%100)/100-0.5); // -0.5..0.5
  const demand=Math.max(1,Math.min(10,2+engage*2.2*weight+recency+jitter));
  let competition=/notion/.test(t)?9:/\bai\b|prompt/.test(t)?8:/template|checklist/.test(t)?7:/gumroad|ebook|course/.test(t)?6:5;
  competition=Math.max(1,Math.min(10,competition+jitter));
  let monetization=/sell|sales|pricing|revenue|gumroad|customers?/.test(t)?8:/template|checklist|invoice|ebook|course/.test(t)?7:5.5;
  monetization=Math.max(1,Math.min(10,monetization+jitter*0.6));
  const no_capital=/template|checklist|digital|ebook|notion|prompt/.test(t)?9.5:/landing|invoice/.test(t)?8.5:7.5;
  return {demand:+demand.toFixed(2),competition:+competition.toFixed(2),no_capital,monetization:+monetization.toFixed(2)};
}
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
  // Buyer-pain signals via HN Algolia (no key): sellers/freelancers asking how to price/sell/package.
  // Dedupe by objectID + normalized title; Show/Launch HN showcases are rejected, never scored as niches.
  const seen=new Set();
  const pages=await Promise.allSettled(PAIN_QUERIES.map(async([q,w])=>{
    const r=await fetch(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=6`);
    if(!r.ok)return[];const j=await r.json();return (j.hits||[]).map(h=>({h,w}));
  }));
  for(const page of pages){if(page.status!=='fulfilled')continue;
    for(const {h,w} of page.value){
      if(!isPainSignal(h.title))continue;
      const key=h.objectID||slugify(h.title);if(seen.has(key)||seen.has(slugify(h.title)))continue;
      seen.add(key);seen.add(slugify(h.title));
      const m=painMetrics(h,w);if(m.demand<3)continue;
      await upsert(env,h.title,h.url||'',m.demand,m.competition,m.no_capital,m.monetization,'hn-pain');found++;
    }}
  await logRun(env,'scout',`signals upserted: ${found}`);return found;
}
export async function scorer(env){
  // Reject legacy Show HN junk; recompute all scores; seeds (our own buildable assets) get +3 weight.
  await env.DB.prepare("UPDATE niches SET status='rejected' WHERE lower(title) LIKE 'show hn%' OR lower(title) LIKE 'launch hn%'").run();
  const all=await env.DB.prepare("SELECT * FROM niches WHERE status!='rejected'").all();
  for(const n of all.results){
    const base=scoreNiche(n),weighted=n.source==='seed'?Math.min(100,base+3):base;
    if(weighted!==n.score)await env.DB.prepare('UPDATE niches SET score=? WHERE slug=?').bind(weighted,n.slug).run();
  }
  const {results}=await env.DB.prepare("SELECT * FROM niches WHERE status!='rejected' ORDER BY score DESC LIMIT 20").all();
  let aiNote='';
  if(env.AI&&results.length){
    try{const out=await env.AI.run('@cf/meta/llama-3.1-8b-instruct-fp8-fast',{messages:[
      {role:'system',content:'Rank earning niches for a $0 solo builder. No income promises. One line per niche: slug - reason.'},
      {role:'user',content:results.slice(0,5).map(r=>`${r.slug} score=${r.score}`).join('\n')}],max_tokens:200});
      aiNote=String(out.response||'').slice(0,1000);}catch(e){aiNote='AI unavailable, rule-based only';}
  }
  await logRun(env,'scorer',`top=${results[0]?.slug||'none'} ${aiNote}`);return results;
}

export const GUMROAD='https://farizhanova.gumroad.com/l/the-0-builder-launch-kit';
export const SITE='https://zerodollarbuilder.github.io/the-0-builder/';
export function priceHypothesis(n){return n.monetization>=7?'$19':n.monetization>=6?'$12':'$9';}
export function productPitch(n){return {title:n.title,pitch:`Built in public by The $0 Builder agents for: ${n.title}. Score ${n.score}/100 from demand, competition, no-capital fit and monetization.`,features:['Practical checklist and templates','Real numbers, no income promises','Free tools linked from our site','Built and improved by autonomous agents'],price:priceHypothesis(n)};}
export async function builder(env){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS products(slug TEXT PRIMARY KEY,niche_slug TEXT,title TEXT,pitch TEXT,features TEXT,price TEXT,created_at TEXT,updated_at TEXT)").run();
  const top=await env.DB.prepare("SELECT * FROM niches WHERE score>=60 AND status!='rejected' ORDER BY score DESC LIMIT 6").all();
  let made=0;
  for(const n of top.results){const pr=productPitch(n);
    await env.DB.prepare(`INSERT INTO products(slug,niche_slug,title,pitch,features,price,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(slug) DO UPDATE SET title=excluded.title,pitch=excluded.pitch,features=excluded.features,price=excluded.price,updated_at=excluded.updated_at`)
     .bind(n.slug,n.slug,pr.title,pr.pitch,JSON.stringify(pr.features),pr.price,now(),now()).run();made++;}
  await logRun(env,'builder',`product pages active: ${made}`);return made;
}
async function getProducts(env){
  try{const r=await env.DB.prepare('SELECT * FROM products ORDER BY price DESC LIMIT 6').all();if(r.results.length)return r.results;}catch(e){}
  const top=await env.DB.prepare("SELECT * FROM niches WHERE score>=60 AND status!='rejected' ORDER BY score DESC LIMIT 6").all();
  return top.results.map(n=>{const pr=productPitch(n);return{slug:n.slug,...pr,features:JSON.stringify(pr.features)};});
}

export async function tester(env){
  const top=await env.DB.prepare("SELECT * FROM niches WHERE score>=55 AND status!='rejected' ORDER BY score DESC LIMIT 3").all();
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
  const niches=await env.DB.prepare("SELECT slug,score,status FROM niches WHERE status!='rejected' ORDER BY score DESC LIMIT 10").all();
  const ev=await env.DB.prepare("SELECT test_slug,kind,COUNT(*) c FROM events GROUP BY test_slug,kind").all();
  const products=await getProducts(env).catch(()=>[]);const body=JSON.stringify({day,top_niches:niches.results,products:products.map(p=>({slug:p.slug,price:p.price,url:'/p/'+p.slug})),events:ev.results,revenue:0,note:'Analytics only. No income claimed until a real payment exists.'},null,2);
  await env.DB.prepare('INSERT INTO reports(day,body,created_at) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET body=excluded.body').bind(day,body,now()).run();
  await logRun(env,'reporter',`daily report ${day}`);return body;
}
async function cycle(env){
  const h=Math.floor(Date.now()/300000)%5;
  if(h===0)await scout(env);else if(h===1)await scorer(env);else if(h===2)await builder(env);else if(h===3)await tester(env);else await reporter(env);
}
export default{
  async scheduled(event,env,ctx){ctx.waitUntil(cycle(env));},
  async fetch(req,env){
    const u=new URL(req.url);
    if(u.pathname==='/run'){await scout(env);await scorer(env);await builder(env);await tester(env);await reporter(env);return Response.json({ok:true,ran:['scout','scorer','builder','tester','reporter'],time:now()});}
    if(u.pathname==='/health')return Response.json({ok:true,service:'agent-loop',time:now()});
    if(u.pathname==='/api/niches'){const {results}=await env.DB.prepare('SELECT * FROM niches ORDER BY score DESC LIMIT 50').all();return Response.json({niches:results});}
    if(u.pathname==='/api/report'){const r=await env.DB.prepare('SELECT * FROM reports ORDER BY day DESC LIMIT 1').first();return Response.json(r?JSON.parse(r.body):{note:'no report yet'});}

    if(u.pathname==='/api/products'){return Response.json({products:await getProducts(env)});}
    if(u.pathname.startsWith('/p/')){
      const slug=u.pathname.slice(3);const products=await getProducts(env);const pr=products.find(x=>x.slug===slug);
      if(!pr)return new Response('Not found',{status:404});
      await env.DB.prepare('INSERT INTO events(test_slug,kind,created_at) VALUES(?,?,?)').bind('product-'+slug,'view',now()).run();
      const feats=JSON.parse(pr.features||'[]');
      return new Response(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(pr.title)} — The $0 Builder</title><main style="font-family:system-ui;max-width:560px;margin:40px auto;padding:20px"><h1>${esc(pr.title)}</h1><p>${esc(pr.pitch)}</p><ul>${feats.map(f=>`<li>${esc(f)}</li>`).join('')}</ul><p><b>Price hypothesis: ${esc(pr.price)}</b></p><a href="/buy/${esc(slug)}" style="display:inline-block;padding:14px 20px;background:#111;color:#fff;border-radius:12px;text-decoration:none">Get the Launch Kit on Gumroad</a><p><a href="${SITE}">Free tools on our site</a> · <a href="/">All agent products</a></p><p style="color:#666">Analytics and templates only. No income promises.</p></main>`,{headers:{'content-type':'text/html; charset=utf-8'}});
    }
    if(u.pathname.startsWith('/buy/')){
      const slug=u.pathname.slice(5);
      await env.DB.prepare('INSERT INTO events(test_slug,kind,created_at) VALUES(?,?,?)').bind('product-'+slug,'click',now()).run();
      return Response.redirect(GUMROAD,302);
    }
    if(u.pathname.startsWith('/t/')){
      const slug=u.pathname.slice(3);const t=await env.DB.prepare('SELECT * FROM tests WHERE slug=? AND active=1').bind(slug).first();
      if(!t)return new Response('Not found',{status:404});
      await env.DB.prepare('INSERT INTO events(test_slug,kind,created_at) VALUES(?,?,?)').bind(slug,'view',now()).run();
      return new Response(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(t.headline)}</title><main style="font-family:system-ui;max-width:560px;margin:40px auto;padding:20px"><h1>${esc(t.headline)}</h1><p>${esc(t.pitch)}</p><a href="/click/${esc(slug)}" style="display:inline-block;padding:14px 20px;background:#111;color:#fff;border-radius:12px;text-decoration:none">I want this</a><p style="color:#666">Demand test by The $0 Builder. No payment taken.</p></main>`,{headers:{'content-type':'text/html; charset=utf-8'}});
    }
    if(u.pathname.startsWith('/click/')){
      const slug=u.pathname.slice(7);
      await env.DB.prepare('INSERT INTO events(test_slug,kind,created_at) VALUES(?,?,?)').bind(slug,'click',now()).run();
      return new Response('Thanks — your interest was counted. We build only what people actually want.',{headers:{'content-type':'text/plain'}});
    }
    const tests=await env.DB.prepare('SELECT slug,headline FROM tests WHERE active=1 LIMIT 20').all();
    const products=await getProducts(env);
    const niches=await env.DB.prepare("SELECT slug,title,score FROM niches WHERE status!='rejected' ORDER BY score DESC LIMIT 10").all();
    return new Response(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Agent Loop — The $0 Builder</title><main style="font-family:system-ui;max-width:640px;margin:40px auto;padding:20px"><h1>Agent Loop</h1><p>Autonomous $0 agents scout, score, build and test earning niches 24/7. Revenue so far: $0 until proven otherwise.</p><h2>Products built by agents</h2><ul>${products.map(p=>`<li><a href="/p/${esc(p.slug)}">${esc(p.title)}</a> — ${esc(p.price)}</li>`).join('')}</ul><p><a href="${GUMROAD}">Buy The $0 Builder Launch Kit on Gumroad</a> · <a href="${SITE}">Our site with free tools</a></p><h2>Demand tests</h2><ul>${tests.results.map(t=>`<li><a href="/t/${esc(t.slug)}">${esc(t.headline)}</a></li>`).join('')}</ul><h2>Top niches</h2><ol>${niches.results.map(n=>`<li>${esc(n.title)} — ${esc(n.score)}/100</li>`).join('')}</ol><p><a href="/api/report">Daily report</a> · <a href="/api/niches">Niches API</a> · <a href="/api/products">Products API</a></p></main>`,{headers:{'content-type':'text/html; charset=utf-8'}});
  }
};
