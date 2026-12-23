const $ = selector => document.querySelector(selector);
const campaignSelect = $('#campaignSelect');
const cards = $('#cards');
const manager = $('#manager');
const editor = $('#editor');
const peopleEditor = $('#peopleEditor');
const notice = $('#notice');
const params = new URLSearchParams(location.search);
const {normalizeAbsentDisplay,portraitLayout}=globalThis.ReactivePortraitLayout;
if (params.has('overlay')) document.body.classList.add('overlay');

let config = { campaigns: [] };
let state = { campaign: '', sessions: {} };
let editingId = null;
let saveTimer = null;
let stateRevision = 0;
let pendingStateSaves = 0;
let stateSaveChain = Promise.resolve();
let statePollInFlight = false;
let discordUsers = [];
let foundryState = null;
let foundryCampaign = null;
let foundryRequest = false;
let assetRefreshSequence = 0;

function activeCampaign() { return config.campaigns.find(item => item.id === state.campaign) || config.campaigns[0]; }
function currentSession(campaignId = state.campaign) {
  state.sessions ||= {};
  state.sessions[campaignId] ||= { active: null, absent: {}, crops: {} };
  const current = state.sessions[campaignId];
  current.absent ||= {};
  current.crops ||= {};
  return current;
}
function defaultCrop(person) { return { zoom: 1.25, x: 50, y: 18, ...(person.crop || {}) }; }
function setNotice(message = '') { notice.textContent = message; }
async function loadAll() {
  const [configResponse, stateResponse] = await Promise.all([fetch('/api/config'), fetch('/api/state')]);
  if (!configResponse.ok || !stateResponse.ok) throw new Error('Could not load the saved campaign setup.');
  config = await configResponse.json();
  state = await stateResponse.json();
  const requested = params.get('campaign');
  if (requested && config.campaigns.some(item => item.id === requested)) state.campaign = requested;
  if (!config.campaigns.some(item => item.id === state.campaign)) state.campaign = config.campaigns[0]?.id || '';
  if (params.has('overlay') && requested) await saveState();
  render();
}
async function saveState() {
  clearTimeout(saveTimer);
  saveTimer = null;
  stateRevision++;
  pendingStateSaves++;
  const body = JSON.stringify(state);
  // Preserve write order even if a previous request is still in flight.
  const write = stateSaveChain.then(async () => {
    const response = await fetch('/api/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    if (!response.ok) throw Error('Could not save portrait settings.');
  });
  stateSaveChain = write.catch(() => {});
  try { await write; } finally { pendingStateSaves--; }
}
function queueStateSave() {
  stateRevision++;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveState().catch(error => setNotice(error.message)), 180);
}
function applySpeakerState(next) {
  for (const [id, incoming] of Object.entries(next.sessions || {})) {
    const local = state.sessions[id];
    if (!local) continue;
    local.active = incoming.active;
    local.activeSpeakers = incoming.activeSpeakers;
  }
  const session = currentSession();
  const speakers = session.activeSpeakers ?? [session.active];
  for (const card of cards.querySelectorAll('.portrait-card')) {
    card.classList.toggle('speaking', speakers.includes(card.dataset.personId));
  }
}
function stateWithoutSpeakers(value) {
  const sessions = Object.fromEntries(Object.entries(value.sessions || {}).map(([id, session]) => {
    const { active, activeSpeakers, ...other } = session;
    return [id, other];
  }));
  return JSON.stringify({ ...value, sessions });
}
async function saveConfig() {
  const response = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config) });
  if (!response.ok) throw new Error(await response.text());
  await saveState();
}

