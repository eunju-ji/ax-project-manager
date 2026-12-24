const fail=(code,status=400)=>{throw Object.assign(Error(code),{code,status});};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const stages=['리서치','기획','프로토타입','개발·테스트','출시·운영'];
const categories=['기획·설계','조사·분석','제작·구현','검증','운영·지원'];
const seoulDay=value=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
// This function only returns a new dataset. Connectors publish it atomically.
const projectKinds=['hq','core','ops'];
const fold=v=>String(v??'').trim().toLowerCase();
const secret=fields=>{if(JSON.stringify(fields).match(/AIza[0-9A-Za-z_-]{20,}|token=|-----BEGIN|SMTP_PASSWORD=|KEY_JSON=/))fail('secret_pattern');};
// Projects are managed by a workspace admin only. Every change appends a person's history
// entry, so automatic judgment treats the changed fields as human-set (autoJudgment guarded()).
function correctProject(dataset,input,actor,id,now,role){
 if(role!=='admin')fail('admin_required',403);
 const {op,fields}=input;
 if(!['create','update','merge'].includes(op))fail('invalid_operation');
 if(op==='create'&&input.id!==undefined)fail('invalid_create_id');
 if('task_version'in input)fail('invalid_field');
 const allowed=op==='merge'?['into']:op==='update'?['name','kind','goal','state']:['name','kind','goal'];
 if(Object.keys(fields).some(k=>!allowed.includes(k)))fail('invalid_field');
 for(const [k,v] of Object.entries(fields)){
  if(typeof v!=='string')fail('invalid_value');
  if(k==='name'&&(!v.trim()||[...v.trim()].length>80)||k==='goal'&&[...v].length>200)fail('length_limit');
  if(k==='state'&&!['closed','active','waiting'].includes(v))fail('invalid_enum');
  if(k==='kind'&&!projectKinds.includes(v))fail('invalid_enum');
 }
 secret(fields);
 const next=structuredClone(dataset);next.projects||=[];next.history||=[];
 let seq=0;
 const log=(table,entityId,before,after,reason)=>next.history.push({change_id:seq++?id+'-'+seq:id,entity_type:table,entity_id:entityId,actor_id:actor,before,after,reason,result:'applied',applied_at:now});
 const live=next.projects.filter(p=>!p.merged_into);
 const taken=(name,self)=>live.some(p=>p.project_id!==self&&fold(p.name)===fold(name));
 if(op==='create'){
  if(input.version!==0)fail('version_conflict',409);
  if(!fields.name||!fields.kind)fail('required_field');
  const name=fields.name.trim();
  if(taken(name))fail('duplicate_name',409);
  const after={project_id:id,name,kind:fields.kind,purpose:fields.goal||'',state:'active',lifecycle:fields.kind==='ops'?'ongoing':'oneoff',aliases:[],version:1,created_at:now,created_by:actor};
  next.projects.push(after);log('projects',id,null,after,'human project create');
  return {dataset:next,result:{ok:true,id,version:1}};
 }
 const before=next.projects.find(p=>p.project_id===input.id);
 if(!before)fail('not_found',404);
 if(before.merged_into)fail('project_merged',409);
 if(!Number.isSafeInteger(input.version)||input.version!==(before.version||1))fail('version_conflict',409);
 if(op==='update'){
  const after=structuredClone(before);
  if('name'in fields){
   const name=fields.name.trim();
   if(taken(name,before.project_id))fail('duplicate_name',409);
   const aliases=(Array.isArray(before.aliases)?before.aliases:[]).filter(a=>fold(a)!==fold(name));
   if(fold(before.name)&&fold(before.name)!==fold(name)&&!aliases.some(a=>fold(a)===fold(before.name)))aliases.push(before.name);
   after.name=name;after.aliases=aliases;
  }
  if('kind'in fields)after.kind=fields.kind;
  if('goal'in fields)after.purpose=fields.goal;
  if('state'in fields){
   // closed: from any open state. waiting (대기): an open project set aside, never a closed one.
   // active: back from closed (다시 진행) or from waiting.
   const to=fields.state,from=before.state||'active';
   const allowed=to==='closed'?from!=='closed':to==='waiting'?!['closed','waiting'].includes(from):['closed','waiting'].includes(from);
   if(!allowed)fail('invalid_transition',409);
   after.state=to;
   if(to==='closed')after.closed_at=now;
   else if(to==='waiting'){after.waiting_at=now;after.waiting_reason='직접 변경';}
   else if(from==='closed')after.reopened_at=now;
   else after.resumed_at=now;
   // Pending closing and plan questions are answered by this state, so they leave the review box.
   const answers={closed:{'close-project':'완료','plan-check':'프로젝트 종료'},waiting:{'close-project':'대기로 변경','plan-check':'진행 안 함'},active:{'close-project':'계속 진행'}}[to];
   for(const review of next.reviews||[]){
    if(review.status!=='open'||!answers[review.question_kind]||review.subject_type!=='project'||review.subject_id!==input.id)continue;
    const old=structuredClone(review),answer=answers[review.question_kind];
    Object.assign(review,{status:'decided',decision:answer,answer,decided_by:actor,decided_at:now,version:(review.version||1)+1});
    log('reviews',review.review_id,old,structuredClone(review),'human project state');
   }
  }
  after.version=(before.version||1)+1;
  next.projects=next.projects.map(p=>p===before?after:p);
  log('projects',before.project_id,before,after,'human project update');
  return {dataset:next,result:{ok:true,id:input.id,version:after.version}};
 }
 // merge: the same semantics as projectOps.mergeProjects, applied by a person.
 if(!fields.into)fail('required_field');
 let into=fields.into;
 for(let hop=0;hop<8;hop++){const p=next.projects.find(r=>r.project_id===into);if(!p?.merged_into)break;into=p.merged_into;}
 const dst=next.projects.find(p=>p.project_id===into);
 if(!dst)fail('merge_target_missing',404);
 if(into===input.id)fail('merge_into_self');
 const touch=(table,key,row,values,reason)=>{const old=structuredClone(row);Object.assign(row,values,{version:(row.version||1)+1});log(table,row[key],old,structuredClone(row),reason);};
 const reason='human project merge';
 for(const t of next.tasks||[])if(t.project_id===input.id)touch('tasks','task_id',t,{project_id:into},reason);
 for(const w of next.worklogs||[])if(w.project_id===input.id)touch('worklogs','worklog_id',w,{project_id:into},reason);
 for(const l of next.links||[])if(l.target_type==='project'&&l.target_id===input.id)touch('links','link_id',l,{target_id:into},reason);
 for(const r of next.reviews||[])if(r.subject_type==='project'&&r.subject_id===input.id)touch('reviews','review_id',r,{subject_id:into},reason);
 const fromNames=[before.name,...(Array.isArray(before.aliases)?before.aliases:[])].map(fold);
 for(const s of next.autoProjectSignals||[])if(fromNames.includes(fold(s.name)))s.name=dst.name;
 const aliases=[];
 for(const name of [...(Array.isArray(dst.aliases)?dst.aliases:[]),before.name,...(Array.isArray(before.aliases)?before.aliases:[])].map(v=>String(v??'').trim()))
  if(name&&fold(name)!==fold(dst.name)&&!aliases.some(a=>fold(a)===fold(name)))aliases.push(name);
 touch('projects','project_id',dst,{aliases},reason);
 touch('projects','project_id',before,{merged_into:into},reason);
 return {dataset:next,result:{ok:true,id:input.id,version:before.version,into}};
}
// People are merged or renamed by a workspace admin only, with projectOps.mergePersons semantics.
// A connected person (a member's work account) always survives a merge.
const connectedPerson=(data,pid)=>String(pid).startsWith('person-os-')||(data.workspacePersons||[]).some(m=>m.person_id===pid);
function correctPerson(dataset,input,actor,id,now,role){
 if(role!=='admin')fail('admin_required',403);
 const {op,fields}=input;
 if(!['update','merge'].includes(op))fail('invalid_operation');
 if('task_version'in input)fail('invalid_field');
 if(Object.keys(fields).some(k=>!(op==='merge'?['into']:['name']).includes(k)))fail('invalid_field');
 for(const [k,v] of Object.entries(fields)){
  if(typeof v!=='string')fail('invalid_value');
  if(k==='name'&&(!v.trim()||[...v.trim()].length>80))fail('length_limit');
 }
 secret(fields);
 const next=structuredClone(dataset);next.persons||=[];next.history||=[];
 let seq=0;
 const log=(table,entityId,before,after,reason)=>next.history.push({change_id:seq++?id+'-'+seq:id,entity_type:table,entity_id:entityId,actor_id:actor,before,after,reason,result:'applied',applied_at:now});
 const touch=(table,key,row,values,reason)=>{const old=structuredClone(row);Object.assign(row,values,{version:(row.version||1)+1});log(table,row[key],old,structuredClone(row),reason);};
 const before=next.persons.find(p=>p.person_id===input.id);
 if(!before)fail('not_found',404);
 if(before.merged_into)fail('person_merged',409);
 if(!Number.isSafeInteger(input.version)||input.version!==(before.version||1))fail('version_conflict',409);
 const aliasesOf=p=>Array.isArray(p.aliases)?p.aliases:[];
 if(op==='update'){
  // A connected person's name comes from the member profile on every read.
  if(connectedPerson(next,before.person_id))fail('person_connected',409);
  const name=fields.name.trim();
  const aliases=aliasesOf(before).filter(a=>fold(a)!==fold(name));
  if(fold(before.display_name)&&fold(before.display_name)!==fold(name)&&!aliases.some(a=>fold(a)===fold(before.display_name)))aliases.push(before.display_name);
  touch('persons','person_id',before,{display_name:name,aliases},'human person update');
  return {dataset:next,result:{ok:true,id:input.id,version:before.version}};
 }
 if(!fields.into)fail('required_field');
 let into=fields.into;
 for(let hop=0;hop<8;hop++){const p=next.persons.find(r=>r.person_id===into);if(!p?.merged_into)break;into=p.merged_into;}
 let dst=next.persons.find(p=>p.person_id===into),src=before;
 if(!dst)fail('merge_target_missing',404);
 if(into===input.id)fail('merge_into_self');
 if(connectedPerson(next,src.person_id)&&!connectedPerson(next,dst.person_id))[src,dst]=[dst,src];
 const from=src.person_id,to=dst.person_id,reason='human person merge';
 const swap=v=>v===from?to:v;
 for(const t of next.tasks||[]){
  const people=Array.isArray(t.assigned_person_ids)?t.assigned_person_ids:[];
  const values={};
  if(t.assignee_id===from)values.assignee_id=to;
  if(t.auto_creator_ids?.includes(from))values.auto_creator_ids=[...new Set(t.auto_creator_ids.map(swap))];
  if(t.explicit_assignee_ids?.includes(from))values.explicit_assignee_ids=[...new Set(t.explicit_assignee_ids.map(swap))];
  if(people.includes(from))values.assigned_person_ids=[...new Set(people.map(swap))];
  if(Object.keys(values).length)touch('tasks','task_id',t,values,reason);
 }
 for(const w of next.worklogs||[]){
  const people=w.performer_ids;
  if(w.performer_id===from||Array.isArray(people)&&people.includes(from))
   touch('worklogs','worklog_id',w,{performer_id:w.performer_id===from?to:w.performer_id,...(Array.isArray(people)?{performer_ids:[...new Set(people.map(id=>id===from?to:id))]}:{})},reason);
 }
 for(const m of next.workspacePersons||[])m.person_id=swap(m.person_id);
 const aliases=[];
 for(const name of [...aliasesOf(dst),src.display_name,...aliasesOf(src)].map(v=>String(v??'').trim()))
  if(name&&fold(name)!==fold(dst.display_name)&&!aliases.some(a=>fold(a)===fold(name)))aliases.push(name);
 touch('persons','person_id',dst,{aliases},reason);
 touch('persons','person_id',src,{merged_into:to},reason);
 return {dataset:next,result:{ok:true,id:from,version:src.version,into:to}};
}
function correct(dataset,input,actor,id,now,partialWorklog=false,role='member',connectedReview=false){
 if(!object(input)||Object.keys(input).some(k=>!['entity','op','id','version','task_version','fields'].includes(k))||!object(input.fields)||!actor||actor==='system')fail('invalid_correction');
 if(input.entity==='task' && input.op==='assign-missing'){
  if(!connectedReview || !['member','admin'].includes(role))fail('connected_member_required',403);
  if(Object.keys(input.fields).length!==1 || !('owner' in input.fields) || 'task_version' in input)fail('invalid_field');
  const view=require('./view.cjs').makeView(dataset);
  const task=view.projects.filter(project=>!['closed','waiting'].includes(project.state))
    .flatMap(project=>project.tasks).find(task=>task.id===input.id);
  if(!task || ['completed','cancelled'].includes(task.status) || task.ownerId || task.assignedPersonIds?.length)
   fail('assignment_review_closed',409);
  if(input.fields.owner==='unknown' || !view.correctionData.persons.some(person=>person.id===input.fields.owner))
   fail('owner_missing',404);
  input={...input,op:'update'};
 }
 if(input.entity==='project')return correctProject(dataset,input,actor,id,now,role);
 if(input.entity==='person')return correctPerson(dataset,input,actor,id,now,role);
 if(!['task','worklog','review'].includes(input.entity)||!['update','create','remove','decide','reopen'].includes(input.op))fail('invalid_correction');
 const {entity,op,fields}=input,table={task:'tasks',worklog:'worklogs',review:'reviews'}[entity],key=entity+'_id';
 if(op==='create'&&input.id!==undefined)fail('invalid_create_id');
 if(entity!=='review'&&'task_version'in input)fail('invalid_field');
 if(entity==='review'?!['decide','reopen'].includes(op):!['update','create','remove'].includes(op))fail('invalid_operation');
 const allowed=entity==='task'?['title','project_id','stage','owner','status','completed_at','start_date','due_date','description','eta','category']:entity==='worklog'?['title','task_id','performed_at','owner','owners']:['decision'];
 if(Object.keys(fields).some(k=>!allowed.includes(k)))fail('invalid_field');
 if(['remove','reopen'].includes(op)&&Object.keys(fields).length)fail('invalid_field');
 for(const [k,v] of Object.entries(fields)){
  if(v===null&&['stage','start_date','due_date','completed_at','description','eta'].includes(k))continue;
  if(k==='owners'){
   if(!Array.isArray(v)||'owner' in fields||v.some(id=>typeof id!=='string'))fail('invalid_value');
   if(v.some(id=>!(dataset.persons||[]).some(p=>p.person_id===id&&!p.merged_into&&id!=='unknown')))fail('owner_missing',404);
   continue;
  }
  if(typeof v!=='string')fail('invalid_value');
  if(k==='title'&&(!v.trim()||[...v].length>120)||k==='description'&&[...v].length>200)fail('length_limit');
  if(['start_date','due_date','completed_at','performed_at','eta'].includes(k)&&!date(v))fail('invalid_date');
  if(k==='stage'&&!stages.includes(v)||k==='status'&&!['진행 중','완료'].includes(v)||k==='category'&&!categories.includes(v))fail('invalid_enum');
  if(k==='owner'&&!(dataset.persons||[]).some(p=>p.person_id===v))fail('owner_missing',404);
  if(k==='project_id'&&!(dataset.projects||[]).some(p=>p.project_id===v&&!p.merged_into))fail('project_missing',404);
  if(k==='task_id'&&!(dataset.tasks||[]).some(t=>t.task_id===v&&!t.merged_into))fail('task_missing',404);
 }
 secret(fields);
 const next=structuredClone(dataset);next[table]||=[];next.history||=[];
 const before=op==='create'?null:next[table].find(r=>r[key]===input.id);
 if(op!=='create'&&!before)fail('not_found',404);
 if(op==='create'?(input.version!==0):(!Number.isSafeInteger(input.version)||input.version!==(before.version||1)))fail('version_conflict',409);
 if(entity==='task'&&(op==='remove'||op==='update'&&'project_id'in fields&&fields.project_id!==before.project_id)&&(next.tasks||[]).some(t=>t.merged_into===input.id))fail('merge_target_referenced');
 let after=op==='create'?{[key]:id,version:1,created_at:now}:structuredClone(before);
 if(op==='create'){next.runs||=[];next.runs.push({run_id:id,state:'complete'});after.run_id=id;}
 const values={...fields};
 if(entity==='worklog'&&('owner'in values||'owners'in values)){
  values.performer_ids=[...new Set(values.owners??[values.owner])];
  values.performer_id=values.performer_ids[0]||'unknown';
  delete values.owner;delete values.owners;
 }
 if(entity==='task'&&'owner'in values){
  const previous=new Set(before?.explicit_assignee_ids || []);
  const current=values.owner&&values.owner!=='unknown'?[values.owner]:[];
  values.explicit_assignee_ids=current;
  values.assigned_person_ids=[...new Set([
   ...(before?.assigned_person_ids || []).filter(id=>!previous.has(id)),
   ...(before?.auto_creator_ids || []),...current,
  ])];
 }
 if('owner'in values){values[entity==='task'?'assignee_id':'performer_id']=values.owner;delete values.owner;}
 if(entity==='task'&&'status'in values)values.status=values.status==='완료'?'completed':'in_progress';
 if(entity==='task'&&values.status==='in_progress')values.completed_at=null;
 // A person's ETA replaces any collected basis (ADR 2026-12-14 §2).
 if('eta'in values&&values.eta!==(before?.eta??null))values.eta_basis=values.eta===null?null:'직접 입력';
 Object.assign(after,values);
 if(op!=='create')after.version=(before.version||1)+1;
 if(entity==='task'&&op!=='remove'){
  if(op==='create'&&(!fields.title||!fields.project_id||!fields.owner))fail('required_field');
  if(after.start_date&&after.due_date&&after.start_date>after.due_date)fail('invalid_range');
  if(after.status==='completed'&&!date(after.completed_at))fail('completion_date_required');
  after.status||='in_progress';after.plan_source||='activity';
  if(op==='create')after.category||='제작·구현';
  if(after.status!=='completed')after.completed_at=null;
 }
 if(entity==='worklog'&&op!=='remove'){
  if(op==='create'&&(!fields.title||!fields.task_id||(!partialWorklog&&(!fields.performed_at||!values.performer_ids?.length))))fail('required_field');
  if(op==='create'&&partialWorklog&&!fields.performed_at)after.performed_at_precision='unknown';
  if(op==='create'&&partialWorklog&&!values.performer_ids?.length)after.performer_id='unknown';
  if('performed_at'in fields)after.performed_at_precision='date';
  if(op==='create'||('title'in fields&&fields.title!==before.title))after.summary=after.title;
 }
 if(entity==='review'){
  if(before.kind&&before.kind!=='completion'||before.subject_type!=='task')fail('invalid_review');
  if(op==='decide'&&!['완료','진행 중'].includes(fields.decision))fail('invalid_decision');
  after.status=op==='reopen'?'open':'decided';after.decision=op==='reopen'?null:fields.decision;
  const task=next.tasks.find(t=>t.task_id===before.subject_id);if(!task)fail('task_missing',404);
  if(!Number.isSafeInteger(input.task_version)||input.task_version!==(task.version||1))fail('version_conflict',409);
  const old=structuredClone(task);
  task.status=op==='reopen'?'completion_proposed':fields.decision==='완료'?'completed':'in_progress';
  task.completed_at=task.status==='completed'?(task.completed_at||seoulDay(now)):null;task.version=(task.version||1)+1;
  next.history.push({change_id:id+'-task',entity_type:'tasks',entity_id:task.task_id,actor_id:actor,before:old,after:structuredClone(task),reason:'human review correction',result:'applied',applied_at:now});
 }
 if(op==='remove'){
  const removed=entity==='task'?[before,...(next.worklogs||[]).filter(w=>w.task_id===input.id)]:[before];
  next.suppressions||=[];
  for(const row of removed){const type=row.worklog_id?'worklog':'task',rid=row[type+'_id'];next.suppressions.push({suppression_id:id+'-'+rid,target_type:type,target_id:rid,scope:'source',human_decision:true,released_at:null,source_keys:(next.links||[]).filter(l=>l.target_type===type&&l.target_id===rid).flatMap(l=>[l.evidence_key,...(next.sourceEvents||[]).filter(e=>l.evidence_type==='event'&&e.event_key===l.evidence_key).map(e=>e.source_key)])});if(row!==before)next.history.push({change_id:id+'-'+rid,entity_type:'worklogs',entity_id:rid,actor_id:actor,before:row,after:null,reason:'human task removal',result:'applied',applied_at:now});}
  const logIds=new Set(removed.map(r=>r.worklog_id).filter(Boolean));
  next.worklogs=(next.worklogs||[]).filter(w=>!logIds.has(w.worklog_id));
  next.links=(next.links||[]).filter(l=>!(l.target_type===entity&&l.target_id===input.id)&&!(l.target_type==='worklog'&&logIds.has(l.target_id)));
  if(entity==='task')next.reviews=(next.reviews||[]).filter(r=>r.subject_id!==input.id);
  next[table]=next[table].filter(r=>r[key]!==input.id);after=null;
 }else if(op==='create'){next[table].push(after);}else{next[table]=next[table].map(r=>r[key]===input.id?after:r);}
 next.history.push({change_id:id,entity_type:table,entity_id:input.id||id,actor_id:actor,before:before||null,after:after&&structuredClone(after),reason:'human correction '+op,result:'applied',applied_at:now});
 fillPlansFromWork(next,now);
 return {dataset:next,result:{ok:true,id:input.id||id,version:after?.version||null}};
}
// Plan dates follow actual work unless a plan or a person gave them (ADR 2026-12-14 §9).
// Empty plan start = first work day. A completed task's empty plan end = its completion day.
// A field a person set or cleared is never refilled. Mutates the dataset; history marks it automatic.
const dayOf=v=>typeof v!=='string'||!v?'':v.includes('T')?seoulDay(v):v.slice(0,10);
const personSet=(data,id,field)=>(data.history||[]).some(h=>h.entity_type==='tasks'&&h.entity_id===id&&h.actor_id!=='system'&&h.result!=='rejected'&&h.after&&field in h.after&&JSON.stringify(h.before?.[field]??null)!==JSON.stringify(h.after[field]??null));
function fillPlansFromWork(data,now){
 // A worklog a review answer hid is not a work day (view.cjs hides it the same way).
 const hidden=new Set((data.suppressions||[]).filter(s=>s.hidden===true&&!s.released_at&&s.target_type==='worklog').map(s=>s.target_id));
 for(const t of data.tasks||[]){
  if(t.merged_into||t.status==='cancelled')continue;
  // A date this function filled earlier keeps following the work; any other value is left alone.
  const auto=t.auto_plan||(t.plan_basis==='실제 작업일'?{start_date:t.start_date,...(t.status==='completed'?{due_date:t.due_date}:{})}:{}),own=k=>!t[k]||t[k]===auto[k];
  const days=(data.worklogs||[]).filter(w=>w.task_id===t.task_id&&w.performed_at_precision!=='unknown'&&!hidden.has(w.worklog_id)).map(w=>dayOf(w.performed_at)).filter(date).sort();
  const done=t.status==='completed'?dayOf(t.completed_at):'';
  const after={};
  const first=days[0]||done;
  if(first&&own('start_date')&&!personSet(data,t.task_id,'start_date')&&t.start_date!==first)after.start_date=first;
  // A start this function filled from work that is now hidden or gone is cleared, not kept.
  if(!first&&t.start_date&&t.start_date===auto.start_date&&!personSet(data,t.task_id,'start_date'))after.start_date=null;
  if(done&&own('due_date')&&!personSet(data,t.task_id,'due_date')&&t.due_date!==done)after.due_date=done;
  if(!done&&t.due_date&&t.due_date===auto.due_date&&!personSet(data,t.task_id,'due_date'))after.due_date=null;
  const s='start_date' in after?after.start_date:t.start_date,d=after.due_date||t.due_date;
  if(s&&d&&s>d){delete after.start_date;if(t.start_date&&t.start_date>d)delete after.due_date;}
  if(!Object.keys(after).length)continue;
  const before=Object.fromEntries(Object.keys(after).map(k=>[k,t[k]??null]));
  // No version bump: a correction applies only its own fields, so a filled date is never lost.
  const nextAuto={...auto,...after};if(after.due_date===null)delete nextAuto.due_date;if(after.start_date===null)delete nextAuto.start_date;
  Object.assign(t,after,{plan_basis:'실제 작업일',auto_plan:nextAuto});
  (data.history||=[]).push({change_id:'plan-from-work-'+t.task_id+'-'+now,entity_type:'tasks',entity_id:t.task_id,before,after,actor_id:'system',applied_at:now,result:'applied',reason:'계획 기간을 실제 작업일로 채움'});
 }
 return data;
}
module.exports={correct,fillPlansFromWork};
