(function(){
  var forms=document.querySelectorAll('form[data-sample-form]');
  if(!forms.length) return;
  var params=new URLSearchParams(location.search);
  var plan=params.get('plan');
  var note=document.getElementById('plan-note');
  if(note&&plan==='national') note.innerHTML='Want all 18 states? <a href="/pricing/">Subscribe to National ($199/mo billed annually, full library included)</a> and check out directly. Or request a free sample below by choosing "All 18 states".';
  if(note&&plan==='state') note.innerHTML='Want one state? <a href="/pricing/">Subscribe to Single State (from $39/mo billed annually by state, full library included)</a> and choose your state. Or request a free sample below.';
  forms.forEach(function(form){
    var stateSel=form.querySelector('select[name=state]');
    var metroSel=form.querySelector('select[name=metro]');
    var status=form.querySelector('.form-status');
    var src=form.querySelector('input[name=source_page]');
    if(src) src.value=location.pathname+(plan?'?plan='+plan:'');
    if(plan==='national'&&stateSel&&!form.getAttribute('data-state')) stateSel.value='ALL';
    function filterMetros(){
      if(!stateSel||!metroSel) return;
      var st=stateSel.value;
      var keep=false;
      Array.prototype.forEach.call(metroSel.options,function(o){
        if(o.value==='statewide'){o.hidden=false;return;}
        var show=!st||st==='ALL'||o.getAttribute('data-state')===st;
        o.hidden=!show;
        if(show&&o.selected) keep=true;
      });
      if(!keep) metroSel.value='statewide';
    }
    if(stateSel){stateSel.addEventListener('change',filterMetros);filterMetros();}
    form.addEventListener('submit',function(e){
      e.preventDefault();
      var email=(form.querySelector('input[name=email]')||{}).value||'';
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())){status.textContent='Please enter a valid email address.';status.className='form-status err';return;}
      if(!stateSel.value){status.textContent='Please choose a state.';status.className='form-status err';return;}
      var payload={
        email:email.trim(),
        state:stateSel.value,
        metro:metroSel?metroSel.value:'statewide',
        vendor_type:(form.querySelector('select[name=vendor_type]')||{}).value||'',
        source_page:src?src.value:location.pathname,
        company_website:(form.querySelector('input[name=company_website]')||{}).value||''
      };
      if(plan) payload.plan=plan;
      var btn=form.querySelector('button[type=submit]');
      if(btn) btn.disabled=true;
      status.textContent='Sending…';status.className='form-status';
      fetch(form.getAttribute('action')||'/api/sample-lead',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
        .then(function(r){return r.json().catch(function(){return {};}).then(function(j){return {ok:r.ok,j:j};});})
        .then(function(res){
          if(res.ok){status.textContent=res.j.message||'Thanks! Check your inbox for your free sample list.';status.className='form-status ok';form.reset();filterMetros();}
          else{status.textContent=(res.j&&res.j.error)||'Something went wrong. Please try again.';status.className='form-status err';}
        })
        .catch(function(){status.textContent='Network error. Please try again.';status.className='form-status err';})
        .then(function(){if(btn) btn.disabled=false;});
    });
  });
})();

(function(){
  var sel=document.querySelector('.state-price-select');
  if(!sel) return;
  var card=sel.closest('.state-card');
  if(!card) return;
  function fmt(n){return Number(n).toLocaleString('en-US');}
  sel.addEventListener('change',function(){
    var o=sel.options[sel.selectedIndex];
    if(!o||!o.value) return;
    var annual=o.getAttribute('data-annual'), monthly=o.getAttribute('data-monthly');
    card.querySelector('.state-amt-annual').textContent='$'+annual;
    card.querySelector('.state-amt-monthly').textContent='$'+monthly;
    card.querySelector('.state-billed-annual').textContent='Billed $'+fmt(annual*12)+' / year';
    var fee=card.querySelector('.state-library-fee');
    if(fee) fee.textContent='$'+o.getAttribute('data-library')+' one-time';
    var feat=card.querySelector('.state-feature');
    if(feat) feat.textContent=o.getAttribute('data-name')+' — daily file for one state';
    [['.state-cta-annual','data-link-annual'],['.state-cta-monthly','data-link-monthly']].forEach(function(pair){
      var a=card.querySelector(pair[0]);
      if(a){a.href=o.getAttribute(pair[1]);a.textContent='Subscribe';a.setAttribute('rel','noopener');a.setAttribute('data-checkout','stripe');}
    });
  });
})();
