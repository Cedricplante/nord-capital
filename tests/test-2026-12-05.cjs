// Tests 2026-12-05 : session Supabase (refresh / 401), financement en menu déroulant, popup cash
// (soldes + Max), colonne Compte du registre, Performance réduite à Attribution + Réalisé.
const {load}=require('./harness.cjs');
const w=load();const E=s=>w.eval(s);
let fails=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const near=(a,b,t=0.011)=>Math.abs(a-b)<=t;
const doc=w.document;
const bal=(acct,cur)=>E(`(()=>{const st=reconstructCashLots(true).accounts[${JSON.stringify(acct)}];return st?[...st.principal,...st.profit].filter(l=>l.currency==='${cur}').reduce((s,l)=>s+l.amount,0):0})()`);
(async()=>{
  // ---------- 1. Session : 401 -> refresh -> nouvel essai ----------
  const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/,'');
  const jwt=exp=>`h.${b64({exp:Math.floor(exp/1000)})}.s`;
  E(`currentUser={id:'u1'};lastKnownUpdatedAt='2026-12-05T10:00:00.000Z';`);
  E(`accessToken=${JSON.stringify(jwt(Date.now()-60000))}`); // expiré
  w.localStorage.setItem('nc_refresh','rt-1');
  const calls=[];
  w.fetch=async(url,opts)=>{
    calls.push({url,auth:opts&&opts.headers&&opts.headers.Authorization,method:opts&&opts.method});
    if(url.includes('grant_type=refresh_token'))return{ok:true,status:200,json:async()=>({access_token:jwt(Date.now()+3600e3),refresh_token:'rt-2'})};
    return{ok:true,status:200,json:async()=>[{user_id:'u1'}],text:async()=>''};
  };
  let r=await E('saveData()');
  ok(r===true,'saveData réussit après renouvellement du jeton expiré');
  ok(calls[0].url.includes('refresh_token'),'le jeton est renouvelé AVANT le PATCH');
  ok(calls[1].auth===`Bearer ${E('accessToken')}`&&E('accessToken')!==jwt(0),'le PATCH part avec le nouveau jeton');
  ok(w.localStorage.getItem('nc_refresh')==='rt-2','refresh_token tourné et mémorisé');

  // 401 inattendu sur jeton « valide » : refresh forcé puis 2e essai
  calls.length=0;let n=0;
  w.fetch=async(url,opts)=>{
    calls.push({url,auth:opts&&opts.headers&&opts.headers.Authorization});
    if(url.includes('refresh_token'))return{ok:true,status:200,json:async()=>({access_token:jwt(Date.now()+3600e3)+'b',refresh_token:'rt-3'})};
    n++;if(n===1)return{ok:false,status:401,json:async()=>({}),text:async()=>'JWT expired'};
    return{ok:true,status:200,json:async()=>[{user_id:'u1'}],text:async()=>''};
  };
  r=await E('saveData()');
  ok(r===true&&calls.length===3,'401 -> refresh forcé -> nouvel essai réussi');

  // 401 sans refresh possible : PAS traité comme un conflit, alerte session expirée
  w.localStorage.removeItem('nc_refresh');E(`accessToken=${JSON.stringify(jwt(Date.now()+3600e3))}`);
  let loadCalled=false;w.loadData=async()=>{loadCalled=true;};
  w.__alerts.length=0;
  w.fetch=async(url)=>({ok:false,status:401,json:async()=>({}),text:async()=>''});
  E('handleLogout=function(){window.__loggedOut=true;}');
  r=await E('saveData()');
  ok(r===false&&!loadCalled,'401 définitif : pas de « conflit » ni de rechargement');
  ok(w.__alerts.some(a=>/session a expiré/i.test(a))&&w.__loggedOut,'401 définitif : alerte « session expirée » + déconnexion');

  // Erreur serveur 500 : alerte explicite
  E(`currentUser={id:'u1'};accessToken=${JSON.stringify(jwt(Date.now()+3600e3))}`);
  w.__alerts.length=0;w.fetch=async()=>({ok:false,status:500,json:async()=>({}),text:async()=>'boom'});
  r=await E('saveData()');
  ok(r===false&&w.__alerts.some(a=>a.includes('500')),'erreur 500 : alerte avec le code');

  // Vrai conflit (200, 0 ligne) : alerte explicite
  w.__alerts.length=0;E(`lastKnownUpdatedAt='x'`);
  w.fetch=async(url,opts)=>(opts&&opts.method==='PATCH')?{ok:true,status:200,json:async()=>[],text:async()=>''}:{ok:false,status:500,json:async()=>[],text:async()=>''};
  r=await E('saveData()');
  ok(r===false&&w.__alerts.some(a=>/modifiées ailleurs/.test(a)),'conflit réel : alerte « refais l\'opération »');

  // Le reste des tests : saveData neutralisé
  w.fetch=async()=>({ok:true,status:200,json:async()=>[{user_id:'u1'}],text:async()=>''});
  E(`currentUser=null;`); // saveData() -> false immédiat, pas d'alerte

  // ---------- 2. Financement en menu déroulant ----------
  E(`resetFundingState();document.getElementById('f-account').value='CELIAPP (USD)';document.getElementById('f-symbol').value='TQQQ';renderFundingUI();`);
  const chips=()=>doc.querySelectorAll('#funding-list .funding-chip').length;
  ok(chips()===1,'compte de détention choisi par défaut (1 puce)');
  const opts=[...doc.querySelectorAll('#funding-add option')].map(o=>o.textContent);
  ok(opts.length>2&&opts.some(t=>/CELIAPP \(CAD\) — .*CAD/.test(t)),'menu : autres comptes avec leur cash ('+opts.length+' options)');
  ok(!opts.some(t=>t.startsWith('CELIAPP (USD) —')),'menu : le compte déjà choisi n\'y est plus');
  E(`(()=>{const s=document.getElementById('funding-add');s.value='CELIAPP (CAD)';onFundingAdd(s);})()`);
  ok(chips()===2&&E('fundingOrder.join("|")')==='CELIAPP (USD)|CELIAPP (CAD)','ajout via menu -> #2');
  E(`toggleFundingAccount('CELIAPP (CAD)')`);
  ok(chips()===1,'× retire le compte');
  // achat financé par #1 puis #2 (comportement inchangé)
  E(`resetFundingState();
     ['f-symbol','f-entry','f-shares','f-current','f-currency','f-account','f-date'].forEach((id,i)=>document.getElementById(id).value=['TQQQ','100','30','100','USD','CELIAPP (USD)','2026-09-29'][i]);
     calcMontant();renderFundingUI();
     (()=>{const s=document.getElementById('funding-add');s.value='CELIAPP (CAD)';onFundingAdd(s);})();`);
  const nT=E('trades.length');await E('addPosition()');
  ok(E('trades.length')===nT+1&&E('trades[0].funding.length')===2,'achat 3000 USD financé par 2 comptes via le menu');

  // ---------- 3. Popup cash : soldes + Max ----------
  E(`toggleCashPopup({stopPropagation(){}})`);
  const aopts=[...doc.querySelectorAll('#cash-account-type option')].map(o=>o.textContent);
  ok(aopts.some(t=>/^CELIAPP \(CAD\) — .+CAD/.test(t)),'compte source affiché avec son solde');
  ok([...doc.querySelectorAll('#cash-account-dest option')].some(o=>/— /.test(o.textContent)),'compte destination avec solde');
  ok(doc.getElementById('cash-max-btn').style.display==='none','Max caché pour un dépôt');
  E(`setCashType('retrait')`);
  ok(doc.getElementById('cash-max-btn').style.display!=='none','Max visible pour un retrait');
  E(`document.getElementById('cash-account-type').value='CELIAPP (CAD)';onCashAccountChange();cashUseMax();`);
  const cadBal=bal('CELIAPP (CAD)','CAD');
  ok(E(`document.getElementById('cash-currency-input').value`)==='CAD','Max : devise du compte appliquée (CAD)');
  ok(near(parseFloat(E(`document.getElementById('cash-input').value`)),Math.floor(cadBal*100)/100),'Max = tout le cash du compte ('+cadBal.toFixed(2)+')');
  ok(/CELIAPP \(CAD\)/.test(doc.getElementById('cash-preview-acct').textContent)&&/→/.test(doc.getElementById('cash-preview-acct').textContent),'aperçu solde avant → après');
  w.__alerts.length=0;await E('updateCash()');
  ok(!w.__alerts.length,'retrait Max accepté sans « cash insuffisant » '+w.__alerts.join('|'));
  ok(Math.abs(bal('CELIAPP (CAD)','CAD'))<0.011,'compte vidé');
  // Transfert Max
  const src=E(`Object.entries(reconstructCashLots(true).accounts).filter(([a,st])=>a.endsWith(')')&&availableIn(st,'CAD')>1).map(([a])=>a)[0]`);
  const scur=src.slice(-4,-1);const dst=src==='Comptant (USD)'?'Comptant (CAD)':'Comptant (USD)';
  E(`toggleCashPopup({stopPropagation(){}});setCashType('transfert');document.getElementById('cash-account-type').value=${JSON.stringify(src)};onCashAccountChange();cashUseMax();document.getElementById('cash-account-dest').value=${JSON.stringify(dst)};`);
  const before=bal(src,scur);w.__alerts.length=0;await E('updateCash()');
  ok(!w.__alerts.length&&Math.abs(E(`availableIn(reconstructCashLots(true).accounts[${JSON.stringify(src)}],'CAD')`))<0.02&&before>0,`transfert Max : ${src} vidé vers ${dst} `+w.__alerts.join('|'));

  // ---------- 4. Registre : colonne Compte ----------
  E('renderHistory()');
  ok([...doc.querySelectorAll('.ledger-table thead th')].map(t=>t.textContent).join('|').startsWith('Date|Symbole|Type|Compte|'),'en-tête Compte');
  const rows=[...doc.querySelectorAll('#hist-body tr:not(.ledger-month)')];
  ok(rows.every(r=>r.children.length===9),'toutes les lignes ont 9 cellules');
  const buyRow=rows.find(r=>/Achat/.test(r.children[2].textContent)&&/TQQQ/.test(r.children[1].textContent));
  ok(buyRow&&/CELIAPP \(USD\)/.test(buyRow.children[3].textContent)&&/← CELIAPP \(CAD\)/.test(buyRow.children[3].textContent),'achat : compte + provenance du cash');
  const trRow=rows.find(r=>/Transfert/.test(r.children[2].textContent));
  ok(trRow&&/ → Comptant/.test(trRow.children[3].textContent),'transfert : source → destination');
  ok(doc.querySelectorAll('#hist-body tr.ledger-month td[colspan="9"]').length>0,'lignes de mois sur 9 colonnes');

  // ---------- 5. Performance ----------
  ok(!doc.getElementById('an-metrics')&&!doc.getElementById('an-ret-table')&&!doc.getElementById('an-period'),'sections Rendement et Risque retirées');
  E(`trades.unshift({date:'2026-10-05',symbol:'AAA',dir:'Long',type:'Vente',price:12,shares:10,size:100,profit:20,currency:'CAD',account:'Comptant (CAD)'},{date:'2026-10-06',symbol:'BBB',dir:'Long',type:'Vente',price:8,shares:10,size:100,profit:-10,currency:'CAD',account:'Comptant (CAD)'})`);
  E(`switchTab('analyse')`);await new Promise(r=>setTimeout(r,50));
  ok(doc.querySelectorAll('#perf-kpis .perf-kpi').length===5,'bandeau de synthèse (5 tuiles)');
  ok(doc.querySelectorAll('#real-kpis .perf-kpi').length===5,'stats réalisées (5 tuiles)');
  const R=E('computeRealizedStats()');
  ok(R.n===2&&near(R.winRate,0.5)&&near(R.pf,2),'win rate 50 %, profit factor 2');
  ok(doc.querySelectorAll('#an-attr-table tbody tr').length>0,'tableau d\'attribution rendu');
  E(`setAttrSort('key')`);const k1=[...doc.querySelectorAll('#an-attr-table tbody tr td:first-child')].map(t=>t.textContent);
  ok(k1.join()===[...k1].sort((a,b)=>a.localeCompare(b)).join(),'tri par nom');
  E(`document.getElementById('an-attr-closed').checked=false;renderAttribution()`);
  ok(![...doc.querySelectorAll('#an-attr-table tbody tr')].some(r=>/fermé/.test(r.textContent)),'filtre « inclure les fermés » décoché');

  console.log(fails?`\n${fails} ÉCHEC(S)`:'\nTOUT PASSE');process.exit(fails?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