function render() {
  campaignSelect.replaceChildren();
  for (const campaign of config.campaigns) {
    const option = document.createElement('option');
    option.value = campaign.id;
    option.textContent = campaign.label;
    campaignSelect.append(option);
  }
  const campaign = activeCampaign();
  if (!campaign) {
    cards.innerHTML = '<p class="manager-empty">Create a campaign to get started.</p>';
    $('#overlayLink').href = '?overlay';
    return;
  }
  state.campaign = campaign.id;
  campaignSelect.value = campaign.id;
  const overlayUrl = new URL(location.href);
  overlayUrl.search = new URLSearchParams({ overlay: '', campaign: campaign.id }).toString();
  $('#overlayLink').href = overlayUrl.href;
  if (!params.has('overlay')) campaignSelect.hidden = false;
  const session = currentSession(campaign.id);
  const layout=portraitLayout(campaign.people,session.absent,campaign.absentDisplay,params.has('overlay'));
  cards.style.setProperty('--columns',layout.columns);
  cards.style.setProperty('--visible-columns',layout.visibleColumns);
  cards.dataset.absentDisplay=layout.display;
  cards.replaceChildren();
  layout.people.forEach(person => {
    const crop = session.crops[person.id] ||= defaultCrop(person);
    const card = document.createElement('article');
    card.dataset.personId=person.id;
    card.className = `portrait-card${(session.activeSpeakers ?? [session.active]).includes(person.id) ? ' speaking' : ''}${session.absent[person.id] ? ' absent' : ''}`;
    const button = document.createElement('button');
    button.className = 'portrait-button';
    button.type = 'button';
    button.title = `Mark ${person.name} as the current speaker`;
    const backdrop = document.createElement('img');
    backdrop.className = 'portrait-backdrop';
    backdrop.alt = '';
    backdrop.setAttribute('aria-hidden', 'true');
    const image = document.createElement('img');
    image.src = person.image || 'assets/portrait-placeholder.svg';
    backdrop.src = image.src;
    image.alt = person.name;
    image.style.setProperty('--zoom', crop.zoom);
    image.style.setProperty('--x', `${crop.x}%`);
    image.style.setProperty('--y', `${crop.y}%`);
    image.onerror = () => { image.src = 'assets/portrait-placeholder.svg'; backdrop.src = image.src; };
    const shade = document.createElement('span'); shade.className = 'portrait-shade';
    const name = document.createElement('span'); name.className = 'portrait-name'; name.textContent = person.name;
    const role = document.createElement('span');
    role.className = `portrait-role${(person.role || '').trim().toLowerCase() === 'player character' ? ' player-character-role' : ''}`;
    role.textContent = person.role || '';
    const turn=document.createElement('span');turn.className='foundry-turn';turn.textContent='ACTIVE TURN';turn.hidden=true;
    const hp=document.createElement('span');hp.className='foundry-health';hp.hidden=true;
    const fill=document.createElement('span');fill.className='foundry-health-fill';const temp=document.createElement('span');temp.className='foundry-health-temp';hp.append(fill,temp);
    button.append(backdrop, image, shade, name, role, turn, hp);

    button.onclick = async () => {
      const speaker=(session.activeSpeakers??[session.active]).includes(person.id)?null:person.id;
      const response=await fetch('/api/speaker',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({campaign:campaign.id,speaker})});
      if(!response.ok){setNotice(await response.text());return;}
      session.active=speaker;session.activeSpeakers=speaker?[speaker]:[];applySpeakerState(state);
    };
    card.append(button);
    if (!params.has('overlay')) {
      const tools = document.createElement('div'); tools.className = 'card-tools';
      const absent = document.createElement('button'); absent.className = 'button secondary'; absent.textContent = session.absent[person.id] ? 'Show' : 'Dim';
      absent.onclick = async () => { session.absent[person.id] = !session.absent[person.id]; render(); await saveState(); };
      tools.append(absent);
      const reset = document.createElement('button'); reset.className = 'button secondary'; reset.textContent = 'Reset crop';
      reset.onclick = async () => { session.crops[person.id] = defaultCrop({}); render(); await saveState(); };
      tools.append(reset);
      for (const [key, label, min, max, step, precision] of [
        ['zoom', 'Zoom', 1, 3.5, .01, 2],
        ['x', 'Horizontal', 0, 100, .1, 1],
        ['y', 'Vertical', -50, 100, .1, 1]
      ]) {
        const row = document.createElement('div'); row.className = 'crop-control';
        const description = document.createElement('label'); description.className = 'tool-label';
        description.textContent = label + (key === 'zoom' ? ' (×)' : ' (%)');
        const slider = document.createElement('input'); slider.type = 'range';
        const value = document.createElement('input'); value.type = 'number'; value.className = 'crop-value';
        const id = `crop-${person.id}-${key}`;
        value.id = id; description.htmlFor = id;
        for (const input of [slider, value]) {
          input.min = min; input.max = max; input.step = step;
          input.setAttribute('aria-label', `${label} crop for ${person.name}${input === value ? ' (exact value)' : ''}`);
          input.value = Number(crop[key]).toFixed(precision);
        }
        if (key === 'x') slider.title = 'At low zoom, there may be little room to pan. Increase Zoom to move a square portrait within the frame.';
        if (key === 'y') slider.title = 'Negative values move the portrait down to add space above the character’s head. Increase Zoom if you need more room to pan.';
        function adjust(raw) {
          const number = Number(raw);
          if (raw === '' || !Number.isFinite(number)) {
            value.value = Number(crop[key]).toFixed(precision);
            return;
          }
          const next = Number(Math.min(max, Math.max(min, number)).toFixed(precision));
          slider.value = next;
          value.value = next.toFixed(precision);
          if (crop[key] === next) return;
          crop[key] = next;
          image.style.setProperty('--zoom', crop.zoom);
          image.style.setProperty('--x', `${crop.x}%`);
          image.style.setProperty('--y', `${crop.y}%`);
          queueStateSave();
        }
        slider.oninput = () => adjust(slider.value);
        value.onchange = () => adjust(value.value);
        value.onkeydown = event => {
          if (event.key === 'Enter') { event.preventDefault(); value.blur(); }
          if (event.key === 'Escape') { value.value = Number(crop[key]).toFixed(precision); value.blur(); }
        };
        function nudge(direction) {
          const control = document.createElement('button');
          control.type = 'button'; control.className = 'crop-nudge';
          control.textContent = direction < 0 ? '−' : '+';
          control.setAttribute('aria-label', `${direction < 0 ? 'Decrease' : 'Increase'} ${label} crop for ${person.name}`);
          control.onclick = () => adjust(Number(crop[key]) + direction * step);
          return control;
        }
        row.append(description, nudge(-1), value, nudge(1), slider);
        tools.append(row);
      }
      card.append(tools);
    }
    cards.append(card);
  });
  renderFoundry();
}

