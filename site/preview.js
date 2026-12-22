(function(){
  var table=document.getElementById('preview-table');
  if(!table) return;
  var countySel=document.getElementById('filter-county');
  var typeSel=document.getElementById('filter-type');
  var q=document.getElementById('filter-q');
  var countEl=document.getElementById('preview-count');
  var body=table.querySelector('tbody');
  var data=null;
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function rowsFor(county){
    if(!data) return [];
    if(!county||county==='all') return data.statewide.samples;
    var m=Object.keys(data.metros).map(function(k){return data.metros[k];}).filter(function(x){return x.county===county;})[0];
    if(m) return m.samples;
    var t=(data.trackedCounties||[]).filter(function(x){return x.county===county;})[0];
    if(t&&t.samples) return t.samples;
    return data.statewide.samples.filter(function(r){return r.county===county;});
  }
  function render(){
    var county=countySel?countySel.value:'all';
    var type=typeSel?typeSel.value:'all';
    var term=q?q.value.trim().toLowerCase():'';
    var rows=rowsFor(county).filter(function(r){
      if(type!=='all'&&r.licenseType!==type) return false;
      if(term&&(r.tradeName+' '+r.city+' '+r.licenseName).toLowerCase().indexOf(term)<0) return false;
      return true;
    });
    body.innerHTML=rows.length?rows.map(function(r){
      return '<tr><td>'+esc(r.filed)+'</td><td>'+esc(r.tradeName)+'</td><td><span class="tag">'+esc(r.licenseType)+'</span> '+esc(r.licenseName)+'</td><td>'+esc(r.city)+'</td><td>'+esc(r.county)+'</td><td>'+esc(r.status)+'</td><td class="locked">Subscribers only</td></tr>';
    }).join(''):'<tr><td colspan="7" class="muted">No redacted preview rows match this filter. Subscribers receive every pending application for their coverage area.</td></tr>';
    if(countEl) countEl.textContent=rows.length+' preview row'+(rows.length===1?'':'s')+' shown';
  }
  fetch('/data/public-summary.json',{cache:'no-cache'}).then(function(r){return r.json();}).then(function(d){
    data=d;
    if(countySel&&countySel.options.length<=1){
      var seen={};
      var opts=[];
      d.counties.forEach(function(c){ if(!seen[c.county]){seen[c.county]=1;opts.push(c);} });
      opts.forEach(function(c){var o=document.createElement('option');o.value=c.county;o.textContent=c.county+' ('+c.total+')';countySel.appendChild(o);});
    }
    if(typeSel&&typeSel.options.length<=1){
      d.statewide.licenseTypes.forEach(function(t){var o=document.createElement('option');o.value=t.code;o.textContent=t.code+' – '+t.name;typeSel.appendChild(o);});
    }
    render();
  }).catch(function(){});
  [countySel,typeSel].forEach(function(el){if(el) el.addEventListener('change',render);});
  if(q) q.addEventListener('input',render);
})();
