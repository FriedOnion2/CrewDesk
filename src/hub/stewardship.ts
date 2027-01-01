import {createHash} from "node:crypto";
import {zonedParts} from "../shared/time.js";
import type {Task,DataRecord} from "../shared/types.js";
import type {Store} from "./store.js";
import type {Plan} from "./table.js";

function calendar(ms:number,tz?:string){
  const {y,mo,d}=zonedParts(ms,tz);
  return y*10000+mo*100+d;
}
// Find the actual local date boundary even on short or long DST days.
export function dayWindow(now:number,tz?:string){
  const day=calendar(now,tz);
  function boundary(lo:number,hi:number,after:number){
    while(hi-lo>1){
      const mid=Math.floor((hi+lo)/2);
      if(calendar(mid,tz)>after)hi=mid;
      else lo=mid;
    }
    return hi;
  }
  return {day,start:boundary(now-129600000,now,day-1),end:boundary(now,now+129600000,day)};
}

type Entry=DataRecord & {query?:string;topic?:string};
export function recordData(store:Store,group:string,item:DataRecord,topic?:string,plan?:Plan){
  const key="dataHistory:"+group;
  const rows=store.getSetting<Entry[]>(key)??[];
  const query=plan?createHash("sha256").update(JSON.stringify({...plan,exportCSV:false})).digest("hex"):undefined;
  const last=rows.find(r=>r.path===item.path);
  const previous=last&&last.hash!==item.hash?last.hash:undefined;
  const match=query&&topic&&item.member&&rows.find(r=>r.topic===topic&&r.query===query&&r.hash===item.hash&&
    r.member&&r.member!==item.member&&item.at-r.at>=0&&item.at-r.at<300000);
  const repeat=match?match.member:undefined;
  const row={...item,previous,repeat,query,topic};
  if(last&&rows[0]===last&&!previous&&last.member===item.member&&last.query===query&&last.topic===topic&&
    last.source===item.source&&last.task===item.task&&item.at-last.at<300000){
    last.at=item.at;
  }else rows.unshift(row);
  store.setSetting(key,rows.slice(0,160));
  return {previous,repeat};
}

const clean=(s:string)=>s.normalize("NFC").trim().replace(/\s+/g," ");
export function overlap(task:Task,tasks:Task[]){
  if(!task.ownerId||task.systemKind||task.reviewerId===task.ownerId)return;
  const title=clean(task.title),acceptance=clean(task.acceptance);
  const scope=JSON.stringify([...task.scopeGlobs].sort());
  return tasks.find(t=>t.id!==task.id&&t.topicId===task.topicId&&t.groupId===task.groupId&&t.ownerId&&
    t.ownerId!==task.ownerId&&!t.proposed&&!t.cancelled&&!t.systemKind&&t.status!=="done"&&
    t.reviewerId!==task.ownerId&&task.reviewerId!==t.ownerId&&
    scope===JSON.stringify([...t.scopeGlobs].sort())&&acceptance===clean(t.acceptance)&&
    (title===clean(t.title)||acceptance.length>=12&&task.scopeGlobs.length>0));
}