campaignSelect.onchange = async () => { state.campaign = campaignSelect.value; await saveState(); render(); };
$('#manageCampaigns').onclick = () => { renderManager(); manager.showModal(); };
$('#newCampaign').onclick = () => beginEdit({ id: '', label: '', title: '', channelId: '', people: [{ id: 'gm', name: 'Game Master', role: 'GM', image: 'assets/portrait-placeholder.svg', discordId: '' }] });
$('#cancelEdit').onclick = () => { editor.hidden = true; editingId = null; renderManager(); };
$('#addPerson').onclick = async () => { addPersonRow({ name: '', role: 'Player Character', image: 'assets/portrait-placeholder.svg', discordId: '' }); await refreshPortraitOptions(); };
$('#saveCampaign').onclick = async () => {
  const label = $('#campaignLabel').value.trim();
  if (!label) return $('#campaignLabel').focus();
  const people = [...peopleEditor.querySelectorAll('.person-row')].map(row => {
    const [name, role] = [...row.querySelectorAll('input')].map(input => input.value.trim());
    const foundryActorUuid = row.querySelector('.foundry-actor').value.trim();
    const image = row.querySelector('.portrait-select').value;
    const discordId = row.querySelector('.discord-select').value;
    const id = row.dataset.id || slug(name) || 'participant';
    return { id, name, role, image, discordId, foundryActorUuid };
  }).filter(person => person.name);
  if (!people.length) return alert('Add at least one participant.');
  const campaign = { absentDisplay:normalizeAbsentDisplay($('#absentDisplay').value), foundryEnabled:$('#foundryEnabled').checked, foundryHealth:$('#foundryHealth').checked, foundryTurn:$('#foundryTurn').checked, foundryNpcTurn:$('#foundryNpcTurn').checked, npcArtwork:$('#npcArtwork').value, npcPortraitSize:Math.min(160,Math.max(40,Number($('#npcPortraitSize').value)||80)), npcPortraitZoom:Math.min(250,Math.max(50,Number($('#npcPortraitZoom').value)||150)), id: editingId || slug(label), label, title: $('#campaignTitle').value.trim(), channelId: $('#channelId').value.trim(), people };
  if (!campaign.id) campaign.id = `campaign-${Date.now()}`;
  if (!editingId && config.campaigns.some(item => item.id === campaign.id)) campaign.id = `${campaign.id}-${Date.now().toString(36)}`;
  if (config.campaigns.some(item => item.id !== editingId && item.id === campaign.id)) return alert('A campaign with that name already exists.');
  try {
    const uniqueIds = new Set();
    people.forEach((person, index) => {
      if (uniqueIds.has(person.id)) person.id = `${person.id}-${index + 1}`;
      uniqueIds.add(person.id);
    });
    config.campaigns = editingId ? config.campaigns.map(item => item.id === editingId ? campaign : item) : [...config.campaigns, campaign];
    state.campaign = campaign.id;
    const session = currentSession(campaign.id);
    for (const personId of Object.keys(session.crops)) if (!people.some(person => person.id === personId)) delete session.crops[personId];
    for (const personId of Object.keys(session.absent)) if (!people.some(person => person.id === personId)) delete session.absent[personId];
    await saveConfig();
    editor.hidden = true; editingId = null; manager.close(); setNotice('Campaign saved.'); render();
  } catch (error) { alert(`Could not save campaign: ${error.message}`); }
};
$('#deleteCampaign').onclick = async () => {
  const campaign = config.campaigns.find(item => item.id === editingId);
  if (!campaign || !confirm(`Remove “${campaign.label}” and its saved portrait settings?`)) return;
  config.campaigns = config.campaigns.filter(item => item.id !== editingId);
  delete state.sessions[editingId];
  state.campaign = config.campaigns[0]?.id || '';
  try { await saveConfig(); editor.hidden = true; editingId = null; manager.close(); render(); }
  catch (error) { alert(`Could not remove campaign: ${error.message}`); }
};
$('#loadDiscordUsers').onclick = async () => {
  try {
    const response = await fetch('/api/discord/users', { cache: 'no-store' });
    discordUsers = await response.json();
    if (!discordUsers.length) setNotice('No Discord users are available yet. Start an automatic Discord bridge and make sure it is connected to this campaign’s voice channel, then try again.');
    else setNotice(`Loaded ${discordUsers.length} Discord voice channel member${discordUsers.length === 1 ? '' : 's'}.`);
    for (const row of peopleEditor.querySelectorAll('.person-row')) {
      const select = row.querySelector('.discord-select');
      const selected = select.value;
      fillDiscordOptions(select, selected);
    }
  } catch (error) { setNotice(`Could not load Discord users: ${error.message}`); }
};

