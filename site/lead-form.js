(function(){
  var forms=document.querySelectorAll('form[data-sample-form]');
  if(!forms.length) return;
  var params=new URLSearchParams(location.search);
  var plan=params.get('plan');
  var note=document.getElementById('plan-note');
  if(note&&plan==='national') note.innerHTML='Want all 18 states? <a href="/pricing/">Subscribe to National ($99.50/mo billed annually, last year + next year included)</a> and check out directly. Or request a free sample below by choosing "All 18 states".';
  if(note&&plan==='state') note.innerHTML='Want one state? <a href="/pricing/">Subscribe to Single State (from $9.99/mo billed annually by state, last year + next year included)</a> and choose your state. Or request a free sample below.';
  forms.forEach(function(form){
    var stateSel=form.querySelector('select[name=state]');
    var originField=form.querySelector('input[name=origin]');
    var status=form.querySelector('.form-status');
    var src=form.querySelector('input[name=source_page]');
    if(src) src.value=location.pathname+(plan?'?plan='+plan:'');
    if(plan==='national'&&stateSel&&!form.getAttribute('data-state')) stateSel.value='ALL';
    if(stateSel&&!form.getAttribute('data-state')){
      var qState=(params.get('state')||'').trim().toUpperCase();
      if(qState){
        Array.prototype.forEach.call(stateSel.options,function(o){if(o.value&&o.value===qState) stateSel.value=o.value;});
      }
      var qOrigin=(params.get('origin')||params.get('metro')||'').trim().toLowerCase();
      if(qOrigin&&originField&&originField.getAttribute('data-metros')){
        try{
          var known=JSON.parse(originField.getAttribute('data-metros'));
          var selected=stateSel.value;
          if(known[selected]&&Object.prototype.hasOwnProperty.call(known[selected],qOrigin)){
            originField.value=qOrigin;
            originField.defaultValue=qOrigin;
            originField.setAttribute('data-state',selected);
            originField.setAttribute('data-metro-name',known[selected][qOrigin]);
            var heading=form.parentNode.querySelector('h2');
            if(heading) heading.textContent='Get the free '+stateSel.options[stateSel.selectedIndex].textContent.replace(/ \((newly issued|interim \+ newly issued)\)$/,'')+' sample';
          }
        }catch(err){}
      }
    }
    function currentOrigin(){
      return originField&&stateSel&&originField.value&&originField.getAttribute('data-state')===stateSel.value?originField.value:'';
    }
    function updateSampleButton(){
      var submit=form.querySelector('button[type=submit]');
      if(!submit||!originField||!originField.defaultValue||!stateSel) return;
      if(currentOrigin()){
        var stName=stateSel.options[stateSel.selectedIndex].textContent.replace(/ \((newly issued|interim \+ newly issued)\)$/,'');
        submit.textContent='Get the free '+stName+' sample ('+originField.getAttribute('data-metro-name')+' first)';
      }else submit.textContent='Get Free Sample List';
    }
    if(stateSel){stateSel.addEventListener('change',updateSampleButton);updateSampleButton();}
    form.addEventListener('submit',function(e){
      e.preventDefault();
      var email=(form.querySelector('input[name=email]')||{}).value||'';
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())){status.textContent='Please enter a valid email address.';status.className='form-status err';return;}
      if(!stateSel.value){status.textContent='Please choose a state.';status.className='form-status err';return;}
      var payload={
        email:email.trim(),
        state:stateSel.value,
        origin:currentOrigin(),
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
          if(res.ok){status.textContent=res.j.message||'Thanks! Check your inbox for your free sample list.';status.className='form-status ok';form.reset();updateSampleButton();}
          else{status.textContent=(res.j&&res.j.error)||'Something went wrong. Please try again.';status.className='form-status err';}
        })
        .catch(function(){status.textContent='Network error. Please try again.';status.className='form-status err';})
        .then(function(){if(btn) btn.disabled=false;});
    });
  });
})();

