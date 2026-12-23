import {assertSummaryNarrativeContinuation} from '../../domain/summary/data.js';
import {effectiveBatchRanges} from '../../domain/summary/source-positions.js';
import {captureSingleCharacterCard} from './character-card.js';
import {hasNarrativeEntries,recordNarrativeManual} from '../../domain/narrative/rollback.js';
import {compactNarrativePool, resolveNarrativeSource, importNarrativeSource, importNarrativeProgress, semanticProgress, semanticLatest} from '../../domain/narrative/source-pool.js';
import {createBackgroundTaskManager} from '../../shared/runtime/background-tasks.js';
import {sameTarget} from '../../domain/memory/repository.js';
import {diagnosticFingerprint} from '../../domain/memory/diagnostics.js';
import {sourceFingerprint,durableSourceMessages,storedSourceMessages} from '../../domain/summary/source.js';
import {matchesStoredNarrativeSource,narrativeMemoryRows} from '../../domain/narrative/core.js';
import {prepareNarrativeBatch,projectNarrativeBatchBase} from './narrative-preparation.js';
import {emptyNarrative,narrativeOf,assertNarrative,applyNarrativeResponse,reconcileNarrativeSource,narrativeHighWater,narrativeJointBudget,narrativeBatchSourceChoice,recordNarrativeGeneration,canResetEmptyNarrativeProgress,hasLegacyNarrativeManualClear,resetEmptyNarrativeProgress} from '../../domain/narrative/data.js';
import {matchesNarrativeSource,matchesNarrativeMemory,projectNarrativeMemory} from '../../domain/narrative/source.js';
import {buildCombinedNarrativeRequest,parseCombinedNarrativeResponse} from '../../domain/narrative/requests.js';
import {DEFAULT_NARRATIVE_PROMPTS,NARRATIVE_OUTLINE_INJECTION,narrativeSelfInjection} from '../../domain/narrative/prompts.js';

export const NARRATIVE_PROMPT_KEYS=Object.freeze({outline:'lantai_benmo_narrative_0_outline',self:'lantai_benmo_narrative_1_self'});
const kinds=['self','outline'],supported=new Set(['normal','regenerate','swipe','continue']);
const clone=value=>structuredClone(value),equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const emptyStatus=()=>({status:'idle',error:'',materialReport:null,sourceStale:false,addedCount:null,changedCount:null});
const assertKind=kind=>{if(!kinds.includes(kind))throw new Error('本末类别无效');return kind;};
const content=(domain,kind)=>kind==='self'?domain.self:domain.outline;
const stable=value=>value&&typeof value==='object'?Array.isArray(value)?value.map(stable):Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
async function digest(value){const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(stable(value))));return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');}
// Legacy reviews predate the injection-only field; keep their original generation binding.
async function legacyReviewPreferencesMatch(preferences,binding){
  if(await digest(preferences)===binding)return true;
  if(!Object.hasOwn(preferences,'injectionPrompt'))return false;
  const {injectionPrompt,...previous}=preferences;return await digest(previous)===binding;
}
const roleTargets=(preferences,kind)=>kind==='self'?preferences.characters.map(({id,name})=>({id,name})):null;
const targetsRemain=(preferences,targets)=>targets===null||targets.every(target=>preferences.characters.some(row=>row.id===target.id&&row.name===target.name));
const materialPreferences=(domain,selected)=>selected.map(kind=>{const p=domain.preferences[kind];return {kind,readMemory:p.readMemory,readOriginal:p.readOriginal,autoSource:p.autoSource??'event',...(kind==='self'?{readCard:p.readCard}:{})};});
const semanticReview=(review,owner)=>review?{...review,progress:Object.fromEntries(review.kinds.map(kind=>[kind,semanticProgress(review.progress[kind],owner)]))}:review;
const durableGeneration=value=>Object.fromEntries(Object.entries(value).filter(([key])=>!['epoch','generationEpoch'].includes(key)));

function diagnosticEntries(kind,rows){
  const entry=({id,text,sources},characterId)=>({id,text,...(characterId?{characterId}:{}),
    ...(sources?.length===1?{startFloor:sources[0].start,endFloor:sources[0].end}:sources?.length>1?{sources}:{})});
  return kind==='self'?rows.flatMap(character=>character.entries.map(row=>entry(row,character.id))):rows.map(row=>entry(row));
}
function diagnosticPromptVersion(tasks){
  const template=buildCombinedNarrativeRequest(tasks.map(({kind,preferences,materials})=>({
    kind,preferences:{prompt:preferences.prompt,editableEntries:preferences.editableEntries,
      characters:[{id:'[character-id]',name:'[character-name]'}]},
    source:{requestedRange:{start:0,end:1}},
    materials:{background:{initialCharacter:materials.background.initialCharacter?{name:'[character-name]'}:null,supplement:''},
      previous:[],memory:[],original:[]},
  })));
  return diagnosticFingerprint(template.previewParts.filter(part=>part.role==='system').map(part=>[part.key,part.content]));
}
function groupedSummaryAt(summary,endFloor,selected){
  return summary?.batches?.some(batch=>{
    const cadence=batch.narrativeCadence;
    return batch.sourceType==='auto'&&cadence?.every>1&&cadence.index===cadence.every&&selected.every(kind=>cadence.kinds.includes(kind))
      && effectiveBatchRanges(batch,summary)?.actualRange.end===endFloor;
  })===true;
}
function diagnosticTrigger(active){
  if(active.summaryContinuation)return `summary-${active.summaryContinuation.mode}`;
  if(active.summarySource==='cumulative')return 'cumulative';
  if(active.groupedSummary)return 'summary-grouped';
  if(active.summary)return 'summary';
  if(active.regenerateLatest)return 'regenerate';
  return active.restart?'rebuild':'manual';
}
function diagnosticFailure(error,taskStatus){
  if(error.code==='COMMIT_UNCONFIRMED')return 'unconfirmed';
  if(error.code==='NARRATIVE_CANCELLED'||taskStatus==='cancelled'||taskStatus==='stale')return 'cancelled';
  return 'failed';
}

// A host generateRaw/tokenizer promise can ignore AbortSignal indefinitely.
// Settle our logical task on cancellation so the existing queue advances; the
// abandoned host promise remains observed and never regains write authority.
function abortable(start,signal){
  const cancelled=()=>Object.assign(new Error('自述或大纲任务已取消'),{code:'NARRATIVE_CANCELLED'});
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(callback,value)=>{if(settled)return;settled=true;signal.removeEventListener('abort',stop);callback(value);};
    const stop=()=>finish(reject,cancelled());
    signal.addEventListener('abort',stop,{once:true});
    if(signal.aborted){stop();return;}
    Promise.resolve().then(()=>{if(signal.aborted)throw cancelled();return start();}).then(value=>finish(resolve,value),error=>finish(reject,error));
  });
}

