const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { Client, GatewayIntentBits } = require('discord.js');
const { joinVoiceChannel, entersState, VoiceConnectionStatus } = require('@discordjs/voice');
const { registerShutdown, leaveBotVoice } = require('./shutdown.cjs');

const privateConfigPath = path.join(__dirname, 'discord-bridge.config.json');
if (!fs.existsSync(privateConfigPath)) {
  console.error('Missing discord-bridge.config.json. Copy discord-bridge.config.example.json and add your bot token and server ID.');
  process.exit(1);
}
const privateConfig = JSON.parse(fs.readFileSync(privateConfigPath, 'utf8'));
if (!privateConfig.token || !privateConfig.guildId) {
  console.error('discord-bridge.config.json needs token and guildId.');
  process.exit(1);
}
const {createVoiceSpeakers}=require('./voice-speakers.cjs');
const timing=(v,fallback)=>Number.isFinite(Number(v))&&v!=null&&Number(v)>=0?Number(v):fallback;
const voice=createVoiceSpeakers({
  attackMs:timing(privateConfig.activationDelayMs,100),
  releaseMs:timing(privateConfig.releaseDelayMs,500),
  onChange:speakers=>{if(activeCampaign)publishSpeakers(activeCampaign,speakers);}
});
let campaignConfig = { campaigns: [] };
let activeCampaign = '';
let connection = null;
let currentChannelId = null;
let currentCampaignId = null;
let refreshing=false;
let desired=null, sending=false;
const unmapped=new Set();
const speakingUsers=new Map();
let client;
let stopping = false, refreshTimer;