(function(){
  // Pricing cards: Annual|Monthly toggle + state selector drive price,
  // billed line, library checkmark, enrichment line and CTA for both cards.
  document.querySelectorAll('.pricing-wrap').forEach(function(wrap){
    var radios=wrap.querySelectorAll('input[name=billing]');
    var stateCard=wrap.querySelector('[data-plan-card=state]');
    var natCard=wrap.querySelector('[data-plan-card=national]');
    if(!stateCard||!natCard) return;
    var sel=stateCard.querySelector('.state-price-select');
    function fmt(n){var v=Number(n);return v%1?v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):v.toLocaleString('en-US');}
    function billing(){
      var checked=wrap.querySelector('input[name=billing]:checked');
      return checked?checked.value:'annual';
    }
    var reduceMotion=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function setText(el,text){
      if(el.textContent===text) return;
      el.textContent=text;
      if(!reduceMotion&&el.animate) el.animate(
        [{opacity:0,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}],
        {duration:220,easing:'ease-out'});
    }
    function savePct(a,m){return Math.round((1-a/m)*100);}
    function libraryLine(src,annual){
      var records=Number(src.getAttribute('data-library-venues')||0);
      var name=src.getAttribute('data-state-name')||(src.textContent||'').trim();
      if(annual) return 'Last year + next year included';
      return records>0?'Last + current month \u00b7 full library (last year) $'+src.getAttribute('data-library')+' one-time'
                       :'Full library (last year) $'+src.getAttribute('data-library')+' one-time';
    }
    function setBadge(card,text,show){
      var badge=card.querySelector('.save-badge');
      if(!badge) return;
      if(text) badge.textContent=text;
      badge.classList.toggle('is-hidden',!show);
    }
    function setCard(card,price,billed,library,addon,ctaText,ctaHref,disabled){
      setText(card.querySelector('.amt-value'),price);
      setText(card.querySelector('.billed'),billed);
      setText(card.querySelector('.library-feature'),library);
      setText(card.querySelector('.addon-line'),addon);
      var cta=card.querySelector('.plan-cta');
      cta.textContent=ctaText;
      cta.href=ctaHref;
      cta.classList.toggle('is-disabled',!!disabled);
      if(disabled){cta.setAttribute('aria-disabled','true');cta.removeAttribute('rel');cta.removeAttribute('data-checkout');}
      else{cta.removeAttribute('aria-disabled');cta.setAttribute('rel','noopener');cta.setAttribute('data-checkout','stripe');}
    }
    function update(){
      var b=billing(), annual=b==='annual';
      // National
      var nPrice=Number(natCard.getAttribute(annual?'data-annual':'data-monthly'));
      setCard(natCard,'$'+fmt(nPrice),
        annual?'billed annually ($'+fmt(nPrice*12)+'/yr)':'billed monthly',
        annual?'Last year + next year included'
              :'Last + current month \u00b7 full library (last year) $'+natCard.getAttribute('data-library')+' one-time',
        'Contact Enrichment: +$'+fmt(natCard.getAttribute(annual?'data-enrich-annual':'data-enrich-monthly'))+(annual?'/yr':'/mo')+' at checkout',
        'Subscribe',natCard.getAttribute(annual?'data-link-annual':'data-link-monthly'),false);
      setBadge(natCard,'Save '+savePct(Number(natCard.getAttribute('data-annual')),Number(natCard.getAttribute('data-monthly')))+'%',annual);
      // Single State: fixed state page, chosen state, or unselected "from" price.
      var src=null;
      if(sel){var o=sel.options[sel.selectedIndex]; if(o&&o.value) src=o;}
      else if(stateCard.getAttribute('data-annual')) src=stateCard;
      var addon='Contact Enrichment: +$'+fmt(stateCard.getAttribute(annual?'data-enrich-annual':'data-enrich-monthly'))+(annual?'/yr':'/mo')+' at checkout';
      if(!src){
        setCard(stateCard,'from $'+stateCard.getAttribute(annual?'data-min-annual':'data-min-monthly'),
          annual?'billed annually':'billed monthly',
          annual?'Last year + next year included':'Last month + current month \u00b7 full library (last year) one-time',
          addon,'Select a state','/states/',true);
        setBadge(stateCard,'Save up to '+stateCard.getAttribute('data-save-max')+'%',annual);
      }else{
        var price=Number(src.getAttribute(annual?'data-annual':'data-monthly'));
        setCard(stateCard,'$'+fmt(price),
          annual?'billed annually ($'+fmt(price*12)+'/yr)':'billed monthly',
          libraryLine(src,annual),
          addon,'Subscribe',src.getAttribute(annual?'data-link-annual':'data-link-monthly'),false);
        setBadge(stateCard,'Save '+savePct(Number(src.getAttribute('data-annual')),Number(src.getAttribute('data-monthly')))+'%',annual);
      }
    }
    radios.forEach(function(r){r.addEventListener('change',update);});
    if(sel) sel.addEventListener('change',update);
    var stateCta=stateCard.querySelector('.plan-cta');
    stateCta.addEventListener('click',function(e){
      if(stateCta.classList.contains('is-disabled')){e.preventDefault();if(sel)sel.focus();}
    });
    update();
  });
})();