function slug(value) { return value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''); }
function renderManager() {
  const list = $('#managerList'); list.replaceChildren();
  if (!config.campaigns.length) { const empty=document.createElement('p'); empty.className='manager-empty'; empty.textContent='No campaigns yet. Add one to get started.'; list.append(empty); }
  for (const campaign of config.campaigns) {
    const row=document.createElement('div'); row.className='campaign-row';
    const label=document.createElement('strong'); label.textContent=`${campaign.label} · ${campaign.people.length} participant${campaign.people.length===1?'':'s'}`;
    const edit=document.createElement('button'); edit.className='button secondary'; edit.type='button'; edit.textContent='Edit'; edit.onclick=()=>beginEdit(campaign);
    row.append(label,edit); list.append(row);
  }
}
async function beginEdit(campaign) {
  editingId = campaign.id || null;
  $('#formHeading').textContent = editingId ? 'Edit campaign' : 'Add campaign';
  $('#campaignLabel').value = campaign.label || '';
  $('#campaignTitle').value = campaign.title || '';
  $('#absentDisplay').value=normalizeAbsentDisplay(campaign.absentDisplay);
  $('#channelId').value = campaign.channelId || '';
  $('#foundryEnabled').checked=campaign.foundryEnabled===true;
  $('#foundryHealth').checked=campaign.foundryHealth!==false;
  $('#foundryTurn').checked=campaign.foundryTurn!==false;
   $('#foundryNpcTurn').checked=campaign.foundryNpcTurn===true;
   $('#npcArtwork').value=campaign.npcArtwork??'token';
   $('#npcPortraitSize').value=campaign.npcPortraitSize??80;
   $('#npcPortraitZoom').value=campaign.npcPortraitZoom??150;
  updateAssetHint();
  $('#deleteCampaign').hidden = !editingId;
  peopleEditor.replaceChildren();
  (campaign.people || []).forEach(person => addPersonRow(person));
  editor.hidden = false;
  await refreshPortraitOptions();
  $('#campaignLabel').focus();
}
function addPersonRow(person) {
  const row=document.createElement('div'); row.className='person-row'; row.dataset.id=person.id || '';
  const fields=[['Name',person.name||'','Participant name'],['Role',person.role||'','Optional label']];
  fields.forEach(([label,value,placeholder])=>{const wrap=document.createElement('label');wrap.textContent=label;const input=document.createElement('input');input.value=value;input.placeholder=placeholder;wrap.append(input);row.append(wrap)});
  const portraitWrap=document.createElement('label');portraitWrap.textContent='Portrait';
  const portraitSelect=document.createElement('select');portraitSelect.className='portrait-select';portraitSelect.dataset.selected=person.image||'assets/portrait-placeholder.svg';
  portraitSelect.addEventListener('change',()=>{portraitSelect.dataset.selected=portraitSelect.value;});
  portraitWrap.append(portraitSelect);row.append(portraitWrap);
  const discordWrap=document.createElement('label');discordWrap.textContent='Discord speaker';
  const discordSelect=document.createElement('select');discordSelect.className='discord-select';
  fillDiscordOptions(discordSelect, person.discordId || '');
  discordWrap.append(discordSelect);row.append(discordWrap);
  const actorWrap=document.createElement('label');actorWrap.textContent='Foundry actor UUID';const actorInput=document.createElement('input');actorInput.className='foundry-actor';actorInput.value=person.foundryActorUuid||'';actorInput.placeholder='Actor.abc123 (optional)';actorInput.setAttribute('list','foundryActors');actorWrap.append(actorInput);row.append(actorWrap);
  const remove=document.createElement('button');remove.type='button';remove.className='button danger remove-person';remove.textContent='Remove';remove.onclick=()=>row.remove();row.append(remove);peopleEditor.append(row);
}
function editorCampaignId() { return editingId || slug($('#campaignLabel').value.trim()); }
function updateAssetHint() {
  const campaignId=editorCampaignId();
  $('#assetHint').textContent=campaignId ? `Add portrait images to assets/${campaignId}/, then select them from each Portrait dropdown.` : 'Enter a campaign name to see where to put its portrait images.';
}
async function refreshPortraitOptions() {
  const campaignId=editorCampaignId();
  const sequence=++assetRefreshSequence;
  let assets=[];
  let unavailable=false;
  if (campaignId) {
    try {
      const response=await fetch(`/api/assets?campaign=${encodeURIComponent(campaignId)}`,{cache:'no-store'});
      if (!response.ok) throw new Error('Asset list request failed');
      assets=await response.json();
    } catch { unavailable=true; }
  }
  if (sequence!==assetRefreshSequence || campaignId!==editorCampaignId()) return;
  updateAssetHint();
  if (unavailable) $('#assetHint').textContent += ' Restart the controller with npm start to load this folder.';
  for (const row of peopleEditor.querySelectorAll('.person-row')) {
    const select=row.querySelector('.portrait-select');
    const selected=select.value || select.dataset.selected || 'assets/portrait-placeholder.svg';
    select.replaceChildren();
    const placeholder=document.createElement('option');placeholder.value='assets/portrait-placeholder.svg';placeholder.textContent='Default placeholder';select.append(placeholder);
    if (selected && selected!=='assets/portrait-placeholder.svg' && !assets.includes(selected)) {
      const existing=document.createElement('option');existing.value=selected;existing.textContent=`Saved image outside folder (${selected})`;select.append(existing);
    }
    for (const imagePath of assets) {
      const option=document.createElement('option');option.value=imagePath;option.textContent=imagePath.split('/').pop();select.append(option);
    }
    select.value=selected || 'assets/portrait-placeholder.svg';
  }
}
$('#campaignLabel').addEventListener('input', updateAssetHint);
$('#campaignLabel').addEventListener('change', refreshPortraitOptions);
function fillDiscordOptions(select, selectedId) {
  select.replaceChildren();
  const none=document.createElement('option');none.value='';none.textContent='Not assigned';select.append(none);
  if (selectedId && !discordUsers.some(user => user.id === selectedId)) {
    const current=document.createElement('option');current.value=selectedId;current.textContent=`Saved Discord ID ${selectedId}`;select.append(current);
  }
  for (const user of discordUsers) {
    const option=document.createElement('option');option.value=user.id;option.textContent=user.label;select.append(option);
  }
  select.value=selectedId || '';
}

