// Shared browser and Node policy; no state mutation.
(function(root){
 function normalizeAbsentDisplay(value){return ["dim","hide","collapse"].includes(value)?value:"dim";}
 function portraitLayout(people,absent,mode,overlay){
  const roster=Array.isArray(people)?people:[];
  const display=overlay?normalizeAbsentDisplay(mode):"dim";
  const visible=display==="collapse"?roster.filter(p=>!absent?.[p.id]):roster;
  return {people:visible,columns:Math.max(1,Math.min(8,roster.length)),visibleColumns:Math.max(1,Math.min(8,visible.length)),display};
 }
 const api={normalizeAbsentDisplay,portraitLayout};
 if(typeof module==="object"&&module.exports)module.exports=api;
 else root.ReactivePortraitLayout=api;
})(typeof globalThis==="object"?globalThis:this);
