(function(){
var menu=document.querySelector('.mobile-menu');
if(!menu)return;
var toggle=menu.querySelector('summary');
function sync(){toggle.setAttribute('aria-expanded',menu.open?'true':'false');}
menu.addEventListener('toggle',sync);
function close(focus){if(!menu.open)return;menu.open=false;sync();if(focus)toggle.focus();}
document.addEventListener('keydown',function(e){if(e.key==='Escape')close(true);});
document.addEventListener('click',function(e){if(!menu.contains(e.target))close(false);});
menu.querySelectorAll('a').forEach(function(a){a.addEventListener('click',function(){close(false);});});
menu.addEventListener('focusout',function(e){if(e.relatedTarget&&!menu.contains(e.relatedTarget))close(false);});
var mq=window.matchMedia('(max-width: 759.98px)');
if(mq.addEventListener)mq.addEventListener('change',function(){close(false);});
sync();
})();
(function(){
  document.querySelectorAll('.table-wrap:not(.csv-preview) > table:not(.stacked-mobile)').forEach(function(table){
    var heads=table.querySelectorAll('thead th');
    if(heads.length<3)return;
    var rows=table.querySelectorAll('tbody tr');
    table.setAttribute('role','table');
    table.querySelectorAll('thead,tbody').forEach(function(e){e.setAttribute('role','rowgroup');});
    heads.forEach(function(h){h.setAttribute('role','columnheader');});
    rows.forEach(function(row){
      row.setAttribute('role','row');
      Array.prototype.forEach.call(row.children,function(cell,i){
        cell.setAttribute('role','cell');
        if(!cell.hasAttribute('colspan')&&heads[i])cell.setAttribute('data-label',heads[i].textContent.trim());
      });
    });
    table.classList.add('stacked-mobile');
  });
})();
