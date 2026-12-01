// Shared pure layout policy (browser and Node regression tests).
(function(root){
  function absentDisplay(value){return ["dim","hide","collapse"].includes(value)?value:"dim";}
  function portraitLayout(people,absent,mode,isOverlay){
    const display=isOverlay?absentDisplay(mode):"dim";
    const rosterColumns=Math.max(1,Math.min(8,people.length));
    const visiblePeople=display==="collapse"?people.filter(person=>!absent?.[person.id]):people;
    return {display,people:visiblePeople,columns:Math.max(1,Math.min(8,visiblePeople.length)),rosterColumns};
  }
  const api={absentDisplay,portraitLayout};
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.reactivePortraitLayout=api;
})(globalThis);