function getJson(route) {
  return new Promise((resolve, reject) => http.get(`http://127.0.0.1:8766${route}`, response => {
    let body = ''; response.setEncoding('utf8'); response.on('data', part => body += part);
    response.on('end', () => { try { resolve(JSON.parse(body)); } catch { reject(new Error(`Invalid JSON from ${route}`)); } });
  }).on('error', reject));
}
// Serialize snapshots so an older HTTP request cannot overwrite a newer one.
function publishSpeakers(campaign,speakers){
  desired={campaign,speakers:[...speakers]};
  void flushSpeakers();
}
async function flushSpeakers(){
  if(sending||!desired)return;
  sending=true;
  const value=desired;
  try{
    const body=JSON.stringify(value);
    const status=await new Promise((resolve,reject)=>{
      const req=http.request({hostname:'127.0.0.1',port:8766,path:'/api/speaker',method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
      req.setTimeout(3000,()=>req.destroy(new Error('Controller request timed out')));
      req.on('error',reject);req.end(body);
    });
    if(status===204||status===409){if(desired===value)desired=null;}
    else throw Error('Controller returned HTTP '+status);
  }catch(error){console.error('Could not update speakers:',error.message);}
  finally{sending=false;if(desired&&desired!==value)void flushSpeakers();}
}
function resetVoice(){speakingUsers.clear();unmapped.clear();voice.reset();}
function campaignById(id) { return campaignConfig.campaigns.find(campaign => campaign.id === id); }
function personForUser(campaignId, discordId) {
  return campaignById(campaignId)?.people.find(person => String(person.discordId || '') === String(discordId));
}
function publishRoster(channel) {
  const users = [...(channel?.members?.values?.() || [])].map(member => ({
    id: String(member.id),
    label: `${member.displayName || member.user.globalName || member.user.username}${member.user.username && member.displayName !== member.user.username ? ` (@${member.user.username})` : ''} — ${member.id}`
  }));
  const body = JSON.stringify({ users });
  return new Promise(resolve => {
    const req = http.request({ hostname: '127.0.0.1', port: 8766, path: '/api/discord/users', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, response => {
      response.resume();
      if (response.statusCode === 204) console.log(`Published ${users.length} Discord channel member${users.length === 1 ? '' : 's'} to the controller.`);
      else console.error(`Could not publish Discord users: controller returned HTTP ${response.statusCode}.`);
      response.on('end', resolve);
    });
    req.setTimeout(1500, () => req.destroy(Error('Roster request timed out')));
    req.on('error', error => { console.error('Could not update the Discord user list:', error.message); resolve(); });
    req.end(body);
  });
}
async function refresh() {
  if(refreshing || stopping)return;
  refreshing=true;
  try {
    const [nextConfig, state] = await Promise.all([getJson('/api/config'), getJson('/api/state')]);
    if (stopping) return;
    campaignConfig = nextConfig;
    const nextCampaign = campaignById(state.campaign)?.id || campaignConfig.campaigns[0]?.id || '';
    if (nextCampaign !== activeCampaign) {
      resetVoice();
      activeCampaign = nextCampaign;
      resetVoice();
    }
    if(desired)void flushSpeakers();
    if (!client?.isReady() || !activeCampaign) return;
    const campaign = campaignById(activeCampaign);
    const channelId = campaign?.channelId;
    if (!channelId) {
      if (connection) { const old=connection;connection=null;currentChannelId=null;currentCampaignId=null;resetVoice();old.destroy(); }
      return;
    }
    if (connection && currentChannelId === channelId && currentCampaignId === activeCampaign) return;
    if(connection){const old=connection;connection=null;old.destroy();}
    resetVoice();
    connection = null; currentChannelId = null; currentCampaignId = null;
    const guild = await client.guilds.fetch(privateConfig.guildId);
    if (stopping) return;
    const channel = await guild.channels.fetch(channelId);
    if (stopping) return;
    if (!channel?.isVoiceBased()) throw new Error(`The channel configured for “${campaign.label}” is not a voice channel.`);
    publishRoster(channel);
    connection = joinVoiceChannel({ channelId: channel.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator, selfDeaf: false, selfMute: true });
    currentChannelId = channel.id;
    currentCampaignId = activeCampaign;
    const joined=connection;
    const connectionCampaignId=currentCampaignId;
    const valid=()=>!stopping&&connection===joined&&activeCampaign===connectionCampaignId;
    joined.receiver.speaking.on('start',userId=>{
      if(!valid())return;
      const person=personForUser(connectionCampaignId,userId);
      if(!person){if(!unmapped.has(userId)){unmapped.add(userId);console.warn('Unmapped speaking Discord user:',String(userId));}return;}
      speakingUsers.set(String(userId),person.id);
      voice.change(person.id,true);
    });
    joined.receiver.speaking.on('end',userId=>{
      if(!valid())return;
      const id=speakingUsers.get(String(userId));
      speakingUsers.delete(String(userId));
      if(id&&![...speakingUsers.values()].includes(id))voice.change(id,false);
    });
    joined.on(VoiceConnectionStatus.Ready,()=>{
      if(!valid())return;
      console.log(`Listening in ${channel.name} for ${campaign.label}.`);
      publishRoster(channel);
    });
    joined.on('error',error=>console.error('Discord voice error:',error.message));
    joined.on(VoiceConnectionStatus.Disconnected,async()=>{
      if(!valid())return;
      resetVoice();
      try{await Promise.race([entersState(joined,VoiceConnectionStatus.Signalling,5000),entersState(joined,VoiceConnectionStatus.Connecting,5000)]);}
      catch{if(connection===joined){connection=null;currentChannelId=null;currentCampaignId=null;joined.destroy();}}
    });
    joined.on(VoiceConnectionStatus.Destroyed,()=>{
      if(connection===joined){connection=null;currentChannelId=null;currentCampaignId=null;resetVoice();}
    });
  } catch (error) {
    if (!stopping) console.error('Could not update Discord voice connection:', error.message);
  } finally {refreshing=false;}
}

client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
client.on('voiceStateUpdate', (oldState, newState) => {
  if (stopping) return;
  if (newState.channelId === currentChannelId) publishRoster(newState.channel);
  else if (oldState.channelId === currentChannelId) {
    publishRoster(oldState.channel);
    const id=speakingUsers.get(String(oldState.id));speakingUsers.delete(String(oldState.id));
    if(id&&![...speakingUsers.values()].includes(id))voice.change(id,false);
  }
});
client.once('clientReady', async () => {
  if (stopping) return;
  console.log(`Logged in as ${client.user.tag}`);
  await refresh();
  if (!stopping) refreshTimer = setInterval(refresh, 1000);
});
client.on('error', error => console.error('Discord client error:', error));
registerShutdown(async () => {
  stopping = true;
  clearInterval(refreshTimer);
  const old = connection;
  connection = null; currentChannelId = null; currentCampaignId = null;
  resetVoice();
  const rosterClear = publishRoster(null);
  // Leave immediately, while the Discord gateway can still send the update.
  try {
    const result = await leaveBotVoice(client, old, privateConfig.guildId);
    if (result === 'confirmed') console.log('Discord bot left the voice channel.');
    else if (result === 'unconfirmed') console.warn('Discord did not confirm voice departure before timeout.');
  } catch (error) {
    console.warn('Could not confirm Discord voice departure:', error.message);
  }
  // Give the final empty speaker snapshot time to reach the local controller.
  const deadline = Date.now() + 3000;
  while (sending && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  await rosterClear;
  try { await client.destroy(); } catch (error) { console.warn('Discord logout failed:', error.message); }
  process.exit(0);
});
client.login(privateConfig.token).catch(error => {
  if (!stopping) { console.error('Discord login failed:', error.message); process.exit(1); }
});
