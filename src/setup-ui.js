'use strict';
import {ScopeDraft} from '/scope-draft.js';
const $=id=>document.getElementById(id);
const token=location.hash.slice(1);
let state=null,busy=false,closed=false;
const draft=new ScopeDraft();
const collapsed=new Set();
const messages={status:'Checking local setup...','restart-auth':'Restarting sign-in...',initialize:'Creating an encrypted local profile...',email:'Authenticating email...','send-code':'Sending an email code...','verify-code':'Verifying...',password:'Signing in and initializing the account...',sync:'Synchronizing with the official service. Please wait...',scope:'Saving access scope...',close:'Closing setup...'};
function message(text,error=false){$('message').textContent=text;$('message').classList.toggle('error',error);}
function lock(value){busy=value;document.querySelectorAll('button,input').forEach(el=>el.disabled=value);if(!value){filter();count();$('scope-panel').querySelectorAll('input').forEach(el=>el.disabled=!state?.ready);}}
function selected(){return [...document.querySelectorAll('.notebook input:checked')];}
function count(){
 const inputs=selected();
 if(state?.ready)draft.capture({notebookIds:inputs.map(el=>el.value).filter(id=>id!=='__unfiled__'),allowUnfiled:inputs.some(el=>el.value==='__unfiled__'),allowNotebookManagement:$('manage-notebooks').checked});
 $('scope-count').textContent=`Selected: ${inputs.length}`;
 $('scope-nav').textContent=state?.ready?`${state.selectedIds.length+(state.allowUnfiled?1:0)} authorized${draft.dirty?' · Unsaved changes':''}`:'Sign-in required';
 $('save').disabled=busy||!state?.ready||!state?.syncedThisSession||draft.conflict||draft.empty;
 $('save-hint').textContent=draft.conflict?'Resolve the access scope change before reviewing and saving.':draft.empty?'Select at least one notebook or unfiled notes.':state?.syncedThisSession?'Review and save your selection. Access is never expanded automatically.':'Sync, then review and save your selection.';
 $('scope-draft').hidden=!state?.ready||(!draft.dirty&&!draft.conflict);
 if(!draft.dirty&&!draft.conflict)$('close-warning').hidden=true;
 $('keep-draft').hidden=!draft.conflict;
 const detail=draft.conflict?`The saved scope changed in another window. Your selection is kept here; review it before continuing. Saved notebooks: ${draft.latest.notebookIds.length}; unfiled: ${draft.latest.allowUnfiled?'on':'off'}; notebook management: ${draft.latest.allowNotebookManagement?'on':'off'}.`:(draft.removed?`Unavailable notebooks removed from your selection: ${draft.removed}. `:'')+'Your selection is not saved. Status checks and synchronization keep it. The draft exists only on this page.';
 if($('draft-detail').textContent!==detail)$('draft-detail').textContent=detail;
}
function renderScope(){
 const value=draft.selection;$('manage-notebooks').checked=value.allowNotebookManagement;$('notebooks').replaceChildren();
 if(state.ready){row('Unfiled','__unfiled__',value.allowUnfiled,true);for(const n of state.notebooks)row(n.title,n.id,value.notebookIds.includes(n.id),false,n);}
 count();filter();
}
function filter(){
 const term=$('filter').value.toLocaleLowerCase(), rows=[...document.querySelectorAll('.notebook')], byId=new Map(rows.map(r=>[r.dataset.id,r])), visible=new Set();
 for(const r of rows){if(!term||r.dataset.name.includes(term)){visible.add(r.dataset.id);let p=byId.get(r.dataset.parent);const seen=new Set();while(p&&!seen.has(p.dataset.id)){seen.add(p.dataset.id);visible.add(p.dataset.id);p=byId.get(p.dataset.parent);}}}
 let shown=0;
 for(const r of rows){let hidden=!visible.has(r.dataset.id);if(!term){let p=byId.get(r.dataset.parent);const seen=new Set();while(p&&!seen.has(p.dataset.id)){seen.add(p.dataset.id);if(collapsed.has(p.dataset.id))hidden=true;p=byId.get(p.dataset.parent);}}r.hidden=hidden;if(!hidden)shown++;const toggle=r.querySelector('.tree-toggle');if(toggle){toggle.disabled=busy||!!term;toggle.title=term?'Matching paths stay expanded while filtering. Clear the filter to collapse them.':'';toggle.setAttribute('aria-expanded',String(!!term||!collapsed.has(r.dataset.id)));toggle.setAttribute('aria-label',(!term&&collapsed.has(r.dataset.id)?'Expand ':'Collapse ')+r.dataset.title);}}
 $('bulk-hint').textContent=term?'Applies only to matching names or paths; non-matching ancestors are unchanged.':'Applies to the full scope, including unfiled notes and collapsed children.';
 $('no-matches').hidden=shown>0;
}
function row(name,value,checked,unfiled=false,branch=null){
 const item=document.createElement('div');item.className='notebook'+(unfiled?' unfiled':'');item.dataset.id=value;item.dataset.title=name;item.dataset.parent=branch?.parentId||'';item.dataset.name=(branch?.path?.map(p=>p.title).join(' / ')||name).toLocaleLowerCase();item.style.paddingInlineStart=(8+Math.min(branch?.depth||0,8)*20)+'px';
 if(branch?.childCount){const toggle=document.createElement('button');toggle.type='button';toggle.className='tree-toggle';toggle.setAttribute('aria-label','Collapse '+name);toggle.setAttribute('aria-expanded',String(!collapsed.has(value)));const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 16 16');icon.setAttribute('aria-hidden','true');const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M4 6l4 4 4-4');icon.append(path);toggle.append(icon);toggle.onclick=()=>{if(collapsed.has(value))collapsed.delete(value);else collapsed.add(value);filter();};item.append(toggle);}else{const spacer=document.createElement('span');spacer.className='tree-spacer';item.append(spacer);}
 const label=document.createElement('label');const input=document.createElement('input');input.type='checkbox';input.value=value;input.checked=checked;input.addEventListener('change',count);const text=document.createElement('span');text.textContent=name;
 if(unfiled){const small=document.createElement('small');small.textContent='Includes future ordinary synced unfiled notes. Off by default.';text.append(small);}else if(branch?.depth){const small=document.createElement('small');small.textContent=branch.path.map(p=>p.title).join(' / ');text.append(small);}
 label.append(input,text);item.append(label);$('notebooks').append(item);
}
function render(next,committed=false){
 state=next;const result=draft.refresh(state,{committed});
 for(const id of ['initialize-panel','email-form','mfa-form','password-form','ready-panel'])$(id).hidden=true;
 const panel={initialize:'initialize-panel',email:'email-form',mfa:'mfa-form',password:'password-form',ready:'ready-panel'}[state.phase];if(panel)$(panel).hidden=false;
 $('account-state').textContent=state.ready?'Session available':state.configured?'Sign-in required':'Not configured';$('account-nav').textContent=state.ready?'Signed in':state.configured?'Signing in':'Not configured';
 $('account-detail').textContent=state.ready?'The profile was unlocked through the system keyring. You do not need to enter account credentials again.':'An independent random key is kept in the system keyring. Start with an isolated test account.';
 $('sync-time').textContent=state.syncedThisSession?'Synchronization completed during this setup session.':state.lastSyncAt?'Scope last saved: '+new Date(state.lastSyncAt).toLocaleString('en'):'Synchronize first to load available notebooks.';
 $('restart-auth').hidden=!state.configured||state.ready;
 $('scope-panel').hidden=!state.ready;$('scope-empty').hidden=state.ready;renderScope();return result;
}
async function action(name,data={}){
 if(busy||closed)return;
 if(name==='sync'&&state){state={...state,syncedThisSession:false};$('sync-time').textContent='Synchronizing...';}
 message(messages[name]);lock(true);
 let authenticationReset=false,focusAfter=null;
 try{
  let res;
  try{res=await fetch('/api/'+name,{method:'POST',headers:{'Content-Type':'application/json','X-Setup-Token':token},body:JSON.stringify(data)});}
  catch{throw new Error('Cannot reach local setup. Check status again or reopen setup if it has closed. Saved access remains unchanged.');}
  let result;try{result=await res.json();}catch{throw new Error('The setup connection expired. Close this page and reopen local setup.');}
  if(!res.ok){
   if(result.recovery==='restart-authentication'&&state){
    authenticationReset=true;
    render({...state,ready:false,phase:'email',syncedThisSession:false,notebooks:[],selectedIds:[],allowUnfiled:false,allowNotebookManagement:false});
    $('email').value='';$('password').value='';$('code').value='';
   }
   throw new Error((result.error||'The request failed. Reopen local setup.')+(authenticationReset?' Unsaved selections were cleared. Saved access remains unchanged.':''));
  }
  if(name==='close'){closed=true;$('close-warning').hidden=true;document.body.classList.add('closed');message('Setup has closed. You can close this tab; the plugin will use the saved access scope.');return;}
  const refreshed=render(result,name==='scope');
  message(name==='scope'?'Access scope saved. The plugin will use it on its next call.':refreshed.cleared?'Sign-in state changed and unsaved selections were cleared. Review the scope after signing in again.':draft.conflict?'The saved access scope changed. Resolve the notice below before saving.':name==='sync'?'Synchronization completed. Review the access scope below, then save.':name==='send-code'?'Email code sent.':result.ready?'The local account session is ready.':name==='status'?'Status check completed.':'Step completed. Continue when ready.');
  if(name==='restart-auth'){$('email').value='';$('password').value='';$('code').value='';message('Sign-in restarted. Use the original account for this profile. Saved access remains unchanged.');focusAfter='email';}
  if(name==='email')$('email').value='';if(name==='verify-code')$('code').value='';if(name==='password')$('password').value='';
 }catch(e){if(name==='sync')$('sync-time').textContent=authenticationReset?'The sign-in session expired. Authenticate again before synchronizing.':'Synchronization did not complete. Your selection was kept; retry synchronization.';message(e.message||'The operation did not complete. Please retry.',true);$('message').focus();}
 finally{delete data.password;delete data.code;if(name==='password')$('password').value='';if(name==='verify-code')$('code').value='';if(!closed){lock(false);if(focusAfter)$(focusAfter).focus();}}
}
function bulkSelect(mode){
 if(busy||closed||!state?.ready)return;
 const term=$('filter').value.toLocaleLowerCase();let affected=0;
 document.querySelectorAll('.notebook').forEach(row=>{
  // Collapsing is presentation only. Filter matches, not ancestor context, define the batch.
  if(term&&!row.dataset.name.includes(term))return;
  const input=row.querySelector('input[type=checkbox]');
  input.checked=mode==='all'?true:mode==='none'?false:!input.checked;affected++;
 });
 count();message(`Selections updated: ${affected}. The access scope is not saved yet.`);
}
$('select-all').onclick=()=>bulkSelect('all');$('select-none').onclick=()=>bulkSelect('none');$('invert-selection').onclick=()=>bulkSelect('invert');
$('restart-auth').onclick=()=>action('restart-auth');
$('initialize').onclick=()=>action('initialize');$('status').onclick=()=>action('status');$('sync').onclick=()=>action('sync');$('close').onclick=()=>{if(draft.dirty||draft.conflict){$('close-warning').hidden=false;$('stay').focus();}else action('close');};$('filter').oninput=filter;
$('email-form').onsubmit=e=>{e.preventDefault();action('email',{email:$('email').value.trim()});};
$('mfa-form').onsubmit=e=>{e.preventDefault();action('verify-code',{method:document.querySelector('input[name=method]:checked').value,code:$('code').value});};
document.querySelectorAll('input[name=method]').forEach(el=>el.onchange=()=>{$('send-code').hidden=document.querySelector('input[name=method]:checked').value!=='email';});
$('send-code').onclick=()=>action('send-code');$('password-form').onsubmit=e=>{e.preventDefault();action('password',{password:$('password').value});};
$('save').onclick=()=>{const values=selected().map(el=>el.value);action('scope',{notebookIds:values.filter(v=>v!=='__unfiled__'),allowUnfiled:values.includes('__unfiled__'),allowNotebookManagement:$('manage-notebooks').checked,scopeRevision:draft.revision});};
document.querySelectorAll('nav a,.brand').forEach(link=>link.onclick=e=>{e.preventDefault();const target=link.classList.contains('brand')?'account':link.getAttribute('href').slice(1);$(target).scrollIntoView({block:'start'});});
if(!/^[a-f0-9]{64}$/.test(token)){message('This page is missing its local access token. Close it and reopen setup-local.sh from the installed plugin.',true);lock(true);}else action('status');

$('manage-notebooks').onchange=count;
$('reset-scope').onclick=()=>{draft.resolve(false);renderScope();message('The saved access scope was loaded.');};
$('keep-draft').onclick=()=>{draft.resolve(true);renderScope();message('Your selection was kept. Review it again; access changes only when you save.');};
$('stay').onclick=()=>{$('close-warning').hidden=true;$('close').focus();};
$('discard-close').onclick=()=>action('close');
window.addEventListener('beforeunload',event=>{if(!closed&&(draft.dirty||draft.conflict)){event.preventDefault();event.returnValue='';}});