// Summary commits own automatic generation. Foreground replies only invalidate
// stale work and injection; they never start independent narrative API calls.
export function createNarrativeRuntime({repository,adapter,settings,provider,getGenerationSettings,getContext,getControls,captureSource,getSummaryActive,memoryDiagnostics,manager=createBackgroundTaskManager()}={}) {
  const continuationAuthorizations=new Map();
  let disposed=false,target=null,lastTarget=null,selection=null,serial=0,readSerial=0,injectionSerial=0,mutationTail=Promise.resolve();
  let receipt=null,foregroundEnded=false,foregroundStopped=false,foregroundType=null,foregroundActive=false,quietDepth=0;
  let state={target:null,narrative:emptyNarrative(),self:emptyStatus(),outline:emptyStatus(),writeBlocked:false,error:''};
  const listeners=new Set(),releases=[],epochs={self:0,outline:0};
  let unconfirmed=false,currentRequestPreview=null,previewGuard=null,reviewGuards=null,taskOwner=null;
  const controls=()=>getControls?.();
  const allowed=kind=>!disposed&&controls()?.allowed('enabled')===true&&controls()?.allowed(kind)===true;
  const current=t=>{try{return !disposed&&sameTarget(t,repository.captureTarget());}catch{return false;}};
  const source=t=>(captureSource??adapter.captureSummarySource?.bind(adapter))(t);
  const generation=()=>getGenerationSettings?.()??settings?.captureEventGeneration?.().generation??{epoch:0,summaryCleaning:{rules:[]}};
  const durableConfig=config=>({generation:durableGeneration(config),ai:settings?.captureAi?.()?.ai??null});
  function startDiagnostics(active,range,selected,domain,{status='running',summary}={}){
    try{
      if(!memoryDiagnostics?.enabled(active.target))return null;
      const groupedSummary=active.groupedSummary??(active.summarySource==='event'&&groupedSummaryAt(summary,range.endFloor,active.kinds));
      const trigger=diagnosticTrigger({...active,groupedSummary});
      return new Map(selected.map(kind=>[kind,memoryDiagnostics.startNarrative(active.target,{
        kind,...range,pairId:active.pairId,trigger,
        source:narrativeBatchSourceChoice(domain.preferences,active.kinds,active),status,
        floors:[],memoryIds:[],model:null,promptVersion:null,
        before:diagnosticEntries(kind,domain[kind]),candidate:null,after:null,
      })]));
    }catch{return null;}
  }
  function updateDiagnostic(updates,kind,patch){
    try{updates?.get(kind)?.(patch());}catch{/* Diagnostics cannot change the batch outcome. */}
  }
  function reviewDiagnostics(active,review){
    if(active.diagnosticUpdates)return active.diagnosticUpdates;
    try{
      if(!memoryDiagnostics?.enabled(active.target))return null;
      return new Map(review.kinds.map(kind=>[kind,memoryDiagnostics.resumeNarrative(active.target,{pairId:review.pairId,kind})]));
    }catch{return null;}
  }
  const snapshot=()=>clone({...state,requestPreview:currentRequestPreview&&previewGuard?.()?currentRequestPreview:null,preferencesWriteBlocked:unconfirmed||!target||!current(target),writeBlocked:state.writeBlocked||unconfirmed||controls()?.allowed('enabled')!==true});
  const notify=()=>{for(const listener of listeners)try{listener(snapshot());}catch{/* Display observers cannot change task ownership. */}};
  const categoryStatus=(kind,patch)=>{state={...state,[kind]:{...state[kind],...patch}};notify();};
  function adopt(t,captured,{publish=true}={}){
    target=clone(t);lastTarget=clone(t);selection=captured;
    state={...state,target:clone(t),narrative:clone(captured.narrative),writeBlocked:unconfirmed,error:unconfirmed?state.error:''};
    for(const kind of kinds)state[kind]={...state[kind],sourceStale:false,materialReport:captured.narrative.progress[kind]?.materialsReport??null};
    markSources(false);if(publish){notify();return snapshot();}
  }
  function markSources(publish=true){
    if(!target||!current(target))return;
    let stale;
    try{stale=reconcileNarrativeSource(state.narrative,source(target)).staleKinds;}catch{stale=kinds.filter(kind=>state.narrative.progress[kind]);}
    for(const kind of stale)state[kind]={...state[kind],sourceStale:true,status:'stale',error:'来源已变化，保留内容供查看；请更新后再注入',materialReport:null};
    if(publish)notify();
  }
  async function load({target:prepared,readView}={}){
    const ticket=serial,readTicket=++readSerial,t=prepared??await adapter.prepare();
    const valid=()=>!disposed&&ticket===serial&&readTicket===readSerial&&current(t);
    let captured=await repository.captureNarrative(t,readView);
    if(!valid())throw new Error('聊天已变化，请重新读取本末');
    unconfirmed=false;
    const repairs=domain=>kinds.filter(kind=>allowed(kind)&&!domain.pendingRun?.kinds.includes(kind)&&hasLegacyNarrativeManualClear(domain,kind));
    if(!sequencePromise&&repairs(captured.narrative).length){
      captured=await queueMutation(async()=>{
        const latest=await repository.captureNarrative(t);
        const eligible=repairs(latest.narrative);
        if(!valid()||sequencePromise||!eligible.length)return latest;
        const guards=eligible.map(kind=>proof(kind,t));
        const isCurrent=()=>valid()&&!unconfirmed&&!sequencePromise&&guards.every(matches);
        const next=eligible.reduce(resetEmptyNarrativeProgress,latest.narrative);
        try{return (await repository.updateNarrative(t,latest,next,{isCurrent,requireConfirmation:true})).selection;}
        catch(error){
          if(error.code==='COMMIT_UNCONFIRMED'){if(valid())blockWrites(error);throw error;}
          return repository.captureNarrative(t);
        }
      });
      if(!valid())throw new Error('聊天已变化，请重新读取本末');
    }
    if(!sequencePromise){const pending=captured.narrative.pendingRun;sequenceRun=pending?{...clone(pending),...(pending.restart?{rebuildPendingKinds:pending.rebuildPendingKinds??(pending.index===0?(pending.failedKinds.length?pending.failedKinds:pending.kinds):[])}:{}),sourcePool:clone(captured.narrative.sourcePool??[]),...(!pending.rangeKinds&&pending.kinds.length>1?{jointBudget:pending.jointBudget??narrativeJointBudget(captured.narrative)}:{}),target:clone(t),stage:pending.status,error:pending.status==='failed'?'上次叙事批次未完成，请重试或跳过':'已保留完成的批次，请继续',pauseRequested:pending.pauseRequested===true,skipped:0}:null;if(sequenceRun?.summaryContinuation){const original=sequenceRun.summaryContinuation.target;if(original.chatId===t.chatId&&original.rootId===t.rootId){const choice={...sequenceRun.summaryContinuation,target:clone(t)};const required=sequenceRun.failedKinds.length?sequenceRun.failedKinds:choice.kinds;if(required.every(kind=>allowed(kind)&&(captured.narrative.preferences[kind].autoSource??'event')==='event')&&(await Promise.all(required.map(kind=>summaryContinuationDigest(captured.narrative,kind)))).every((hash,index)=>hash===choice.base[required[index]])){if(disposed||ticket!==serial||readTicket!==readSerial||!current(t))throw new Error('聊天已变化，请重新读取本末');choice.authorization=issueContinuationAuthorization(t,choice.kinds,choice.range,required);}sequenceRun.summaryContinuation=choice;}}reviewGuards=null;compactActiveSources(sequenceRun);}
    adopt(t,captured,{publish:false});publishRun();return snapshot();
  }
  function clearSlots(){
    currentRequestPreview=null;previewGuard=null;injectionSerial++;let cleared=true;
    for(const key of Object.values(NARRATIVE_PROMPT_KEYS))try{getContext().setExtensionPrompt(key,'',1,0,false,0);}catch{cleared=false;}
    return cleared;
  }
  function cancel(kind){
    if(kind!==undefined)assertKind(kind);
    const affected=kind?[kind]:kinds;
    for(const key of affected)epochs[key]++;
    if(taskOwner?.kinds.some(key=>affected.includes(key)))manager.cancel(taskOwner.id);
    for(const key of affected)if(state[key].status==='running')state[key]={...state[key],status:'idle',error:''};
    if(!kind){serial++;receipt=null;foregroundEnded=false;}
    notify();return true;
  }
  function clear({invalidate=true}={}){if(invalidate)cancel();return clearSlots();}
  function blockWrites(error){
    unconfirmed=true;cancel();clearSlots();
    state={...state,preferencesWriteBlocked:unconfirmed||!target||!current(target),writeBlocked:true,error:error.message};notify();
  }
  function issueContinuationAuthorization(t,selected,range,required=selected){const token=crypto.randomUUID();continuationAuthorizations.set(token,{target:clone(t),kinds:[...selected],range:clone(range),proofs:required.map(kind=>proof(kind,t))});while(continuationAuthorizations.size>256)continuationAuthorizations.delete(continuationAuthorizations.keys().next().value);return token;}
  function continuationAuthorized(choice){const grant=continuationAuthorizations.get(choice?.authorization);return !!grant&&sameTarget(grant.target,choice.target)&&equal(grant.kinds,choice.kinds)&&equal(grant.range,choice.range)&&grant.proofs.every(matches);}
  function proof(kind,t=repository.captureTarget()){
    return {kind,target:clone(t),serial,epoch:epochs[kind],master:controls()?.capture('enabled'),category:controls()?.capture(kind)};
  }
  function matches(received){
    try{return !!received&&current(received.target)&&received.serial===serial&&received.epoch===epochs[received.kind]&&allowed(received.kind)&&controls()?.matches(received.master)===true&&controls()?.matches(received.category)===true;}catch{return false;}
  }
  // Reuse the existing mutation tail only for short read/compare/write phases.
  // Model and tokenizer waits remain outside it. The root queue still owns CAS.
  function queueMutation(work){const result=mutationTail.catch(()=>{}).then(work);mutationTail=result;return result;}
  function mutate(kind,change,{original,preferences=false}={}){
    assertKind(kind);
    if(unconfirmed)throw new Error('保存结果尚未确认，请重新读取后再操作');
    const requestedTarget=clone(target),requested=selection,ticket=serial;
    const expected=clone(original??(requested?preferences?requested.narrative.preferences[kind]:content(requested.narrative,kind):null));
    const guard=preferences?null:proof(kind,requestedTarget);
    // Defaults belong to the next run. Manual results still revoke dispatched
    // work, including an edit changed away and then restored.
    if(!preferences){
      epochs[kind]++;guard.epoch=epochs[kind];
      if(taskOwner?.kinds.includes(kind))manager.cancel(taskOwner.id);
      clearSlots();
    }else if(!sequenceRun||!['running','awaiting-review'].includes(sequenceRun.status)){clearSlots();}
    const valid=()=>!unconfirmed&&current(requestedTarget)&&ticket===serial&&(preferences||matches(guard));
    const work=mutationTail.catch(()=>{}).then(async()=>{
      if(!requested||!valid())throw new Error('聊天或功能开关已变化，请重新读取本末');
      const latest=await repository.captureNarrative(requestedTarget);
      const present=preferences?latest.narrative.preferences[kind]:content(latest.narrative,kind);
      if(!valid()||!equal(present,expected))throw new Error('本末内容或设置已变化，请重新读取后修改');
      const next=assertNarrative(change(clone(latest.narrative)));
      const saved=await repository.updateNarrative(requestedTarget,latest,next,{isCurrent:valid,requireConfirmation:!preferences});
      if(!valid())throw new Error('聊天或功能开关已变化，请重新读取本末');
      if(!preferences)state[kind]={...state[kind],status:'ready',error:''};return adopt(requestedTarget,saved.selection);
    });
    const guarded=work.catch(error=>{if(error.code==='COMMIT_UNCONFIRMED'&&current(requestedTarget))blockWrites(error);throw error;});
    mutationTail=guarded;return guarded;
  }
  function savePreferences(kind,patch,options={}){
    const value=clone(patch);
    return mutate(kind,domain=>({...domain,preferences:{...domain.preferences,[kind]:{...domain.preferences[kind],...value}}}),{...options,preferences:true});
  }
  function saveEntries(kind,entries,options={}){
    assertKind(kind);
    const value=clone(entries);
    const willClear=domain=>hasNarrativeEntries(domain,kind)&&!hasNarrativeEntries({...domain,[kind]:value},kind);
    if(selection&&willClear(selection.narrative))assertResetAvailable(selection.narrative,kind);
    return mutate(kind,domain=>{
      const previous=new Map((kind==='self'?domain.self.flatMap(row=>row.entries):domain.outline).map(row=>[row.id,row]));
      const update=rows=>rows.map(row=>({...row,updatedAt:previous.get(row.id)?.text===row.text?row.updatedAt:new Date().toISOString()}));
      const next={...domain,[kind]:kind==='self'?value.map(row=>({...row,entries:update(row.entries)})):update(value)};
      if(!willClear(domain))return recordNarrativeManual(next,domain,kind);
      assertResetAvailable(domain,kind);
      return resetEmptyNarrativeProgress(next,kind);
    },options);
  }
  function assertResetAvailable(domain,kind){
    if(domain.pendingRun?.kinds.includes(kind)||sequencePromise&&(!sequenceRun||sequenceRun.kinds.includes(kind)))throw new Error('请先处理该类别待继续或待采用的叙事批次');
  }
  function resetEmptyProgress(kind,options={}){
    assertKind(kind);
    if(selection)assertResetAvailable(selection.narrative,kind);
    return mutate(kind,domain=>{
      assertResetAvailable(domain,kind);
      if(options.expectedRevision!==undefined&&domain.revision!==options.expectedRevision)throw new Error('本末进度已变化，请重新读取后再操作');
      if(!canResetEmptyNarrativeProgress(domain,kind))throw new Error('该类别没有可重置的空列表进度');
      return resetEmptyNarrativeProgress(domain,kind);
    },options);
  }
  const cardSnapshot=()=>captureSingleCharacterCard(getContext());
  function completeFloor(row){
    const message=getContext().chat?.[row.floor];
    return row.role==='assistant'&&!row.system&&row.text.trim()&&!(message?.gen_started&&!message?.gen_finished)&&completedStream(row.floor);
  }
  const runPreferences=domain=>domain.preferences.run??{auto:true,batchSize:10};
  let sequenceRun=null,sequencePromise=null;
  const publishRun=()=>{state={...state,run:sequenceRun?{status:sequenceRun.status,stage:sequenceRun.stage,kinds:[...sequenceRun.kinds],jointBudget:sequenceRun.jointBudget??null,review:clone(sequenceRun.review??null),reviewBeforeCommit:sequenceRun.reviewBeforeCommit===true,target:clone(sequenceRun.target),summary:sequenceRun.summary===true,summarySource:sequenceRun.summarySource??'event',range:clone(sequenceRun.ranges[sequenceRun.index]??null),index:sequenceRun.index,total:sequenceRun.ranges.length,error:sequenceRun.error,pauseRequested:sequenceRun.pauseRequested,failedKinds:[...sequenceRun.failedKinds],skipped:sequenceRun.skipped,usage:clone(sequenceRun.usage??null)}:null};notify();};
  function compactActiveSources(active){
    if(!active)return;
    const holder={sourcePool:active.sourcePool??[],progress:{self:null,outline:null},pendingRun:{review:active.review}};
    if(active.review)holder.pendingRun.review={...active.review,progress:Object.fromEntries(active.review.kinds.map(kind=>[kind,importNarrativeProgress(holder,active.review.progress[kind],active)]))};
    if(active.summarySnapshot)holder.pendingRun.summarySnapshot=importNarrativeSource(holder,active.summarySnapshot,active);
    compactNarrativePool(holder);
    active.sourcePool=holder.sourcePool;
    if(active.review)active.review=holder.pendingRun.review;
    if(active.summarySnapshot)active.summarySnapshot=holder.pendingRun.summarySnapshot;
  }
  function pendingCheckpoint(active,owner,completedKind=null){
    let failedKinds=active.failedKinds.filter(kind=>kind!==completedKind),index=active.index;
    if(completedKind&&!failedKinds.length){index++;failedKinds=[];}
    if(index>=active.ranges.length)return null;
    const pending = {ranges:clone(active.ranges),index,kinds:[...active.kinds],failedKinds,...(active.restart?{rebuildPendingKinds:[...active.rebuildPendingKinds]}:{}),...(active.jointBudget!==undefined?{jointBudget:active.jointBudget}:{}),...(active.pairId&&index===active.index?{pairId:active.pairId}:{}),...(active.summaryContinuation?{summaryContinuation:clone(active.summaryContinuation)}:{}),...(active.reviewBeforeCommit?{reviewBeforeCommit:true}:{}),...(active.regenerateLatest?{regenerateLatest:true}:{}),...(active.manualRange?{manualRange:true}:{}),...(active.pauseRequested?{pauseRequested:true}:{}),...(active.review&&index===active.index?{review:clone(active.review)}:{}),restart:active.restart===true,summary:active.summary===true,status:active.review&&index===active.index?'awaiting-review':active.status==='failed'?'failed':'paused',...(active.summarySource?{summarySource:active.summarySource}:{}),...(active.sentFloors?{sentFloors:storedSourceMessages(active.sentFloors),summarySnapshot:clone(active.summarySnapshot)}:{})};
    if(active.rangeKinds)pending.rangeKinds=clone(active.rangeKinds);
    if (pending.summarySnapshot) pending.summarySnapshot=importNarrativeSource(owner,pending.summarySnapshot,active);
    if (pending.review) for (const kind of pending.review.kinds) pending.review.progress[kind]=importNarrativeProgress(owner,pending.review.progress[kind],active);
    return pending;
  }
  function checkpointDomain(domain,active){const next=clone(domain);next.pendingRun=pendingCheckpoint(active,next);return next;}
  function persistCheckpoint(active,isCurrent=()=>true){return queueMutation(()=>writeCheckpoint(active,isCurrent));}
  async function writeCheckpoint(active,isCurrent=()=>true){
    const t=active.target,ticket=serial;
    if(!current(t)||sequenceRun!==active||!isCurrent())return;
    const latest=await repository.captureNarrative(t),next=checkpointDomain(latest.narrative,active);
    const saved=await repository.updateNarrative(t,latest,next,{isCurrent:()=>!unconfirmed&&current(t)&&ticket===serial&&sequenceRun===active&&isCurrent(),requireConfirmation:true});
    adopt(t,saved.selection);
  }
  function saveRunPreferences(patch){
    const t=repository.captureTarget(),ticket=serial,value=clone(patch);
    return queueMutation(()=>writeRunPreferences(value,t,ticket));
  }
  async function writeRunPreferences(patch,t,ticket){
    if(unconfirmed)throw new Error('保存结果尚未确认，请重新读取后再操作');
    if(!current(t)||ticket!==serial)throw new Error('聊天已变化，请重新读取本末');
    const latest=await repository.captureNarrative(t);
    const next=assertNarrative({...latest.narrative,preferences:{...latest.narrative.preferences,run:{...runPreferences(latest.narrative),...clone(patch)}}});
    if(equal(next.preferences.run,latest.narrative.preferences.run))return adopt(t,latest);
    try{const saved=await repository.updateNarrative(t,latest,next,{isCurrent:()=>!unconfirmed&&current(t)&&ticket===serial,requireConfirmation:false});return adopt(t,saved.selection);}
    catch(error){if(error.code==='COMMIT_UNCONFIRMED'&&current(t))blockWrites(error);throw error;}
  }
  async function captureInputs(t){
    const view=await repository.capturePanelData?.(t);
    const captured=await repository.captureNarrative(t,view);
    const root=view===undefined?await repository.read(t):repository.readPanelRoot(t,view);
    if(view!==undefined&&!repository.matchesPanelData(t,view))throw new Error('聊天资料读取期间已变化，请重新读取');
    return {captured,root,raw:source(t)};
  }
  async function preview(options={}){
    if(unconfirmed)throw new Error('保存结果尚未确认，请重新读取后再操作');
    const t=repository.captureTarget(),captured=await repository.captureNarrative(t);
    return planRange(captured.narrative,source(t),t,options);
  }
  function planRange(domain,raw,t,options={}){
    const selected=options.kind!==undefined?[assertKind(options.kind)]:options.kinds??kinds;
    if(!Array.isArray(selected)||!selected.length||new Set(selected).size!==selected.length)throw new Error('请选择有效的叙事类别');
    selected.forEach(assertKind);
    const active=selected.filter(allowed);
    if(!current(t))throw new Error('聊天已变化，请重新选择范围');
    if(options.regenerateLatest===true){
      const latest=active.map(kind=>domain.latestGeneration?.[kind]);
      if(!active.length||latest.some((row,index)=>!row||domain.generationRecords?.[active[index]]?.at(-1)?.id!==row.recordId||!matchesStoredNarrativeSource(row.sourceSnapshot,raw,domain)))throw new Error('缺少有效的最新生成前基版，不能重新生成');
      if(latest.length>1&&latest.some(row=>row.pairId!==latest[0].pairId||!equal(row.range,latest[0].range)))throw new Error('两项最新生成并非同一批，请分别重新生成');
      const range=clone(latest[0].range);
      return {status:'ready',kinds:active,...range,latestFloor:raw.messages.filter(completeFloor).at(-1)?.floor??-1,batchSize:range.endFloor-range.startFloor+1,ranges:[range],restart:false,regenerateLatest:true,manualRange:true,...(active.length>1?{jointBudget:options.jointBudget??narrativeJointBudget(domain)}:{})};
    }
    const latestFloor=raw.messages.filter(completeFloor).at(-1)?.floor??-1;
    const batchSize=options.batchSize??runPreferences(domain).batchSize;
    const processed=active.length?Math.max(...active.map(kind=>narrativeHighWater(domain,kind))):-1;
    const startFloor=options.startFloor??(options.restart?0:processed+1),endFloor=options.endFloor??latestFloor;
    if(!Number.isSafeInteger(startFloor)||startFloor<0||!Number.isSafeInteger(endFloor)||endFloor< -1||!Number.isSafeInteger(batchSize)||batchSize<1)throw new Error('请选择有效的楼层范围与每批楼数');
    if(endFloor>latestFloor)throw new Error('结束楼层尚无完整 AI 回复');
    const restart=options.restart===true||options.mode==='rebuild';
    const ranges=[];let start=startFloor;
    while(start<=endFloor){
      const nominal=Math.min(start+batchSize-1,endFloor),endpoint=raw.messages.find(row=>row.floor>=nominal&&row.floor<=endFloor&&completeFloor(row))??raw.messages.filter(row=>row.floor>=start&&row.floor<=endFloor&&completeFloor(row)).at(-1);
      if(!endpoint)break;
      const end=endpoint.floor;
      ranges.push({startFloor:start,endFloor:end});start=end+1;
    }
    return {status:active.length&&ranges.length?'ready':'waiting',kinds:active,startFloor,endFloor,latestFloor,batchSize,ranges,restart,manualRange:true,...(active.length>1?{jointBudget:options.jointBudget??narrativeJointBudget(domain)}:{})};
  }
  async function previewRequest(options={}){
    if(unconfirmed)throw new Error('保存结果尚未确认，请重新读取后再操作');
    if(currentRequestPreview&&previewGuard?.()&&sequenceRun?.status==='running')return clone(currentRequestPreview);
    const t=repository.captureTarget(),ticket=serial,{captured,root,raw}=await captureInputs(t);
    const pending=sequenceRun&&['running','paused','failed','awaiting-review'].includes(sequenceRun.status)?sequenceRun:null;
    const plan=pending??planRange(captured.narrative,raw,t,options),range=plan.ranges[plan.index??0];
    if(!range)throw new Error('尚无可预览的完整楼层范围');
    const materialKinds=plan.rangeKinds?.[plan.index]??plan.kinds;
    const selected=plan.failedKinds?.length?[...plan.failedKinds]:[...materialKinds],proofs=selected.map(kind=>proof(kind,t));
    const config=clone(generation());
    const usesCard=materialKinds.includes('self')&&captured.narrative.preferences.self.readCard,card=usesCard?cardSnapshot():null;
    const previewMemory=narrativeBatchSourceChoice(captured.narrative.preferences,materialKinds,plan)==='memory'?narrativeMemoryRows(projectNarrativeMemory(root,raw),range.endFloor):null;
    let prepared;
    const valid=()=>{
      try{
        if(unconfirmed||ticket!==serial||!proofs.every(matches)||!equal(config,generation())||usesCard&&!equal(card,cardSnapshot()))return false;
        // peekConfirmed validates this root; use that same synchronous capture
        // for both narrative equality and memory projection.
        const currentRoot=typeof adapter.peekConfirmed==='function'?adapter.peekConfirmed(t):null;
        if(currentRoot?!sameTarget(t,captured.target)||!equal(narrativeOf(currentRoot),captured.narrative):repository.matchesNarrative&&!repository.matchesNarrative(t,captured))return false;
        const currentRaw=source(t),events=currentRoot?projectNarrativeMemory(currentRoot,currentRaw):null;
        return (previewMemory===null||events===null||equal(previewMemory,narrativeMemoryRows(events,range.endFloor)))&&(!prepared||prepared.tasks.every(task=>matchesNarrativeSource(task.source,currentRaw)&&(events===null||matchesNarrativeMemory(task,events))));
      }catch{return false;}
    };
    // Preparation only reads its frozen capture. Inner loops check lifecycle
    // authority; exact data/config/card checks run before publishing and reuse,
    // not once per memory or tokenizer candidate (which would rescan the root).
    prepared=await prepareNarrativeBatch({domain:captured.narrative,root,raw,range,kinds:selected,materialKinds,restart:plan.restart,index:plan.index??0,rebuildPendingKinds:plan.rebuildPendingKinds,summary:plan.summary,summarySource:plan.summarySource,jointBudget:plan.rangeKinds?undefined:options.jointBudget??plan.jointBudget,sentFloors:plan.sentFloors,regenerateLatest:plan.regenerateLatest,manualRange:plan.manualRange,card,rules:config.summaryCleaning?.rules??[],countTokens:typeof getContext().getTokenCountAsync==='function'?text=>getContext().getTokenCountAsync(text):null,isCurrent:()=>!unconfirmed&&ticket===serial&&proofs.every(matches)});
    if(!valid())throw new Error('材料、设置或聊天已变化，请重新预览');
    currentRequestPreview={range:clone(range),kinds:selected,request:clone(prepared.request),tasks:clone(prepared.tasks),usage:clone(prepared.usage)};previewGuard=valid;
    notify();return clone(currentRequestPreview);
  }
  // Finite ranges and category progress belong to narrative. Task identity,
  // cancellation, candidates and the guarded commit belong to the shared manager.
  function launchTask(active,proofs,worker,validate=()=>true){
    if(taskOwner){manager.cancel(taskOwner.id);manager.forget(taskOwner.id);}
    const owner={kinds:proofs.map(row=>row.kind),proofs,error:null};
    owner.id=manager.start({key:`narrative:${active.target.chatId}`,target:active.target,snapshot:{range:active.ranges[active.index],kinds:owner.kinds},
      validateCurrent:()=>!unconfirmed&&sequenceRun===active&&proofs.every(matches),validateSnapshot:validate,
      worker:async ctx=>{try{return await worker(ctx);}catch(error){owner.error=error;throw error;}}});
    taskOwner=owner;active.taskId=owner.id;return owner;
  }
  async function runBatch(active,range,options={}){
    const materialKinds=active.rangeKinds?.[active.index]??active.kinds;
    const authority=options.authority??active.kinds.filter(allowed).map(kind=>proof(kind,active.target));
    const authorized=()=>sequenceRun===active&&authority.every(matches);
    if(!authorized())throw new Error('聊天或功能开关已变化，生成已停止');
    compactActiveSources(active);active.usage=null;currentRequestPreview=null;previewGuard=null;active.pairId??=crypto.randomUUID();publishRun();
    const t=active.target,inputsAtStart=await captureInputs(t),root=inputsAtStart.root,raw=inputsAtStart.raw,captured={...inputsAtStart.captured,narrative:{...inputsAtStart.captured.narrative,preferences:clone(active.preferences)}},projectedAtStart=reconcileNarrativeSource(captured.narrative,raw).domain;
    if(!authorized())throw new Error('聊天或功能开关已变化，生成已停止');
    const proofs=authority.filter(({kind})=>materialKinds.includes(kind)&&allowed(kind)&&(!active.summary||(captured.narrative.preferences[kind].autoSource??'event')===(active.summarySource??'event'))&&(!options.only||options.only.includes(kind))&&(active.restart||active.regenerateLatest||active.manualRange||(active.summary?narrativeHighWater(captured.narrative,kind):(projectedAtStart.progress[kind]?.lastProcessedFloor??-1))<range.endFloor));
    if(active.summaryContinuation){const choice=active.summaryContinuation;if(!continuationAuthorized(choice))throw new Error('本次自述与大纲授权已失效，请跳过后重新确认');const required=options.only??active.kinds;if(required.some(kind=>!allowed(kind)||(inputsAtStart.captured.narrative.preferences[kind].autoSource??'event')!=='event'))throw new Error('本次自述与大纲功能或来源已变化，请跳过后重新确认');if(!sameTarget(choice.target,t)||!equal(choice.range,{start:range.startFloor,end:range.endFloor}))throw new Error('本次自述与大纲替换范围已变化，请跳过后重新确认');for(const {kind} of proofs)if(await summaryContinuationDigest(inputsAtStart.captured.narrative,kind)!==choice.base[kind])throw new Error('原自述与大纲已变化，请跳过本批后重新确认替换');if(!authorized())throw new Error('聊天或功能开关已变化，生成已停止');}
    if(!proofs.length){
      startDiagnostics(active,range,options.only??materialKinds,inputsAtStart.captured.narrative,{status:'skipped',summary:root.summary});
      active.index++;await persistCheckpoint(active);return;
    }
    if(active.summarySnapshot&&!matchesStoredNarrativeSource(active.summarySnapshot,raw,active))throw new Error('已保存总结的原文来源已变化，请跳过本批');
    const durable=active.reviewBeforeCommit&&!active.summary,bind=durable?digest:async()=>null;
    const config=clone(generation()),usesCard=materialKinds.includes('self')&&captured.narrative.preferences.self.readCard,card=usesCard?cardSnapshot():null,tasks=[];
    let signal;
    const materialEpochs=materialKinds.map(kind=>[kind,epochs[kind]]);
    const preparationCurrent=()=>!unconfirmed&&!signal?.aborted&&proofs.every(matches)&&materialEpochs.every(([kind,epoch])=>epochs[kind]===epoch);
    const valid=()=>{try{
      if(active.summaryContinuation&&!continuationAuthorized(active.summaryContinuation))return false;
      if(!preparationCurrent()||!equal(generation(),config)||usesCard&&!equal(cardSnapshot(),card))return false;
      const currentRaw=source(t),currentRoot=typeof adapter.peekConfirmed==='function'?adapter.peekConfirmed(t):null;
      const events=currentRoot?projectNarrativeMemory(currentRoot,currentRaw):null;
      return tasks.every(task=>matchesNarrativeSource(task.source,currentRaw)&&(events===null||matchesNarrativeMemory(task,events)));
    }catch{return false;}};
    active.failedKinds=proofs.map(row=>row.kind);active.stage='preparing';publishRun();
    const diagnostics=startDiagnostics(active,range,active.failedKinds,inputsAtStart.captured.narrative,{summary:root.summary});
    active.diagnosticUpdates=diagnostics;
    for(const {kind} of proofs)categoryStatus(kind,{status:'running',error:'',addedCount:null,changedCount:null});
    const owner=launchTask(active,proofs,async ctx=>{
      signal=ctx.signal;
      const prepared=await abortable(()=>prepareNarrativeBatch({domain:captured.narrative,root,raw,range,kinds:proofs.map(row=>row.kind),materialKinds,restart:active.restart,index:active.index,rebuildPendingKinds:active.rebuildPendingKinds,summary:active.summary,summarySource:active.summarySource,jointBudget:active.rangeKinds?undefined:active.jointBudget,sentFloors:active.sentFloors,regenerateLatest:active.regenerateLatest,manualRange:active.manualRange,card,rules:config.summaryCleaning?.rules??[],countTokens:typeof getContext().getTokenCountAsync==='function'?text=>getContext().getTokenCountAsync(text):null,isCurrent:preparationCurrent}),signal);
      tasks.push(...prepared.tasks);
      if(!valid())throw new Error('材料、设置或聊天已变化，生成已停止');
      active.usage=clone(prepared.usage);const request=prepared.request;
      currentRequestPreview={range:clone(range),kinds:tasks.map(task=>task.kind),request:clone(request),tasks:clone(tasks),usage:clone(prepared.usage)};previewGuard=valid;
      for(const task of tasks)categoryStatus(task.kind,{materialReport:clone(task.usage)});
      active.stage='generating';publishRun();
      // The material reserve estimates returned prose, not a model's reasoning allowance.
      const output=await abortable(()=>{
        const diagnosticHooks={};
        if(diagnostics){
          let promptVersion=null;
          try{promptVersion=diagnosticPromptVersion(tasks);}catch{/* Keep generation available if the version cannot be built. */}
          for(const task of tasks)updateDiagnostic(diagnostics,task.kind,()=>({
            promptVersion,
            source:task.materials.original.length?'original':'memory',
            startFloor:task.source.requestedRange.start,endFloor:task.source.requestedRange.end,
            floors:task.materials.original.map(row=>row.floor),memoryIds:task.memorySnapshot.map(row=>row.id),
          }));
          const updateModel=model=>{
            if(model)for(const task of tasks)updateDiagnostic(diagnostics,task.kind,()=>({model}));
          };
          diagnosticHooks.onDispatch=({model})=>updateModel(model);
          diagnosticHooks.onResponseModel=updateModel;
        }
        return provider.generateText({...request,signal,isCurrent:valid,...diagnosticHooks});
      },signal);
      if(!valid())throw new Error('材料、设置或聊天已变化，生成已停止');
      const responses=parseCombinedNarrativeResponse(output.text,proofs.map(row=>row.kind)),errors=[];
      active.stage='saving';publishRun();
      return queueMutation(async()=>{
      const inputs=await captureInputs(t),{captured:latest,root:latestRoot}=inputs,results={},progress={},categories={};
      if(!valid())throw new Error('材料、设置或聊天已变化，生成已停止');
      for(const task of tasks){
        const kind=task.kind;
        try{
          if(!targetsRemain(latest.narrative.preferences[kind],roleTargets(captured.narrative.preferences[kind],kind))||!equal(latest.narrative[kind],captured.narrative[kind])||!equal(semanticProgress(latest.narrative.progress[kind],latest.narrative),semanticProgress(captured.narrative.progress[kind],captured.narrative)))throw new Error('本末内容已变化，请重试');
          const applied=applyNarrativeResponse(prepared.projected,task,responses[kind],source(t),{events:projectNarrativeMemory(latestRoot,source(t))});
          results[kind]=applied[kind];progress[kind]=importNarrativeProgress(active,applied.progress[kind],applied);
          categories[kind]={...(durable&&kind==='self'?{targets:roleTargets(captured.narrative.preferences[kind],kind)}:{}),preferences:await bind(roleTargets(captured.narrative.preferences[kind],kind)),entries:await bind(latest.narrative[kind]),progress:null,latestGeneration:null,memory:null,memoryIds:[],readMemory:false};
          updateDiagnostic(diagnostics,kind,()=>({candidate:diagnosticEntries(kind,applied[kind])}));
        }catch(error){
          updateDiagnostic(diagnostics,kind,()=>({status:'failed'}));
          errors.push(error.message);categoryStatus(kind,{status:'failed',error:error.message});
        }
      }
      if(durable&&errors.length)throw new Error(errors[0]);
      owner.selection=latest;
      if(!Object.keys(results).length)throw new Error(errors[0]??'本批没有有效结果');
      const review={kinds:Object.keys(results),range:clone(range),results,progress,bindings:{...(durable?{version:2}:{}),generation:await bind(durableConfig(config)),card:usesCard?await bind(card):null,categories},pairId:active.pairId};
      if(!valid())throw new Error('材料、设置或聊天已变化，生成已停止');
      if(active.reviewBeforeCommit&&!active.summary){
        active.review=review;active.status='awaiting-review';active.stage='awaiting-review';reviewGuards={active,valid};
        try{const saved=await repository.updateNarrative(t,latest,checkpointDomain(latest.narrative,active),{isCurrent:valid,requireConfirmation:true});adopt(t,saved.selection);}
        catch(error){active.review=null;compactActiveSources(active);reviewGuards=null;if(error.code==='COMMIT_UNCONFIRMED')blockWrites(error);throw error;}
        for(const kind of review.kinds){
          updateDiagnostic(diagnostics,kind,()=>({status:'review'}));
          categoryStatus(kind,{status:'awaiting-review',error:''});
        }
        publishRun();
      }
      return {review,errors};
      });
    },valid);
    const result=await manager.settled(owner.id);
    if(result.status!=='awaiting-user'){
      const error=owner.error??new Error('材料、设置或聊天已变化，生成已停止');
      const status=diagnosticFailure(error,result.status);
      for(const kind of active.failedKinds)updateDiagnostic(diagnostics,kind,()=>({status}));
      if(current(t)&&sequenceRun===active)for(const kind of active.failedKinds)categoryStatus(kind,{status:'failed',error:error.message});
      throw error;
    }
    if(active.reviewBeforeCommit&&!active.summary)return {awaitingReview:true};
    try{await commitTask(active,owner);}
    catch(error){
      const status=diagnosticFailure(error,manager.inspect(owner.id)?.status);
      for(const kind of active.failedKinds)updateDiagnostic(diagnostics,kind,()=>({status}));
      throw error;
    }
  }
  async function restoreReviewTask(active){
    const review=active.review,proofs=review.kinds.map(kind=>proof(kind,active.target));
    const owner=launchTask(active,proofs,async()=>({review:clone(review),errors:[]}));
    const task=await manager.settled(owner.id);
    if(task.status!=='awaiting-user')throw owner.error??new Error('待采用任务已失效');
    return owner;
  }
  async function drive(active,{checkpointPersisted=false,afterCheckpoint}={}){
    if(sequencePromise)throw new Error('当前叙事批次尚未结束');
    const authority=active.kinds.filter(allowed).map(kind=>proof(kind,active.target));
    const authorized=()=>sequenceRun===active&&authority.every(matches);
    const work=(async()=>{
      active.status='running';active.error='';publishRun();
      try{if(!active.preferences){active.preferences=clone((await repository.captureNarrative(active.target)).narrative.preferences);if(!authorized())throw new Error('聊天或功能开关已变化，生成已停止');}if(!checkpointPersisted)await persistCheckpoint(active,authorized);if(!authorized())throw new Error('聊天或功能开关已变化，生成已停止');}catch(error){active.status='failed';active.error=error.message;if(error.code==='COMMIT_UNCONFIRMED')blockWrites(error);publishRun();throw error;}
      afterCheckpoint?.();
      while(sequenceRun===active&&active.index<active.ranges.length){
        if(active.pauseRequested){active.status='paused';await persistCheckpoint(active);break;}
        const only=active.failedKinds.length?[...active.failedKinds]:null;
        try{const result=await runBatch(active,active.ranges[active.index],{only,authority});if(result?.awaitingReview)break;}
        catch(error){active.status='failed';active.error=error.message;active.stage='failed';if(current(active.target)&&sequenceRun===active&&!unconfirmed&&!error.checkpointPersisted)try{await persistCheckpoint(active);}catch(saveError){if(saveError.code==='COMMIT_UNCONFIRMED')blockWrites(saveError);}publishRun();throw error;}
        active.pairId=null;active.failedKinds=[];active.usage=null;currentRequestPreview=null;previewGuard=null;publishRun();
      }
      if(active.index>=active.ranges.length){active.status='complete';active.stage='complete';}
      publishRun();return snapshot();
    })();
    sequencePromise=work;try{return await work;}finally{if(sequencePromise===work)sequencePromise=null;}
  }
  async function start(options={}){
    if(unconfirmed)throw new Error('保存结果尚未确认，请重新读取后再操作');
    if(sequencePromise||sequenceRun&&['paused','failed','awaiting-review'].includes(sequenceRun.status))throw new Error('请先继续、重试或跳过当前批次');
    if(getSummaryActive?.())throw new Error('请先完成当前记忆总结');
    // Reserve synchronously before the first read, so repeated clicks cannot overlap.
    const reservation={},requestedTarget=repository.captureTarget(),requestedSerial=serial;
    const requestedKinds=options.kind!==undefined?[assertKind(options.kind)]:Array.isArray(options.kinds)?options.kinds:kinds;
    const requestedProofs=requestedKinds.filter(allowed).map(kind=>proof(kind,requestedTarget));sequencePromise=reservation;
    let plan,preferences;
    try{const latest=await repository.captureNarrative(requestedTarget);
    preferences=clone(latest.narrative.preferences);plan=planRange(latest.narrative,source(requestedTarget),requestedTarget,options);
    if(!current(requestedTarget)||serial!==requestedSerial||!requestedProofs.every(matches))throw new Error('聊天已变化，请重新选择范围');
    if(latest.narrative.pendingRun)throw new Error('有未完成的叙事批次，请重新读取后继续');
    }finally{if(sequencePromise===reservation)sequencePromise=null;}
    if(plan.restart&&options.restart!==true){const error=new Error('所选范围已有处理结果，请确认替换所选类别的结果');error.code='NARRATIVE_REPLACE_CONFIRMATION';throw error;}
    if(!plan.kinds.length)return snapshot();
    if(!plan.ranges.length)throw new Error('尚无新的完整 AI 回复可生成');
    sequenceRun={...plan,...(plan.restart?{rebuildPendingKinds:[...plan.kinds]}:{}),preferences,reviewBeforeCommit:options.reviewBeforeCommit===true,target:clone(requestedTarget),index:0,status:'running',stage:'preparing',error:'',failedKinds:[],pauseRequested:false,skipped:0};
    return drive(sequenceRun);
  }
  async function summaryContinuationDigest(domain,kind){const progress=value=>value?{lastProcessedFloor:value.lastProcessedFloor,taskId:value.taskId,updatedAt:value.updatedAt,range:value.sourceSnapshot.requestedRange}:null,latest=domain.latestGeneration?.[kind];return digest({entries:domain[kind],progress:progress(domain.progress[kind]),latest:latest?{recordId:latest.recordId,pairId:latest.pairId,range:latest.range,baseline:{entries:latest.baseline.entries,progress:progress(latest.baseline.progress)}}:null,highWater:narrativeHighWater(domain,kind),rollback:domain.rollback?.[kind]??null,targets:roleTargets(domain.preferences[kind],kind)});}
  function summaryContinuationBatches(domain,selected,startFloor,endFloor){
    const byStart=new Map();
    const nextFloor=kind=>narrativeHighWater(domain,kind)+1;
    const regular=selected.filter(kind=>!domain.resetPending?.[kind]);
    // Only an explicit clear gives a category its own catch-up cursor.
    const sharedStart=Math.max(startFloor,...regular.map(nextFloor));
    for(const kind of selected){
      const start=domain.resetPending?.[kind]?Math.max(startFloor,nextFloor(kind)):sharedStart;
      if(start>endFloor)continue;
      if(!byStart.has(start))byStart.set(start,[]);
      byStart.get(start).push(kind);
    }
    return [...byStart].sort(([a],[b])=>a-b).map(([start,kinds])=>({range:{startFloor:start,endFloor},kinds}));
  }
  async function planSummaryContinuation({target:t=repository.captureTarget(),startFloor,endFloor,authorization}={}){
    const received=kinds.filter(allowed).map(kind=>proof(kind,t)),captured=await repository.captureNarrative(t);
    const active=kinds.filter(kind=>allowed(kind)&&(captured.narrative.preferences[kind].autoSource??'event')==='event');
    const base=Object.fromEntries(await Promise.all(active.map(async kind=>[kind,await summaryContinuationDigest(captured.narrative,kind)])));
    if(!current(t)||received.some(item=>!matches(item)))throw new Error('聊天或叙事设置已变化');
    const range={start:startFloor,end:endFloor};if(authorization!==undefined&&!continuationAuthorized({authorization,target:t,range,kinds:active}))throw new Error('本次自述与大纲授权已失效，请重新确认');
    return {target:clone(t),range,revision:captured.narrative.revision,kinds:active,base,authorization:authorization??issueContinuationAuthorization(t,active,range),overlap:active.length>0&&summaryContinuationBatches(captured.narrative,active,startFloor,endFloor).length===0};
  }
  async function afterSummaryCommit({target:t,startFloor,endFloor,summarySource='event',sentFloors,narrativeContinuation,cadenceKinds}){
    if(!narrativeContinuation&&!kinds.some(allowed))return {skipped:true};
    const received=kinds.filter(allowed).map(kind=>proof(kind,t));
    const captured=await repository.captureNarrative(t);
    const choice=narrativeContinuation?assertSummaryNarrativeContinuation(narrativeContinuation):null;
    if(choice&&(summarySource!=='event'||!sameTarget(choice.target,t)||!equal(choice.range,{start:startFloor,end:endFloor})))throw new Error('本次自述与大纲选择已失效');
    if(choice?.mode==='skip'){
      startDiagnostics({target:t,kinds:choice.kinds,summary:true,summarySource,summaryContinuation:choice},
        {startFloor,endFloor},choice.kinds,captured.narrative,{status:'skipped'});
      return {skipped:true,reason:'already-processed'};
    }
    const active=choice&&choice.mode!=='skip'?[...choice.kinds]:kinds.filter(kind=>
      allowed(kind)&&(cadenceKinds===undefined||cadenceKinds.includes(kind))&&(captured.narrative.preferences[kind].autoSource??'event')===summarySource);
    if(!active.length)return {skipped:true};
    if(!current(t)||active.some(kind=>allowed(kind)&&!received.some(item=>item.kind===kind&&matches(item))))throw new Error('聊天已变化，生成已停止');
    if(sequencePromise||sequenceRun&&['failed','paused','awaiting-review'].includes(sequenceRun.status))throw new Error('请先处理当前叙事批次');
    const replacing=choice?.mode==='replace'||choice?.mode==='rebuild',manualRange=choice?.mode==='append'||choice?.mode==='rebuild';
    const batches=replacing||manualRange?[{range:{startFloor,endFloor},kinds:active}]:summaryContinuationBatches(captured.narrative,active,startFloor,endFloor);
    if(!batches.length){
      startDiagnostics({target:t,kinds:active,summary:true,summarySource,groupedSummary:cadenceKinds!==undefined},
        {startFloor,endFloor},active,captured.narrative,{status:'skipped'});
      return {skipped:true,reason:'already-processed'};
    }
    const ranges=batches.map(batch=>batch.range),selected=active.filter(kind=>batches.some(batch=>batch.kinds.includes(kind)));
    const rangeKinds=batches.length>1?batches.map(batch=>batch.kinds):null;
    sequenceRun={target:clone(t),preferences:clone(captured.narrative.preferences),kinds:selected,...(rangeKinds?{rangeKinds}:selected.length>1?{jointBudget:narrativeJointBudget(captured.narrative)}:{}),summarySource,groupedSummary:cadenceKinds!==undefined,...(sentFloors||replacing?{...(sentFloors?{sentFloors:durableSourceMessages(sentFloors)}:{}),summarySnapshot:(()=>{const rawMessages=durableSourceMessages(source(t).messages.filter(row=>row.floor<=endFloor));return {requestedRange:{start:0,end:endFloor},rawMessages,fingerprint:sourceFingerprint(rawMessages)};})()}:{}),ranges,index:0,restart:replacing,...(replacing?{rebuildPendingKinds:[...selected]}:{}),...(manualRange?{manualRange:true}:{}),...(choice&&choice.mode!=='skip'?{summaryContinuation:choice}:{}),status:'running',stage:'preparing',error:'',failedKinds:choice&&choice.mode!=='skip'?[...selected]:[],pauseRequested:false,skipped:0,summary:true};
    return drive(sequenceRun);
  }
  function commitCandidate(active,review,isCurrent,options){return queueMutation(()=>writeCandidate(active,review,isCurrent,options));}
  async function writeCandidate(active,review,isCurrent,{persisted=false,expected}={}){
    if(unconfirmed)throw new Error('保存结果尚未确认，请重新读取后再操作');
    const t=active.target,proofs=review.kinds.map(kind=>proof(kind,t)),config=clone(generation()),card=review.bindings.card===null?null:cardSnapshot();
    const diagnostics=persisted?reviewDiagnostics(active,review):active.diagnosticUpdates;
    let latest,raw,events;
    const valid=()=>{
      try{return isCurrent()&&!unconfirmed&&sequenceRun===active&&(!persisted||equal(active.review,review))&&current(t)&&proofs.every(matches)&&equal(config,generation())&&(review.bindings.card===null||equal(card,cardSnapshot()))&&(!reviewGuards||reviewGuards.active!==active||reviewGuards.valid())&&review.kinds.every(kind=>matchesStoredNarrativeSource(review.progress[kind].sourceSnapshot,source(t),active))&&(!events||typeof adapter.peekConfirmed!=='function'||review.kinds.every(kind=>{const binding=review.bindings.categories[kind];return !binding.readMemory||equal(narrativeMemoryRows(projectNarrativeMemory(adapter.peekConfirmed(t),source(t)),review.range.endFloor).filter(row=>binding.memoryIds.includes(row.id)),events[kind]);}));}catch{return false;}
    };
    try{
      const inputs=await captureInputs(t);latest=inputs.captured;const root=inputs.root;raw=inputs.raw;
      if(!valid()||persisted&&!equal(semanticReview(latest.narrative.pendingRun?.review,latest.narrative),semanticReview(review,active)))throw new Error('待采用内容、材料或设置已变化，请放弃本批后重新生成');
      if(persisted&&(await digest(durableConfig(config))!==review.bindings.generation||review.bindings.card!==null&&await digest(card)!==review.bindings.card))throw new Error('生成设置或角色资料已变化，请重新生成');
      events={};
      for(const kind of review.kinds){
        const binding=review.bindings.categories[kind];
        if(persisted?((review.bindings.version===2?(!targetsRemain(latest.narrative.preferences[kind],kind==='self'?binding.targets:null)||await digest(kind==='self'?binding.targets:null)!==binding.preferences):!await legacyReviewPreferencesMatch(latest.narrative.preferences[kind],binding.preferences))||await digest(latest.narrative[kind])!==binding.entries||binding.progress!==null&&await digest(semanticProgress(latest.narrative.progress[kind],latest.narrative))!==binding.progress||binding.latestGeneration!==null&&await digest(semanticLatest(latest.narrative.latestGeneration?.[kind]??null,latest.narrative))!==binding.latestGeneration):(!targetsRemain(latest.narrative.preferences[kind],roleTargets(active.preferences[kind],kind))||!equal(latest.narrative[kind],expected.narrative[kind])||!equal(semanticProgress(latest.narrative.progress[kind],latest.narrative),semanticProgress(expected.narrative.progress[kind],expected.narrative))||!equal(semanticLatest(latest.narrative.latestGeneration?.[kind],latest.narrative),semanticLatest(expected.narrative.latestGeneration?.[kind],expected.narrative))))throw new Error('本末内容或设置已变化，请重新生成');
        events[kind]=narrativeMemoryRows(projectNarrativeMemory(root,raw),review.range.endFloor).filter(row=>binding.memoryIds.includes(row.id));
        if(persisted&&binding.memory!==null&&binding.readMemory&&await digest(events[kind])!==binding.memory)throw new Error('记忆材料已变化，请重新生成');
      }
      if(!valid())throw new Error('材料、设置或聊天已变化，请重新生成');
      const baseline=projectNarrativeBatchBase(latest.narrative,raw,{kinds:review.kinds,restart:active.restart,index:active.index,rebuildPendingKinds:active.rebuildPendingKinds,regenerateLatest:active.regenerateLatest});
      let next=clone(latest.narrative);
      for(const kind of review.kinds){
        next[kind]=clone(review.results[kind]);next.progress[kind]=importNarrativeProgress(next,review.progress[kind],active);
        next.highWater={...(next.highWater??{self:null,outline:null}),[kind]:Math.max(narrativeHighWater(latest.narrative,kind),review.progress[kind].lastProcessedFloor)};
        next=recordNarrativeGeneration(next,baseline,kind,{range:review.range,pairId:review.pairId,source:(active.summarySource??active.preferences?.[kind]?.autoSource??next.preferences[kind].autoSource)==='cumulative'?'cumulative':'event',regenerateLatest:active.regenerateLatest===true,persistedBefore:latest.narrative,nonlinear:active.rebuildPendingKinds?.includes(kind)===true});
      }
      const rebuilt=active.restart?{rebuildPendingKinds:active.rebuildPendingKinds.filter(kind=>!review.kinds.includes(kind))}:{};
      const remaining=active.failedKinds.filter(kind=>!review.kinds.includes(kind));
      let continuation=active.summaryContinuation;if(continuation&&remaining.length){const previous=continuationAuthorizations.get(continuation.authorization),authorization=crypto.randomUUID();continuationAuthorizations.set(authorization,{...previous,proofs:previous.proofs.filter(item=>remaining.includes(item.kind))});while(continuationAuthorizations.size>256)continuationAuthorizations.delete(continuationAuthorizations.keys().next().value);continuation={...continuation,authorization};}
      next.pendingRun=pendingCheckpoint({...active,...rebuilt,...(continuation?{summaryContinuation:continuation}:{}),status:remaining.length?'failed':active.status,index:active.index+(remaining.length?0:1),review:null,pairId:remaining.length?active.pairId:null,failedKinds:remaining},next);
      const saved=await repository.updateNarrative(t,latest,next,{isCurrent:valid,requireConfirmation:true});
      for(const kind of review.kinds){
        updateDiagnostic(diagnostics,kind,()=>({status:'saved',after:diagnosticEntries(kind,saved.selection.narrative[kind])}));
        diagnostics?.delete(kind);
      }
      if(!valid())throw new Error('聊天或功能开关已变化，生成已停止');
      Object.assign(active,rebuilt);
      if(continuation)active.summaryContinuation=continuation;active.review=null;compactActiveSources(active);reviewGuards=null;if(!remaining.length){active.pairId=null;active.index++;}active.failedKinds=remaining;active.usage=null;currentRequestPreview=null;previewGuard=null;
      for(const kind of review.kinds){
        const beforeEntries=kind==='self'?baseline.self.flatMap(row=>row.entries):baseline.outline,afterEntries=kind==='self'?review.results.self.flatMap(row=>row.entries):review.results.outline,beforeById=new Map(beforeEntries.map(row=>[row.id,row.text]));
        categoryStatus(kind,{status:'ready',error:'',addedCount:afterEntries.filter(row=>!beforeById.has(row.id)).length,changedCount:afterEntries.filter(row=>beforeById.has(row.id)&&beforeById.get(row.id)!==row.text).length});
      }
      adopt(t,saved.selection);publishRun();return {status:'committed'};
    }catch(error){
      active.error=error.message;
      if(error.code==='COMMIT_UNCONFIRMED')for(const kind of review.kinds)updateDiagnostic(diagnostics,kind,()=>({status:'unconfirmed'}));
      if(error.code==='COMMIT_UNCONFIRMED')blockWrites(error);
      publishRun();throw error;
    }
  }
  async function commitTask(active,owner){
    const candidate=manager.inspect(owner.id)?.candidate;
    if(!candidate)throw new Error('当前叙事候选不可用');
    const persisted=active.reviewBeforeCommit&&!active.summary;
    const result=await manager.confirm(owner.id,async ctx=>{
      try{return await commitCandidate(active,ctx.candidate.review,ctx.isCurrent,{persisted,expected:owner.selection});}
      catch(error){owner.error=error;throw error;}
    });
    if(result.status!=='succeeded')throw owner.error??new Error('材料、设置或聊天已变化，生成已停止');
    if(active.failedKinds.length)throw Object.assign(new Error(candidate.errors[0]??'本批仍有未完成类别，请重试'),{checkpointPersisted:true});
    return result;
  }
  async function confirmReview(){
    if(sequencePromise)throw new Error('请等待当前批次结束');
    const active=sequenceRun;
    if(!active||active.status!=='awaiting-review'||!active.review)return snapshot();
    const reservation={};sequencePromise=reservation;
    try{
      const owner=taskOwner&&taskOwner.id===active.taskId&&manager.inspect(taskOwner.id)?.hasCandidate?taskOwner:await restoreReviewTask(active);
      await commitTask(active,owner);
    }catch(error){active.error=error.message;if(!active.review){active.status='failed';active.stage='failed';}publishRun();throw error;}
    finally{if(sequencePromise===reservation)sequencePromise=null;}
    // The candidate commit already contains the next checkpoint, including null.
    if(active.index>=active.ranges.length){active.status='complete';active.stage='complete';active.error='';publishRun();return snapshot();}
    if(active.pauseRequested){active.status='paused';active.error='';publishRun();return snapshot();}
    return drive(active,{checkpointPersisted:true});
  }
  function pause(){
    if(!sequenceRun)return snapshot();
    const active=sequenceRun;active.pauseRequested=true;
    if(!sequencePromise&&!['failed','awaiting-review'].includes(active.status))active.status='paused';publishRun();
    if(active.status==='awaiting-review'&&!sequencePromise){
      const work=persistCheckpoint(active).then(()=>snapshot()).catch(error=>{if(error.code==='COMMIT_UNCONFIRMED')blockWrites(error);throw error;});
      sequencePromise=work;return work.finally(()=>{if(sequencePromise===work)sequencePromise=null;});
    }
    return snapshot();
  }
  function resume(){if(!sequenceRun||!['paused','failed'].includes(sequenceRun.status))return Promise.resolve(snapshot());sequenceRun.pauseRequested=false;delete sequenceRun.preferences;return drive(sequenceRun);}
  function skip(){
    if(sequencePromise)throw new Error('请等待当前批次结束');
    if(!sequenceRun||!['failed','paused','awaiting-review'].includes(sequenceRun.status))return Promise.resolve(snapshot());
    const review=sequenceRun.review,diagnostics=review?reviewDiagnostics(sequenceRun,review):null;
    sequenceRun.review=null;compactActiveSources(sequenceRun);reviewGuards=null;currentRequestPreview=null;previewGuard=null;sequenceRun.pairId=null;sequenceRun.index++;sequenceRun.skipped++;sequenceRun.failedKinds=[];sequenceRun.usage=null;sequenceRun.pauseRequested=false;delete sequenceRun.preferences;
    return drive(sequenceRun,{afterCheckpoint:()=>{if(review)for(const kind of review.kinds)updateDiagnostic(diagnostics,kind,()=>({status:'skipped'}));}});
  }
  async function intercept(messages,_size,_abort,type='normal'){
    if(disposed)return;
    if(!clearSlots()||!supported.has(type)||messages?.some(row=>String(row?.mes??row?.content??'').includes('[LANTAI_BACKGROUND_TASK:')))return;
    const ticket=injectionSerial,t=repository.captureTarget(),active=kinds.filter(allowed),proofs=active.map(kind=>proof(kind,t));
    if(!active.length)return;
    try{
      const captured=await repository.captureNarrative(t),raw=source(t),projection=reconcileNarrativeSource(captured.narrative,raw);
      const valid=()=>!disposed&&ticket===injectionSerial&&current(t)&&proofs.every(matches)&&equal(source(t),raw)&&(!repository.matchesNarrative||repository.matchesNarrative(t,captured));
      if(!valid())return;
      const domain=projection.domain,parts=[];
      if(active.includes('outline')&&!projection.staleKinds.includes('outline')&&domain.outline.length){const intro=domain.preferences.outline.injectionPrompt??NARRATIVE_OUTLINE_INJECTION;parts.push({kind:'outline',depth:domain.preferences.outline.depth,text:`${intro.trim()?intro+'\n\n':''}【已发生的故事大纲】\n${domain.outline.map(row=>row.text).join('\n')}`});}
      if(active.includes('self')&&!projection.staleKinds.includes('self')){
        const chosen=domain.preferences.self.characters.filter(row=>row.inject!==false),records=chosen.flatMap(character=>{const record=domain.self.find(row=>row.id===character.id);const intro=narrativeSelfInjection(character.name,domain.preferences.self.injectionPrompt);return record?.entries.length?[`${intro.trim()?intro+'\n\n':''}【${character.name}的阶段自述】\n${record.entries.map(row=>row.text).join('\n')}`]:[];});
        if(records.length)parts.push({kind:'self',depth:domain.preferences.self.depth,text:records.join('\n\n')});
      }
      // Equal-depth content is one payload, making outline-before-self order
      // independent of SillyTavern extension-key sorting implementation.
      if(parts.length===2&&parts[0].depth===parts[1].depth){parts[0].text+=`\n\n${parts[1].text}`;parts.pop();}
      for(const part of parts){if(!valid())return;getContext().setExtensionPrompt(NARRATIVE_PROMPT_KEYS[part.kind],part.text,1,part.depth,false,0);if(!valid()){if(ticket===injectionSerial)clearSlots();return;}}
    }catch{if(!disposed&&ticket===injectionSerial)clearSlots();}
  }
  function completedStream(floor){
    const processor=getContext()?.streamingProcessor;
    if(!processor||Number.isSafeInteger(processor.messageId)&&processor.messageId!==floor)return true;
    return processor.isFinished===true&&processor.isStopped!==true&&!processor.abortController?.signal?.aborted&&!processor.toolCalls?.length;
  }
  function flushReceipt(){receipt=null;}
  const context=getContext(),events=context?.eventSource;
  function on(name,listener){const type=context?.eventTypes?.[name];if(!type||!events?.on)return;events.on(type,listener);releases.push(()=>(events.off??events.removeListener)?.call(events,type,listener));}
  on('GENERATION_STARTED',(type,_options,dryRun)=>{if(dryRun)return;if(type==='quiet'){quietDepth++;return;}if(supported.has(type)){cancel();clearSlots();quietDepth=0;foregroundActive=true;foregroundStopped=false;foregroundType=type;}});
  // ST STOPPED has no operation identity. A nested quiet task cannot revoke
  // a complete foreground receipt or an already dispatched background task.
  on('GENERATION_STOPPED',()=>{clearSlots();if(quietDepth||!foregroundActive||receipt&&completedStream(receipt.floor))return;foregroundStopped=true;foregroundActive=false;clear();});
  on('GENERATION_ENDED',()=>{
    // A completed foreground receipt is stronger evidence than unlabelled
    // ENDED ordering. Another extension's slow quiet call must not delay it.
    if(receipt&&completedStream(receipt.floor)){foregroundEnded=true;foregroundActive=false;clearSlots();flushReceipt();return;}
    if(quietDepth){quietDepth--;return;}foregroundEnded=true;foregroundActive=false;clearSlots();flushReceipt();
  });
  on('MESSAGE_RECEIVED',(floor,type)=>{
    const normalized=type==='appendFinal'&&foregroundType==='continue'?'continue':type;
    if(foregroundStopped||!supported.has(normalized)||!Number.isSafeInteger(floor)||!completedStream(floor))return;
    try{const message=getContext().chat?.[floor],t=repository.captureTarget();if(message?.is_user===false&&!message.is_system){receipt={floor,message,target:clone(t),proofs:kinds.filter(allowed).map(kind=>proof(kind,t))};flushReceipt();}}catch{/* An unsettled chat cannot authorize automatic work. */}
  });
  for(const name of ['MESSAGE_EDITED','MESSAGE_SWIPED','MESSAGE_DELETED','MESSAGE_SWIPE_DELETED'])on(name,()=>{clear();markSources();});
  for(const name of ['CHAT_CHANGED','CHAT_CREATED'])on(name,()=>{clear();sequenceRun=null;readSerial++;target=null;selection=null;unconfirmed=false;foregroundActive=false;quietDepth=0;state={target:null,narrative:emptyNarrative(),self:emptyStatus(),outline:emptyStatus(),writeBlocked:false,error:''};notify();});
  return {load,snapshot,planSummaryContinuation,writeState:()=>({writeBlocked:state.writeBlocked||unconfirmed||controls()?.allowed('enabled')!==true,error:state.error}),savePreferences,saveRunPreferences,saveEntries,resetEmptyProgress,preview,previewRequest,start,pause,resume,confirmReview,retry:resume,skip,afterSummaryCommit,hasPending:()=>!!sequenceRun&&['running','paused','failed','awaiting-review'].includes(sequenceRun.status),intercept,clear,cancel,defaultPrompts:DEFAULT_NARRATIVE_PROMPTS,
    controlsChanged(){clearSlots();if(taskOwner&&!taskOwner.proofs.every(matches))manager.cancel(taskOwner.id);notify();},
    rebindTarget(next){const previous=target??lastTarget;if(!previous||previous.chatId!==next.chatId||previous.rootId!==next.rootId)throw new Error('聊天已变化');if(!sameTarget(target,next)){clear();target=clone(next);selection=null;state={...state,target:clone(next),writeBlocked:true,error:'聊天已重新读取，请重新打开本末'};notify();}},
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);},
    dispose(){if(disposed)return;clear();disposed=true;continuationAuthorizations.clear();readSerial++;for(const release of releases)release();listeners.clear();},
  };
}
