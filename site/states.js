(function(){
  var q=document.getElementById('state-q');
  var seg=document.querySelectorAll('#state-filter .seg button');
  var cards=document.querySelectorAll('#state-cards .state-card');
  if(!cards.length) return;
  var kind='all';
  function apply(){
    var term=q?q.value.trim().toLowerCase():'';
    cards.forEach(function(c){
      var okKind=kind==='all'||c.getAttribute('data-kind')===kind;
      var okTerm=!term||(c.getAttribute('data-name')||'').indexOf(term)>=0;
      c.style.display=okKind&&okTerm?'':'none';
    });
  }
  if(q) q.addEventListener('input',apply);
  seg.forEach(function(b){b.addEventListener('click',function(){
    kind=b.getAttribute('data-kind');
    seg.forEach(function(x){x.setAttribute('aria-pressed',x===b?'true':'false');});
    apply();
  });});
})();