function renderFoundry(){
 const campaign=activeCampaign();
 const status=$('#foundryStatus');
 if(status){const connected=foundryCampaign===campaign?.id&&foundryState?.available;status.textContent=!campaign?.foundryEnabled?'Foundry: disabled':connected?'Foundry: connected':'Foundry: waiting for GM bridge';status.dataset.connected=String(!!connected);}
 const data=campaign?.foundryEnabled&&foundryCampaign===campaign.id&&foundryState?.available?foundryState:null;
 const testMarker=$('#combatTestMarker');testMarker.hidden=!data?.simulated;
 const npc=data?.combat?.active&&campaign?.foundryNpcTurn===true?data.combat.npcTurn:null;
 const banner=$('#npcTurnBanner');banner.hidden=!npc;
 const image=$('#npcTurnImage'),art=$('#npcTurnArt'),source=npc?.image||'';
 banner.dataset.artworkKind=npc?.artworkKind==='actor'?'actor':'token';
 banner.style.setProperty('--npc-portrait-size',Math.min(160,Math.max(40,Number(campaign?.npcPortraitSize)||80))+'px');
 banner.style.setProperty('--npc-portrait-zoom',String(Math.min(250,Math.max(50,Number(campaign?.npcPortraitZoom)||150))/100));
 // Do not restart a load or unhide a failed image on each polling tick.
 if((image.dataset.source||'')!==source){
  image.dataset.source=source;art.hidden=true;
  image.onload=()=>{if(image.dataset.source===source&&source)art.hidden=false;};
  image.onerror=()=>{if(image.dataset.source===source)art.hidden=true;};
  if(source)image.src=source;else image.removeAttribute('src');
 }
 if(npc){banner.dataset.disposition=npc.disposition;$('#npcTurnLabel').textContent={enemy:'ENEMY TURN',ally:'ALLY TURN',neutral:'NPC TURN'}[npc.disposition];$('#npcTurnName').textContent=npc.name||'Unnamed combatant';}
 else{delete banner.dataset.disposition;$('#npcTurnLabel').textContent='';$('#npcTurnName').textContent='';}
 for(const card of cards.querySelectorAll('.portrait-card')){
  const person=campaign?.people.find(p=>p.id===card.dataset.personId);
  const matches=data?.characters.filter(c=>c.actorUuid===person?.foundryActorUuid)||[];
  const actor=matches.find(c=>c.activeTurn)||matches.find(c=>c.inCombat)||matches[0];
  const combat=data?.combat.active&&actor?.inCombat&&!card.classList.contains('absent');
  const turn=card.querySelector('.foundry-turn'),hp=card.querySelector('.foundry-health');
  turn.hidden=!(combat&&actor.activeTurn&&campaign.foundryTurn!==false);
  hp.hidden=!(combat&&actor.health&&campaign.foundryHealth!==false);
  if(!hp.hidden){
   const h=actor.health;hp.querySelector('.foundry-health-fill').style.width=Math.min(100,100*h.value/h.max)+'%';
   hp.querySelector('.foundry-health-temp').style.width=Math.min(100,100*(h.temp||0)/h.max)+'%';
   hp.title=h.value+'/'+h.max+' HP'+(h.temp?' + '+h.temp+' temporary HP':'');
  }
 }
}
async function refreshFoundry(){
 const campaign=activeCampaign();
 if(!campaign?.foundryEnabled){foundryState=null;renderFoundry();return;}
 if(foundryRequest)return;foundryRequest=true;
 try{const response=await fetch('/api/foundry?campaign='+encodeURIComponent(campaign.id)+'&portrait=1',{cache:'no-store'});if(!response.ok)throw Error('Unavailable');const next=await response.json();if(activeCampaign()?.id===campaign.id){foundryCampaign=campaign.id;foundryState=next;renderFoundry();}}catch{foundryState=null;renderFoundry();}finally{foundryRequest=false;}
}
$('#foundryPair').onclick=async()=>{
 try{const response=await fetch('/api/foundry/pair');if(!response.ok)throw Error('Pairing unavailable');const data=await response.json();$('#pairCampaign').value=data.campaign;$('#pairKey').value=data.key;$('#pairDialog').showModal();}catch(e){setNotice(e.message);}
};
$('#rotatePair').onclick=async()=>{if(!confirm('Revoke all saved Foundry bridge credentials? Each campaign will need to be paired again.'))return;const response=await fetch('/api/foundry/pair',{method:'POST'});if(response.ok){$('#pairDialog').close();$('#foundryPair').click();}};
$('#loadFoundryActors').onclick=async()=>{
 try{const response=await fetch('/api/foundry?campaign='+encodeURIComponent(editingId||state.campaign));const data=await response.json();const list=$('#foundryActors');list.replaceChildren();for(const actor of data.characters||[]){const option=document.createElement('option');option.value=actor.actorUuid;option.label=actor.name;list.append(option);}setNotice(data.characters?.length?'Foundry actors loaded. Select a UUID in each participant row.':'No Foundry actor data. Connect the GM bridge first.');}catch(e){setNotice(e.message);}
};
loadAll().then(() => {
  void refreshFoundry();setInterval(refreshFoundry,600);

  if (params.has('overlay')) campaignSelect.hidden = true;
  setInterval(async () => {
    if (statePollInFlight || (!params.has('overlay') && (manager.open || saveTimer !== null || pendingStateSaves))) return;
    statePollInFlight = true;
    const revision = stateRevision;
    try {
      const response = await fetch('/api/state', { cache: 'no-store' });
      if (!response.ok) return;
      const next = await response.json();
      if (revision !== stateRevision) return;
      if (!params.has('overlay')) {
        // Rendering initializes missing crops locally; normalize the fetched
        // defaults too so an untouched portrait does not force constant re-renders.
        const campaign = activeCampaign();
        if (campaign && next.campaign === campaign.id) {
          next.sessions ||= {};
          const session = next.sessions[campaign.id] ||= { active: null, absent: {}, crops: {} };
          session.absent ||= {};
          session.crops ||= {};
          for (const person of campaign.people) session.crops[person.id] ||= defaultCrop(person);
        }
        // Keep control nodes intact during voice updates and preserve local edits
        // until the server has acknowledged the latest crop save.
        const editingCrop = document.activeElement?.matches('.crop-value');
        const pending = saveTimer !== null || pendingStateSaves > 0;
        if (pending || (next.campaign === state.campaign && editingCrop) ||
            stateWithoutSpeakers(next) === stateWithoutSpeakers(state)) {
          applySpeakerState(next);
          return;
        }
      }
      if (JSON.stringify(next) !== JSON.stringify(state)) { state = next; render(); }
    } catch {} finally { statePollInFlight = false; }
  }, 600);
}).catch(error => setNotice(error.message));

