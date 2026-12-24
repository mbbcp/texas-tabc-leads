#!/usr/bin/env node
// Secondary enrichment pass flags. Idempotent: run after every cache merge.
// Buckets: named_domain | named_no_domain | phone_only | miss
// named_no_domain + miss get secondary_pass_due at first_seen+30d, then +60/+90
// for passes 2/3. Stop after 2 failed passes unless high-value venue.
import fs from 'node:fs';
const cachePath='private/enrichment-cache.json';
const cache=JSON.parse(fs.readFileSync(cachePath,'utf8'));
let seen={}; try{seen=JSON.parse(fs.readFileSync('data/seen-ids.json','utf8'))}catch{}
const venue={};
for(const f of fs.readdirSync('private/enrichment-window')){
  if(!f.endsWith('.json'))continue;
  const d=JSON.parse(fs.readFileSync('private/enrichment-window/'+f,'utf8'));
  for(const r of d.queue||[]) venue[r.record_hash]=r;
}
const HIGH=/hotel|restaurant|bar|grocery|liquor|event|cater/i;
const counts={named_domain:0,named_no_domain:0,phone_only:0,miss:0};
const byState={};
const addDays=(iso,d)=>{const t=new Date(iso);t.setUTCDate(t.getUTCDate()+d);return t.toISOString().slice(0,10)};
for(const [hash,row] of Object.entries(cache)){
  const contacts=row.contacts||[];
  const named=contacts.find(c=>c.name&&c.name.trim());
  const phone=contacts.find(c=>c.phone&&c.phone.trim());
  const email=contacts.find(c=>c.email&&c.email.includes('@'));
  const bucket=named&&email?'named_domain':named?'named_no_domain':phone?'phone_only':'miss';
  row.enrichment_bucket=bucket; counts[bucket]++;
  byState[row.state]=byState[row.state]||{named_domain:0,named_no_domain:0,phone_only:0,miss:0};
  byState[row.state][bucket]++;
  const rec=venue[hash];
  const high=HIGH.test(rec?.venueCategory||'')||HIGH.test(rec?.permitName||'');
  row.secondary_priority=bucket==='named_no_domain'?(high?'high':'normal'):bucket==='miss'?(high?'normal':'low'):'none';
  if(bucket==='named_no_domain'||bucket==='miss'){
    const firstSeen=rec?.firstSeen||seen[hash]?.[0]||row.enriched_at||new Date().toISOString();
    row.first_seen=row.first_seen||firstSeen;
    row.secondary_pass_count=row.secondary_pass_count??0;
    const offsets=[30,60,90];
    const maxPasses=high?3:2; // stop after 2 failed passes unless high-value
    row.secondary_pass_due=row.secondary_pass_count<maxPasses?addDays(firstSeen,offsets[row.secondary_pass_count]):null;
    row.secondary_status=row.secondary_pass_count>=maxPasses?'exhausted':'due_scheduled';
  }else{
    row.secondary_pass_due=null; row.secondary_status='not_needed';
  }
}
fs.writeFileSync(cachePath,JSON.stringify(cache,null,1));
console.log(JSON.stringify({total:Object.keys(cache).length,counts,byState},null,1));
