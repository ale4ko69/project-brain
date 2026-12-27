import { createConnection } from './connection.mjs';
const $ = id=>document.getElementById(id);
let connection=null,busy=false;
function status(text){$('status').textContent=text;}
function loading(value){busy=value;for(const id of ['connect','search','disconnect']) $(id).disabled=value;for(const b of $('matches').querySelectorAll('button')) b.disabled=value;}
function clearEvidence(){$('matches').replaceChildren();$('page').textContent='';$('page').hidden=true;}
$('connect-form').addEventListener('submit', async event=>{
  event.preventDefault();if(busy)return;
  let candidate;
  try {
    candidate=createConnection({endpoint:$('endpoint').value,credential:$('credential').value,permissions:chrome.permissions,allowInsecureLoopback:$('loopback').checked});
    $('credential').value=''; loading(true);status('Requesting explicit host access…');
    await candidate.connect();connection=candidate;$('connection').hidden=true;$('knowledge').hidden=false;status('Connected. Enter an authorized source slug.');
  } catch { status('Could not connect. Check the API endpoint, host permission and credential.'); }
  finally {$('credential').value='';loading(false);}
});
$('search-form').addEventListener('submit', async event=>{
  event.preventDefault();if(busy||!connection)return;
  clearEvidence();loading(true);status('Searching indexed evidence…');
  try {
    const result=await connection.search($('source').value,$('query').value);
    for(const match of result.matches){
      const article=document.createElement('article');article.className='match';
      const title=document.createElement('h3');title.textContent=match.title;
      const excerpt=document.createElement('p');excerpt.textContent=match.excerpt;
      const citation=document.createElement('p');citation.textContent=`${match.path}\n${match.revision}`;
      const button=document.createElement('button');button.type='button';button.textContent='Read indexed page';
      button.addEventListener('click',async()=>{
        if(busy||!connection)return;loading(true);$('page').textContent='';$('page').hidden=true;status('Reading indexed page…');
        try {const page=await connection.page(match.path);$('page').textContent=page.text;$('page').hidden=false;status(page.truncated?'Indexed page excerpt (truncated).':'Indexed page loaded.');}
        catch {status('Page unavailable or access was denied. Search again for a current citation.');}
        finally{loading(false);}
      });article.append(title,excerpt,citation,button);$('matches').append(article);
    }
    status(result.matches.length?`${result.matches.length} indexed match(es).`:'No indexed matches.');
  } catch {status('Search unavailable or access was denied.');}
  finally{loading(false);}
});
$('disconnect').addEventListener('click',async()=>{
  if(busy||!connection)return;loading(true);
  const removed=await connection.disconnect();connection=null;clearEvidence();$('source').value='';$('query').value='';$('endpoint').value='';$('credential').value='';$('loopback').checked=false;$('knowledge').hidden=true;$('connection').hidden=false;loading(false);
  status(removed?'Disconnected; host access removed.':'Disconnected. Review any remaining host permissions in Chrome settings.');
});