const obsRoles={standby:"Starting Soon — Standby",intro:"Starting Soon",gameplay:"Gameplay",break:"Break",technical:"Technical Difficulties",ending:"Ending",artwork:"Artwork",cinematic:"Cinematic"};
let obsEditingCampaign=null,obsPoll=null,obsRevision=0,obsSaving=false,obsPolling=false;
async function obsFetch(path,body){
 const response=await fetch('/api/obs/'+path,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 if(!response.ok)throw Error(await response.text());return response.status===204?null:response.json();
}
async function loadOBS({connection=false,preserve=false}={}){
 const revision=++obsRevision,campaign=obsEditingCampaign;
 const d=await obsFetch('config'),s=d.status;
 if(revision!==obsRevision||campaign!==obsEditingCampaign)return;
 if(connection){$('#obsEnabled').checked=d.enabled;$('#obsPort').value=d.port;$('#obsPassword').value='';$('#obsClearPassword').checked=false;}
 $('#obsConnectionStatus').textContent=s.connected?'Connected — '+s.scene+' · '+(s.streaming?'LIVE':'Not streaming')+' · '+(s.recording?'REC':'Not recording'):d.enabled?'Waiting for OBS — '+(s.error||'connecting'):'OBS integration disabled';
 const list=$('#obsMappings'),current=d.campaigns[campaign]||{};
 const quote=x=>"'"+String(x).replaceAll("'","''")+"'";
 for(const [id,endpoint,extra] of [['obsCueCountdown','intro-countdown',{remainingMs:120000}],['obsCueComplete','intro-complete',{}]]){
  const field=$('#'+id);if(!field)continue;
  field.value=current.intro&&d.cueKey?'Invoke-RestMethod -Method Post -Uri '+quote(location.origin+'/api/obs/cue/'+endpoint)+' -Headers @{Authorization='+quote('Bearer '+d.cueKey)+'} -ContentType application/json -Body '+quote(JSON.stringify({campaign,scene:current.intro,...extra})):'Save an intro scene mapping first.';
 }
 const draft=preserve?Object.fromEntries([...list.querySelectorAll('select')].map(x=>[x.dataset.role,x.value])):current;
 const signature=JSON.stringify([s.scenes,current,campaign]);
 if(!preserve||list.dataset.signature!==signature){
  list.replaceChildren();list.dataset.signature=signature;
  for(const [role,label] of Object.entries(obsRoles)){
   const row=document.createElement('label');row.textContent=label;const select=document.createElement('select');select.dataset.role=role;
   const selected=draft[role]??current[role]??'';
   for(const scene of ['',...new Set([...(s.scenes||[]),...(selected?[selected]:[])])]){const opt=document.createElement('option');opt.value=scene;opt.textContent=scene||'Not mapped';select.append(opt);}
   select.value=selected;row.append(select);list.append(row);
  }
 }
 $('#obsSaveMappings').disabled=obsSaving||!s.connected||!campaign;
}
function startOBSPoll(){
 clearInterval(obsPoll);
 obsPoll=setInterval(()=>{if($('#obsDialog').open&&!obsSaving&&!obsPolling){obsPolling=true;void loadOBS({preserve:true}).catch(e=>{if($('#obsDialog').open&&!obsSaving){$('#obsConnectionStatus').textContent=e.message;$('#obsSaveMappings').disabled=true;}}).finally(()=>{obsPolling=false;});}},1500);
}
$('#obsDialog').addEventListener('close',()=>{clearInterval(obsPoll);obsPoll=null;obsRevision++;$('#obsPassword').value='';});
$('#obsSetup').onclick=async()=>{try{const campaign=activeCampaign();obsEditingCampaign=campaign?.id||null;$('#obsCampaignLabel').textContent=campaign?.label||'No campaign';await loadOBS({connection:true});$('#obsDialog').showModal();startOBSPoll();}catch(e){setNotice(e.message);}};
$('#obsSave').onclick=async()=>{if(obsSaving)return;obsSaving=true;obsRevision++;try{await obsFetch('config',{enabled:$('#obsEnabled').checked,port:Number($('#obsPort').value),password:$('#obsPassword').value,clearPassword:$('#obsClearPassword').checked});await loadOBS({connection:true,preserve:true});}catch(e){$('#obsConnectionStatus').textContent=e.message;}finally{obsSaving=false;}};
$('#obsRefresh').onclick=async()=>{if(obsSaving)return;try{await loadOBS({preserve:true});}catch(e){$('#obsConnectionStatus').textContent=e.message;}};
$('#obsSaveMappings').onclick=async()=>{if(obsSaving)return;obsSaving=true;obsRevision++;try{await obsFetch('mapping',{campaign:obsEditingCampaign,mappings:Object.fromEntries([...$('#obsMappings').querySelectorAll('select')].map(s=>[s.dataset.role,s.value]))});await loadOBS();$('#obsConnectionStatus').textContent='Scene mappings saved';}catch(e){$('#obsConnectionStatus').textContent=e.message;}finally{obsSaving=false;}};

if(!params.has('overlay')){
 const dialog=$('#voiceDialog'),status=$('#voiceTestStatus'),people=$('#voiceTestPeople');
 let testCampaign=null,poll=null,busy=false;
 async function call(action,extra={}){const r=await fetch('/api/voice-simulator',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({campaign:testCampaign,action,...extra})});if(!r.ok)throw Error(await r.text());}
 async function refreshTest(){
  if(!dialog.open||busy)return;
  try{const r=await fetch('/api/voice-simulator',{cache:'no-store'});if(!r.ok)throw Error(await r.text());const v=await r.json();if(v.campaign!==testCampaign){status.textContent='Simulator stopped. Close and reopen to restart.';people.replaceChildren();return;}
   status.textContent=v.running?'Running '+v.running:'Manual mode';
   for(const b of people.children){const raw=v.raw.includes(b.dataset.person),lit=v.active.includes(b.dataset.person);b.dataset.raw=String(raw);b.textContent=b.dataset.name+' — '+(raw?'Speaking':lit?'Releasing':'Silent');b.setAttribute('aria-pressed',String(raw));b.style.borderColor=lit?'#e1bd72':'';b.disabled=!!v.running;}
  }catch(e){status.textContent=e.message;}
 }
 async function perform(fn){if(busy)return;busy=true;try{await fn();}catch(e){status.textContent=e.message;}finally{busy=false;await refreshTest();}}
 $('#voiceTest').onclick=()=>perform(async()=>{const c=activeCampaign();if(!c)throw Error('Select a campaign');testCampaign=c.id;await call('start');people.replaceChildren();for(const p of c.people.filter(p=>!currentSession(c.id).absent[p.id])){const b=document.createElement('button');b.dataset.person=p.id;b.dataset.name=p.name;b.dataset.raw='false';b.textContent=p.name;b.onclick=()=>perform(()=>call('speech',{person:p.id,speaking:b.dataset.raw!=='true'}));people.append(b);}dialog.show();poll=setInterval(refreshTest,250);});
 for(const b of dialog.querySelectorAll('[data-voice-scenario]'))b.onclick=()=>perform(()=>call('scenario',{name:b.dataset.voiceScenario}));
 $('#voiceTestReset').onclick=()=>perform(()=>call('start'));
 async function close(){await perform(async()=>{await call('stop');clearInterval(poll);dialog.close();testCampaign=null;});}
 $('#voiceTestClose').onclick=close;dialog.addEventListener('cancel',e=>{e.preventDefault();void close();});
 window.addEventListener('pagehide',()=>{if(dialog.open)navigator.sendBeacon('/api/voice-simulator',new Blob([JSON.stringify({action:'stop'})],{type:'application/json'}));});
}

