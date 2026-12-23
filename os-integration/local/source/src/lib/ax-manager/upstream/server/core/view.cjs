const {adapt,performerIds}=require('../../src/adapter.js');
const visibility=require('../connectors/drive/visibility.cjs');
function makeView(snapshot){
  const data=structuredClone(snapshot);data.demoAsOf ||= new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
  data.tasks=data.tasks.filter(t=>!t.merged_into&&!t.split_into);
  // A review answer hides rows reversibly with a 'hidden' target suppression.
  const hidden=new Set((data.suppressions||[]).filter(s=>s.hidden===true&&!s.released_at).map(s=>s.target_type+':'+s.target_id));
  data.tasks=data.tasks.filter(t=>!hidden.has('task:'+t.task_id));
  data.worklogs=(data.worklogs||[]).filter(w=>!hidden.has('worklog:'+w.worklog_id));
  const visible=r=>[r.run_id,r.created_run_id].filter(Boolean).every(id=>data.runs.find(r=>r.run_id===id)?.state==='complete');
  for(const k of Object.keys(data))if(Array.isArray(data[k])&&k!=='runs')data[k]=data[k].filter(visible);
  const driveSources=new Map(data.sources.filter(s=>s.service==='drive').map(s=>[s.file_id,{availability:s.availability,file:s.retained_meta}]));
  data.sources=data.sources.map(s=>s.service==='drive'&&(s.availability!=='available'||visibility.hiddenAncestor(s.retained_meta,driveSources,s.account_scope))?{...s,title:'',retained_meta:undefined}:s);
  data.sources=data.sources.map(s=>s.retained_meta?{...s,retained_meta:{...s.retained_meta,folderPath:visibility.currentPath(s.retained_meta,driveSources,s.account_scope)}}:s);
  data.reviews=data.reviews.map(r=>{const e=data.sourceEvents.find(e=>e.event_key===r.event_key),source=data.sources.find(s=>s.source_key===(r.source_key||e?.source_key));if(source?.service!=='drive'&&!r.pilot)return r;return visibility.presentReview(r,source?{...source,file:driveSources.get(source.file_id)?.file}:null,driveSources,source?.account_scope);});
  const view=adapt({...data,reviews:data.reviews.map(r=>r.status==='decided'?{...r,status:'open'}:r)});
  const count=(rows,ids)=>{const m=new Map();for(const r of rows)for(const id of new Set(ids(r).filter(Boolean)))m.set(id,(m.get(id)||0)+1);return m;};
  const projectedLogs = new Map(view.projects.flatMap(p => p.tasks.flatMap(t => t.subtasks.map(s => [s.id, s]))));
  const taskCount=count(data.tasks,t=>[t.assignee_id,...(t.assigned_person_ids || []),...(t.explicit_assignee_ids || [])]),logCount=count(data.worklogs,performerIds);
  const connected=new Set((data.workspacePersons||[]).map(m=>m.person_id));
  return {...view,correctionData:{persons:data.persons.filter(p=>!p.merged_into).map(p=>({id:p.person_id,name:p.display_name,aliases:Array.isArray(p.aliases)?p.aliases:[],version:p.version||1,connected:connected.has(p.person_id)||String(p.person_id).startsWith('person-os-'),tasks:taskCount.get(p.person_id)||0,worklogs:logCount.get(p.person_id)||0})),tasks:data.tasks.map(t=>({id:t.task_id,project:t.project_id,owner:t.assignee_id,version:t.version||1})),worklogs:data.worklogs.map(w=>({id:w.worklog_id,owner:w.performer_id,owners:performerIds(w),...(projectedLogs.get(w.worklog_id)?.ownerBasis ? {ownerBasis:"task-assignment",assignmentIds:projectedLogs.get(w.worklog_id).assignmentIds} : {}),version:w.version||1})),reviews:data.reviews.map(r=>({id:r.review_id,version:r.version||1,status:r.status}))},decisions:data.reviews.filter(r=>r.status==='decided'),taskStates:data.tasks.map(t=>({id:t.task_id,status:t.status,version:t.version||1}))};
}
module.exports={makeView};