if(!params.has('overlay')){
 const dialog=$('#combatTestDialog'),status=$('#combatTestStatus'),player=$('#combatTestPlayer');
 const scenarios={cycle:['player','enemy','enemy2','ally','neutral','hidden','missing','broken','player','end'],consecutive:['player','enemy','enemy2','player','end'],privacy:['enemy','hidden','player','end'],artwork:['enemy','missing','broken','enemy2','end']};
 let campaign=null,heartbeat=null,sequence=0,busy=false;
 async function command(action,extra={}){const r=await fetch('/api/combat-simulator',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,campaign,...extra})});if(!r.ok)throw Error(await r.text());}
 async function step(name){await command('step',{step:name,player:player.value});status.textContent='Current test: '+name;}
 function halt(){sequence++;}
 async function close(){halt();clearInterval(heartbeat);try{await command('stop');}catch(e){setNotice(e.message);}finally{dialog.close();campaign=null;void refreshFoundry();}}
 $('#combatTest').onclick=async()=>{if(busy||dialog.open)return;busy=true;try{const c=activeCampaign();if(!c)throw Error('Select a campaign');campaign=c.id;await command('start');const response=await fetch('/api/combat-simulator');if(!response.ok)throw Error(await response.text());const s=await response.json();player.replaceChildren();for(const p of s.roster){const o=document.createElement('option');o.value=p.actorUuid;o.textContent=p.name;player.append(o);}status.textContent=s.roster.length?'Choose a test or scenario.':'No mapped player characters; NPC-only tests remain available.';dialog.show();heartbeat=setInterval(async()=>{try{await command('heartbeat');}catch(e){status.textContent=e.message;halt();clearInterval(heartbeat);}},4000);}catch(e){setNotice(e.message);}finally{busy=false;}};
 for(const b of dialog.querySelectorAll('[data-combat-step]'))b.onclick=async()=>{halt();try{await step(b.dataset.combatStep);}catch(e){status.textContent=e.message;}};
 for(const b of dialog.querySelectorAll('[data-combat-scenario]'))b.onclick=async()=>{halt();const id=sequence;try{for(const name of scenarios[b.dataset.combatScenario]){if(id!==sequence||!dialog.open)return;if(name==='player'&&!player.value)continue;await step(name);await new Promise(resolve=>setTimeout(resolve,2200));}if(id===sequence)status.textContent='Scenario complete';}catch(e){status.textContent=e.message;}};
 $('#combatTestClose').onclick=close;dialog.addEventListener('cancel',e=>{e.preventDefault();void close();});
}
