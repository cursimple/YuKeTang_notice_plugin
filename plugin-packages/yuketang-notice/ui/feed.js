import {rainTools} from './diagnostics.js';
import {anchorOf,visibleFeedItems,itemDayKey,filterFeedItems,pendingCount,stateOfItem,statusCounts,hasTaskItems,isPendingItem,isIgnoredItem,ignoredFeedItems,snapshotClock,nextTaskDeadline,coursePendingCounts,itemBelongsToCourse} from './feed-model.js';
import {sdk,esc,icon,iconButton,sheet,segmented,bindSegmented,bannerHtml,openLightbox,toast,friendlyTime,pushBackHandler} from './shared.js';
import {COURSEWARE_PROGRESS_HINT,coursewareOfficialUrl} from './courseware-api.js';
import {sessionFetch} from './session-network.js';
import {lessonSlidesApi,formatTerm,filterCourses,courseColorIndex} from './lesson-slides-api.js';

const app=document.getElementById('app');
let snapshot=sdk.state,data=snapshot.data,month=null,selected='',type='',status='',view=data.host?.feed?.defaultView==='list'?'list':'month',syncing=false,error='';
let recheckingLogin = false;
let pageTimer=0,paneAnim='',pendingDelta=0;

// Top-level tab ('courses' is the default home tab; 'tasks' holds the original feed)
let mainTab = 'courses';
let mainAnim = '';
let coursesScrollY = 0;

// Course list & per-course courseware cache (cleared whenever account/site/session changes)
const fetcher = sessionFetch(sdk);
let sessionKey = '';
let courseStatus = 'idle'; // idle | loading | ready | error
let courseList = [];
let courseError = '';
let courseAuthExpired = false;
let courseQuery = '';
let courseScope = 'all'; // all | current | archived
let coursesController = null;
let pendingCountForCourse;

let activeCourse = null;
let releaseCourseBack = null;
let courseDetailTab = 'courseware'; // courseware | items
let coursewareFilter = 'all'; // all | lesson | cards
let coursewareQuery = '';
let courseDetailController = null;
const courseCache = new Map(); // courseId -> {status, items, page, more, error, authExpired}

const WEEK=['日','一','二','三','四','五','六'];
const manifest=()=>snapshot.manifest,tz=()=>snapshot.context?.timeZone||'Asia/Shanghai';
let readClock=snapshotClock(snapshot.context?.nowMillis),expiryTimer=0;
const now=()=>readClock();
let lastExpiryCheck=now();

function currentSessionKey(d = data){
 return `${d.loginState||''}|${d.sessionRevision||0}|${d.account?.id||''}|${d.settings?.site||''}`;
}

function resetCourseState(){
 coursesController?.abort(); coursesController = null;
 courseDetailController?.abort(); courseDetailController = null;
 courseStatus = 'idle'; courseList = []; courseError = ''; courseAuthExpired = false;
 courseQuery = ''; courseScope = 'all';
 courseCache.clear();
 if(activeCourse){
  activeCourse = null;
  releaseCourseBack?.(); releaseCourseBack = null;
 }
}

function courseApi(signal){
 return lessonSlidesApi({
  site: data.settings?.site,
  fetcher,
  signal,
  csrf: () => sdk.request('web.cookie', {name: 'csrftoken'}),
 });
}

function scheduleExpiry(){
 clearTimeout(expiryTimer);lastExpiryCheck=now();
 const deadline=nextTaskDeadline(data,lastExpiryCheck,manifest());if(deadline==null)return;
 expiryTimer=setTimeout(refreshAfterTime,Math.min(2147483647,Math.max(1,deadline-now()+10)));
}
function refreshAfterTime(){
 const at=now(),deadline=nextTaskDeadline(data,lastExpiryCheck,manifest());
 if(at<lastExpiryCheck||(deadline!=null&&deadline<=at)){const y=window.scrollY;render();window.scrollTo(0,y);}
 scheduleExpiry();
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshAfterTime();});
window.addEventListener('pagehide',()=>{
 clearTimeout(expiryTimer);
 if(coursesController){
  coursesController.abort();
  coursesController=null;
  courseStatus=courseList.length?'ready':'idle';
 }
 courseDetailController?.abort();
 courseDetailController=null;
});
window.addEventListener('pageshow',event=>{
 if(!event.persisted)return;
 scheduleExpiry();
 render();
 if(activeCourse&&!courseCache.has(activeCourse.id)&&!courseDetailController) loadCourseCourseware(activeCourse,{reset:true});
});

const today=()=>itemDayKey(now(),tz());
const types=()=>manifest().extension.feedTypes||[];
const anchor=x=>anchorOf(x,data.host?.feed?.dateSource,manifest());
const dayOf=x=>itemDayKey(anchor(x),tz());
const typeSpec=x=>types().find(t=>t.id===x.type);
const label=x=>x.category||typeSpec(x)?.label||'内容';
const allItems=()=>visibleFeedItems(data,now(),manifest());
const ignoredItems=()=>ignoredFeedItems(data,now(),manifest());
const items=()=>filterFeedItems(allItems(),{type,status},manifest());
const key=(y,m,d)=>`${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
const parts=k=>k.split('-').map(Number);
const weekdayOf=k=>{const [y,m,d]=parts(k);return WEEK[new Date(y,m-1,d).getDay()];};
const dateLabel=k=>{const [,m,d]=parts(k);return `${m}月${d}日`;};
const relDay=k=>{const t=today();if(k===t)return '今天';const [y,m,d]=parts(t),base=new Date(y,m-1,d);const [a,b,c]=parts(k);const diff=Math.round((new Date(a,b-1,c)-base)/86400000);return diff===1?'明天':diff===-1?'昨天':'';};
const when=ms=>friendlyTime(ms,tz(),now());
const fileSize=b=>b>=1048576?`${(b/1048576).toFixed(1)} MB`:`${Math.max(1,Math.round(b/1024))} KB`;
const stateOf=x=>stateOfItem(x,manifest());
const overdue=x=>stateOf(x)==='pending'&&x.dueAt&&x.dueAt<now();
/** Unread and read notices have explicit status labels. */
function stateTag(x){const s=stateOf(x);if(overdue(x))return ['pending','已逾期'];return {pending:['pending','待完成'],done:['done','已完成'],notice:['notice','未读'],old:['old','往期'],read:['read','已读']}[s];}
function typeIcon(x){if(x.category==='课件')return 'file';const map={homework:'edit',exam:'clock',announcement:'megaphone',notice:'info'};if(map[x.type])return map[x.type];return typeSpec(x)?.kind==='notice'?'bell':'file';}
const tile=x=>`<span class="type-tile ${stateOf(x)}">${icon(typeIcon(x))}</span>`;
function remain(ms){const d=ms-now(),a=Math.abs(d),h=a/3600000;const t=h<1?`${Math.max(1,Math.round(a/60000))} 分钟`:h<48?`${Math.round(h)} 小时`:`${Math.round(h/24)} 天`;return d>=0?`还剩 ${t}`:`已过 ${t}`;}
function ensureDate(){if(!month){const [y,m]=parts(today());month=new Date(y,m-1,1);selected=today();}}
async function request(command,payload){try{return await sdk.request(command,payload);}catch(e){error=e.message||'操作未完成';render();toast(error,'err');}}

function syncedTasksFor(course){
 return allItems().filter(x=>x.category!=='课件'&&itemBelongsToCourse(x,course))
  .sort((a,b)=>(anchor(b)||0)-(anchor(a)||0));
}

function header(signed){
 const title=esc(manifest().extension.title||'雨课堂');
 let sub;
 if(!signed)sub=`<span>${data.loginState==='expired'?'登录已过期':'未连接账号'}</span>`;
 else{const synced=data.lastSyncAt?`${when(data.lastSyncAt)} 同步`:'尚未同步',loading=syncing||(!data.lastSyncAt&&!data.lastError);sub=`<span>${esc(data.account?.name||'已连接')}</span><span>${loading?'正在同步…':esc(synced)}</span>`;}
 return `<header class="top feed-header"><div class="title-block"><h1>${title}</h1><div class="subline">${sub}</div></div>${signed?iconButton('sync','sync','同步课堂'):''}${iconButton('settings','settings','组件设置')}<button class="secondary toolbar-label" id="about" aria-label="关于组件">关于</button></header>`;
}
function bindHeader(){
 const b=document.getElementById('settings');if(b)b.onclick=()=>request('ui.settings');
 const s=document.getElementById('sync');
 if(s){
  const busy=syncing||(mainTab==='courses'&&courseStatus==='loading');
  s.className='icon-btn'+(busy?' syncing':'');
  s.disabled=syncing;
  s.setAttribute('aria-busy',String(busy));
  s.onclick=async()=>{
   syncing=true;error='';render();
   const jobs=[request('sync')];
   if(mainTab==='courses'||courseStatus!=='idle')jobs.push(loadCourses(true));
   const [r]=await Promise.all(jobs);
   syncing=false;render();
   if(r!==undefined&&!error)toast(r?.count!=null?`已同步 ${r.count} 条内容`:'同步完成');
  };
 }
 const about=document.getElementById('about');if(about)about.onclick=openAbout;
}

const tools=rainTools(()=>snapshot);
function openAbout(){tools.openAbout();}
const legend=()=>`<div class="legend" aria-label="颜色图例"><span><i class="dot pending"></i>待完成</span><span><i class="dot done"></i>已完成</span><span><i class="dot notice"></i>未读公告</span><span><i class="dot read"></i>已读 / 往期</span></div>`;
const skeletonList=()=>`<div class="skeleton skeleton-line" style="width:96px"></div><div class="skeleton skeleton-block" style="min-height:196px"></div>`;
const emptyState=(text,ic='inbox')=>`<div class="empty"><div class="orb">${icon(ic)}</div><p>${esc(text)}</p></div>`;

function loggedOut(){
 const expired=data.loginState==='expired';
 const recheck=expired&&data.account?.id;
 const checking = recheckingLogin ? ' disabled' : '';
 app.className='page';
 app.innerHTML=header(false)+`<div class="stagger" style="display:contents">`+
  `<section class="welcome${expired?' expired':''}" style="--i:0"><div class="orb">${icon(expired?'alert':'book')}</div><h2>${expired?'登录已过期':'连接你的雨课堂'}</h2><p>${expired?'重新登录后，课程课件、作业、考试和公告会继续同步和提醒。':'登录后，可按课程浏览全部课件，作业、考试和公告由课简整理和提醒。'}</p><button class="primary" id="login"${checking}>${icon(expired?'refresh':'link')}${expired?'重新登录':'登录雨课堂'}</button>${recheck?`<button class="secondary" id="recheck-login" aria-busy="${recheckingLogin}"${checking}>${recheckingLogin?'正在检查…':'检查已有登录'}</button>`:''}</section>`+
  `<p class="section-label" style="--i:1">登录后可以</p>`+
  `<div class="group perks" style="--i:2"><div class="row">${icon('book')}<div class="row-copy"><span>全部课程与课件</span><small>包含在读与已归档课程，支持搜索、预览和导出 PDF / 图片</small></div></div><div class="row">${icon('bell')}<div class="row-copy"><span>作业与截止提醒</span><small>老师发布作业、课件、考试或公告时通知你</small></div></div><div class="row">${icon('calendar')}<div class="row-copy"><span>月历与课表</span><small>按日期整理成月历，也能写进课表事务</small></div></div></div>`+
  (error?bannerHtml(error,'err'):'')+
  `<p class="footnote center" style="--i:3">使用手机验证码登录，课简不保存你的密码</p></div>`;
 const login=document.getElementById('login');
 login.onclick=()=>request('ui.login');
 const check=document.getElementById('recheck-login');
 if (check) check.onclick = recheckSavedLogin;
 bindHeader();
}

async function recheckSavedLogin() {
 if (recheckingLogin || data.loginState !== 'expired' || !data.account?.id) return;
 const expectedAccountId = data.account.id;
 recheckingLogin = true;
 error = '';
 render();
 try {
  const saved = await sdk.request('login.check', {navigate: false, expectedAccountId});
  if (saved?.loginState !== 'logged_in' || saved.account?.id !== expectedAccountId) {
   throw new Error('暂时无法确认已有登录');
  }
  toast('已有登录已恢复');
 } catch (failure) {
  error = failure.message || '暂时无法确认登录状态，请重试';
 } finally {
  recheckingLogin = false;
  if (data.loginState === 'expired') render();
 }
}

/* ==================== Courses Home ==================== */

async function loadCourses(force = false){
 if(data.loginState!=='logged_in')return;
 if(!force && (courseStatus==='loading'||courseStatus==='ready'))return;
 coursesController?.abort();
 const controller=new AbortController();
 coursesController=controller;
 const startedKey=currentSessionKey();
 const hadList=courseList.length>0;
 courseStatus='loading';
 courseError='';
 courseAuthExpired=false;
 if(!hadList && mainTab==='courses' && !activeCourse) updateCoursesRegion();
 const timeout=setTimeout(()=>controller.abort('timeout'),22000);
 try{
  const list=await courseApi(controller.signal).courses();
  if(coursesController!==controller||currentSessionKey()!==startedKey)return;
  courseList=list;
  courseStatus='ready';
  courseError='';
  courseAuthExpired=false;
  if(mainTab==='courses' && !activeCourse) updateCoursesRegion();
 }catch(err){
  if(coursesController!==controller||(controller.signal.aborted&&controller.signal.reason!=='timeout'))return;
  if(currentSessionKey()!==startedKey)return;
  courseStatus='error';
  courseError=controller.signal.aborted?'课程读取超时，请重试':(err.message||'课程列表读取失败，请重试');
  courseAuthExpired=Boolean(err.authExpired);
  if(hadList){
   courseStatus='ready';
   toast(courseError,'err');
  }
  if(mainTab==='courses' && !activeCourse) updateCoursesRegion();
 }finally{
  clearTimeout(timeout);
  if(coursesController===controller) coursesController=null;
  bindHeader();
 }
}

function coursePresentation(course){
 const tone=course.archived?'cc-archived':`cg${courseColorIndex(course.id)}`;
 const teacherName=course.teacher||'';
 const initial=(teacherName||course.name||'师').trim().charAt(0)||'师';
 const avatarHtml=`<span class="cc-avatar">${esc(initial)}${course.teacherAvatar?`<img src="${esc(course.teacherAvatar)}" alt="" loading="lazy" referrerpolicy="origin" data-soft-img>`:''}</span>`;
 const termText=course.archived?'往期归档':formatTerm(course.term);
 const classParts=[
  course.className&&course.className!==course.name?course.className:'',
  termText,
  course.studentsCount?`${course.studentsCount}人`:'',
 ].filter(Boolean);
 const statusTag=course.archived?'<span class="cc-tag arch">已归档</span>':course.isCurrentTerm?'<span class="cc-tag">在读</span>':'';
 const wmHtml=course.universityLogo?`<img class="cc-wm" src="${esc(course.universityLogo)}" alt="" loading="lazy" referrerpolicy="origin" data-soft-img>`:'';
 const meta=avatarHtml+`<span class="cc-meta">`+
  (teacherName?`<span class="cc-who">${esc(teacherName)}</span>`:'')+
  (classParts.length?classParts.map(part=>`<span class="cc-cls">${esc(part)}</span>`).join(' '):(!teacherName&&!activeCourse?'<span class="cc-cls">进入查看课件</span>':''))+
  `</span>`;
 return {tone,statusTag,wmHtml,meta};
}

function courseCardHtml(course){
 const {tone,statusTag,wmHtml,meta}=coursePresentation(course);
 const pending=pendingCountForCourse(course);
 const pendingTag=pending>0?`<span class="cc-tag pending">${pending} 待完成</span>`:'';
 return `<button type="button" class="course-card ${tone}${course.archived?' is-archived':''}" data-course-id="${esc(course.id)}">`+
  wmHtml+
  `<span class="cc-top"><h3 class="cc-name">${esc(course.name)}</h3>`+
  ((statusTag||pendingTag)?`<span class="cc-badges">${pendingTag}${statusTag}</span>`:'')+
  `</span>`+
  `<span class="cc-foot">${meta}<span class="cc-chev" aria-hidden="true">${icon('next')}</span></span>`+
  `</button>`;
}

function bindSoftImages(root){
 root?.querySelectorAll('img[data-soft-img]').forEach(img=>{
  img.addEventListener('error',()=>{
   // Retry once without Referer for third-party avatar CDNs (e.g. WeChat qlogo) before falling back.
   if(!img.dataset.retriedNoRef){
    img.dataset.retriedNoRef='1';
    img.referrerPolicy='no-referrer';
    const src=img.getAttribute('src');
    if(src){img.src=src;return;}
   }
   img.remove();
  });
 });
}

function coursesListHtml(){
 if(courseStatus==='loading'&&!courseList.length){
  return `<div class="course-cards"><div class="skeleton skeleton-block" style="min-height:76px"></div><div class="skeleton skeleton-block" style="min-height:76px"></div><div class="skeleton skeleton-block" style="min-height:76px"></div></div>`;
 }
 if(courseStatus==='error'&&!courseList.length){
  return `${bannerHtml(courseError,'err')}<div class="course-error-actions"><button type="button" class="secondary wide" id="course-retry">${icon('refresh')}重新加载</button>${courseAuthExpired?`<button type="button" class="primary wide" id="course-relogin">${icon('link')}重新登录</button>`:''}</div>`;
 }
 const filtered=filterCourses(courseList,{query:courseQuery,scope:courseScope});
 if(!courseList.length){
  return emptyState('暂未获取到课程，可点击右上角刷新重试','book');
 }
 if(!filtered.length){
  return `${emptyState('没有匹配的课程','search')}<button type="button" class="secondary wide" id="course-reset-filter">清空筛选</button>`;
 }
 return `<div class="course-cards">${filtered.map(courseCardHtml).join('')}</div>`;
}

function coursesFiltersHtml(){
 const activeCount=courseList.filter(c=>!c.archived).length;
 const archivedCount=courseList.length-activeCount;
 const chip=(value,text,n)=>`<button type="button" class="chip${courseScope===value?' on':''}" data-course-scope="${value}" aria-pressed="${courseScope===value}">${text}${courseList.length?` <span class="n">${n}</span>`:''}</button>`;
 return `<div class="filters" role="toolbar" aria-label="课程筛选">${chip('all','全部',courseList.length)}${chip('current','在读',activeCount)}${chip('archived','已归档',archivedCount)}</div>`;
}

function coursesPaneHtml(){
 return `<div class="search-bar" role="search">`+
  `<span class="search-ico" aria-hidden="true">${icon('search')}</span>`+
  `<input id="course-search" type="search" value="${esc(courseQuery)}" placeholder="搜索课程、班级或教师" aria-label="搜索课程" autocomplete="off" enterkeyhint="search">`+
  `<button type="button" class="icon-btn search-clear" id="course-search-clear" aria-label="清空搜索"${courseQuery?'':' hidden'}>${icon('close')}</button>`+
  `</div>`+
  `<div id="course-filters-region">${coursesFiltersHtml()}</div>`+
  `<div id="course-list-region">${coursesListHtml()}</div>`;
}

/** Update only the filter chips and course cards so search input focus and IME stay intact. */
function updateCoursesRegion(){
 const filtersBox=document.getElementById('course-filters-region');
 const listBox=document.getElementById('course-list-region');
 if(!filtersBox||!listBox){render();return;}
 filtersBox.innerHTML=coursesFiltersHtml();
 listBox.innerHTML=coursesListHtml();
 const clearBtn=document.getElementById('course-search-clear');
 if(clearBtn)clearBtn.hidden=!courseQuery;
 bindCoursesFilters(filtersBox);
 bindCoursesList(listBox);
}

function bindCoursesFilters(root){
 root.querySelectorAll('[data-course-scope]').forEach(btn=>{
  btn.onclick=()=>{
   const next=btn.dataset.courseScope;
   if(next===courseScope)return;
   courseScope=next;
   updateCoursesRegion();
  };
 });
}

function bindCoursesList(root){
 bindSoftImages(root);
 root.querySelectorAll('[data-course-id]').forEach(btn=>{
  btn.onclick=()=>{
   const picked=courseList.find(c=>c.id===btn.dataset.courseId);
   if(picked)openCourseDetail(picked);
  };
 });
 const retry=root.querySelector('#course-retry');
 if(retry)retry.onclick=()=>loadCourses(true);
 const relogin=root.querySelector('#course-relogin');
 if(relogin)relogin.onclick=()=>request('ui.login');
 const reset=root.querySelector('#course-reset-filter');
 if(reset)reset.onclick=()=>{
  courseQuery='';courseScope='all';
  const input=document.getElementById('course-search');
  if(input)input.value='';
  updateCoursesRegion();
 };
}

function bindCoursesPane(){
 const input=document.getElementById('course-search');
 const clear=document.getElementById('course-search-clear');
 if(input){
  input.oninput=()=>{
   courseQuery=input.value;
   if(clear)clear.hidden=!courseQuery;
   const listBox=document.getElementById('course-list-region');
   if(listBox){listBox.innerHTML=coursesListHtml();bindCoursesList(listBox);}
  };
 }
 if(clear){
  clear.onclick=()=>{
   courseQuery='';
   if(input){input.value='';input.focus();}
   clear.hidden=true;
   const listBox=document.getElementById('course-list-region');
   if(listBox){listBox.innerHTML=coursesListHtml();bindCoursesList(listBox);}
  };
 }
 const filtersBox=document.getElementById('course-filters-region');
 const listBox=document.getElementById('course-list-region');
 if(filtersBox)bindCoursesFilters(filtersBox);
 if(listBox)bindCoursesList(listBox);
}

/* ==================== Course Detail (Courseware & Related Tasks) ==================== */

function openCourseDetail(course){
 coursesScrollY=window.scrollY;
 activeCourse=course;
 courseDetailTab='courseware';
 coursewareFilter='all';
 coursewareQuery='';
 releaseCourseBack?.();
 releaseCourseBack=pushBackHandler(closeCourseDetail);
 render();
 window.scrollTo(0,0);
 const cached=courseCache.get(course.id);
 if(!cached||cached.status==='error') loadCourseCourseware(course,{reset:true});
}

function closeCourseDetail(){
 courseDetailController?.abort();
 courseDetailController=null;
 activeCourse=null;
 const rel=releaseCourseBack;
 releaseCourseBack=null;
 rel?.();
 render();
 window.scrollTo(0,coursesScrollY);
}

function mergedCoursewareItems(course, entry){
 const synced=new Map();
 for(const item of data.items||[]){
  if(item.category!=='课件')continue;
  const match=/^courseware:(\d+):(\d+)$/.exec(item.id||'');
  if(match&&match[1]===course.id&&!synced.has(match[2])) synced.set(match[2],item);
 }
 const merged=(entry?.items||[]).map(item=>{
  if(item.kind!=='cards'||!synced.has(item.id))return item;
  const card={...item,synced:synced.get(item.id)};
  synced.delete(item.id);
  return card;
 });
 for(const [cardId,item] of synced){
  merged.push({
   id: cardId,
   kind: 'cards',
   synced: item,
   title: item.title||'自学课件',
   time: item.publishAt||0,
   live: false,
  });
 }
 return merged;
}

async function loadCourseCourseware(course,{reset=false}={}){
 if(courseDetailController||activeCourse!==course)return;
 const existing=courseCache.get(course.id);
 const nextPage=reset?0:(existing?.page||0);
 const controller=new AbortController();
 courseDetailController=controller;
 const startedKey=currentSessionKey();
 const prevItems=reset?[]:(existing?.items||[]);
 updateCourseDetailRegion();
 const timeout=setTimeout(()=>controller.abort('timeout'),22000);
 try{
  const result=await courseApi(controller.signal).lessons(course,nextPage);
  if(courseDetailController!==controller||currentSessionKey()!==startedKey)return;
  const combined=[...new Map([...prevItems,...result.items].map(x=>[`${x.kind}:${x.id}`,x])).values()];
  courseCache.set(course.id,{
   status: 'ready',
   items: combined,
   page: nextPage+1,
   more: result.more,
   error: '',
   authExpired: false,
  });
 }catch(err){
  if(courseDetailController!==controller||(controller.signal.aborted&&controller.signal.reason!=='timeout'))return;
  if(currentSessionKey()!==startedKey)return;
  const message=controller.signal.aborted?'课件读取超时，请重试':(err.message||'课件读取失败，请重试');
  if(existing?.status==='ready'){
   toast(message,'err');
  }else{
   courseCache.set(course.id,{status:'error',items:prevItems,page:nextPage,more:false,error:message,authExpired:Boolean(err.authExpired)});
  }
 }finally{
  clearTimeout(timeout);
  if(courseDetailController===controller){
   courseDetailController=null;
   if(activeCourse===course&&currentSessionKey()===startedKey) updateCourseDetailRegion();
  }
 }
}

function coursewareRowHtml(item){
 const synced=item.synced;
 const isLesson=item.kind==='lesson';
 const tileState=item.live?'notice':synced?(synced.done?'done':'pending'):'';
 const ic=isLesson?(item.live?'clock':'file'):'book';
 const tag=item.live?['notice','上课中']:isLesson?['neutral','课堂 PPT']:synced?(synced.done?['done','已读完']:['pending','待阅读']):['done','自学课件'];
 const metaParts=[
  isLesson?(item.live?'下课后开放课件':'课堂幻灯片'):(synced?.summary||'自学课件'),
  item.time?when(item.time):'',
 ].filter(Boolean);
 return `<button type="button" class="item-row${synced?.done?' is-done':''}" data-cw-kind="${item.kind}" data-cw-id="${esc(item.id)}">`+
  `<span class="type-tile ${tileState}">${icon(ic)}</span>`+
  `<span class="row-copy"><h3>${esc(item.title)}</h3><span class="meta">${esc(metaParts.join(' '))}</span></span>`+
  `<span class="pill ${tag[0]}">${tag[1]}</span></button>`;
}

function courseDetailCoursewareBodyHtml(allMerged, entry){
 const loading=Boolean(courseDetailController);
 if(loading&&!allMerged.length){
  return `<div class="skeleton skeleton-block" style="min-height:220px"></div>`;
 }
 if(entry?.status==='error'&&!allMerged.length){
  return `${bannerHtml(entry.error,'err')}<div class="course-error-actions"><button type="button" class="secondary wide" id="cw-retry">${icon('refresh')}重新加载</button>${entry.authExpired?`<button type="button" class="primary wide" id="cw-relogin">${icon('link')}重新登录</button>`:''}</div>`;
 }
 const lessonCount=allMerged.filter(x=>x.kind==='lesson').length;
 const cardCount=allMerged.filter(x=>x.kind==='cards').length;
 const needle=coursewareQuery.trim().toLowerCase();
 const visible=allMerged.filter(x=>{
  if(coursewareFilter!=='all'&&x.kind!==coursewareFilter)return false;
  if(needle&&!String(x.title||'').toLowerCase().includes(needle))return false;
  return true;
 });
 const chips=(lessonCount>0&&cardCount>0)?`<div class="filters" role="toolbar" aria-label="课件类型筛选">`+
  `<button type="button" class="chip${coursewareFilter==='all'?' on':''}" data-cw-filter="all" aria-pressed="${coursewareFilter==='all'}">全部 <span class="n">${allMerged.length}</span></button>`+
  `<button type="button" class="chip${coursewareFilter==='lesson'?' on':''}" data-cw-filter="lesson" aria-pressed="${coursewareFilter==='lesson'}">课堂 PPT <span class="n">${lessonCount}</span></button>`+
  `<button type="button" class="chip${coursewareFilter==='cards'?' on':''}" data-cw-filter="cards" aria-pressed="${coursewareFilter==='cards'}">自学课件 <span class="n">${cardCount}</span></button>`+
  `</div>`:'';
 const listHtml=visible.length
  ? `<div class="group">${visible.map(coursewareRowHtml).join('')}</div>`
  : (needle||coursewareFilter!=='all')
   ? `${emptyState('没有匹配的课件','search')}<button type="button" class="secondary wide" id="cw-reset-filter">显示全部课件</button>`
   : emptyState('这门课程暂未找到课件','book');
 const moreHtml=entry?.more
  ? `<button type="button" class="secondary wide" id="cw-more"${loading?' disabled':''}>${loading?'正在加载…':'继续加载更多'}</button>`
  : '';
 return `${chips}${listHtml}${moreHtml}`;
}

function renderCourseDetail(){
 const course=activeCourse;
 const entry=courseCache.get(course.id);
 const loading=Boolean(courseDetailController);
 const relatedTasks=syncedTasksFor(course);
 if(!relatedTasks.length) courseDetailTab='courseware';
 const {tone,wmHtml,meta,statusTag}=coursePresentation(course);
 const allMerged=mergedCoursewareItems(course,entry);
 const showSearch=courseDetailTab==='courseware'&&(allMerged.length>=5||Boolean(coursewareQuery));
 app.className='page feed-page';
 app.innerHTML=`<header class="top course-detail-header">`+
  iconButton('course-back','back','返回课程列表')+
  `<div class="title-block"><h1>${esc(course.name)}</h1></div>`+
  `<button class="icon-btn${loading?' syncing':''}" id="course-refresh" aria-label="刷新课程课件" aria-busy="${loading}"${loading?' disabled':''}>${icon('refresh')}</button>`+
  `</header>`+
  `<section class="course-banner ${tone}${course.archived?' is-archived':''}" aria-label="课程信息">`+
  wmHtml+
  `<div class="cc-foot">${meta}${statusTag}`+
  `</div></section>`+
  (relatedTasks.length?segmented('course-seg',[{id:'courseware',label:'课件',icon:'book'},{id:'items',label:'作业与公告',icon:'edit',badge:String(relatedTasks.length)}],courseDetailTab):'')+
  (showSearch?`<div class="search-bar" role="search"><span class="search-ico" aria-hidden="true">${icon('search')}</span><input id="courseware-search" type="search" value="${esc(coursewareQuery)}" placeholder="搜索本课程课件" aria-label="搜索本课程课件" autocomplete="off" enterkeyhint="search"><button type="button" class="icon-btn search-clear" id="courseware-search-clear" aria-label="清空搜索"${coursewareQuery?'':' hidden'}>${icon('close')}</button></div>`:'')+
  `<div class="pane" id="course-detail-region">${courseDetailTab==='courseware'?courseDetailCoursewareBodyHtml(allMerged,entry):`<div class="group">${relatedTasks.map(itemRow).join('')}</div>`}</div>`;
 bindSoftImages(app);

 document.getElementById('course-back').onclick=closeCourseDetail;
 document.getElementById('course-refresh').onclick=()=>loadCourseCourseware(course,{reset:true});
 if(relatedTasks.length){
  bindSegmented(app,'course-seg',v=>{
   if(v===courseDetailTab)return;
   courseDetailTab=v;
   renderCourseDetail();
  });
 }
 const cwInput=document.getElementById('courseware-search');
 const cwClear=document.getElementById('courseware-search-clear');
 if(cwInput){
  cwInput.oninput=()=>{
   coursewareQuery=cwInput.value;
   if(cwClear)cwClear.hidden=!coursewareQuery;
   updateCourseDetailListOnly();
  };
 }
 if(cwClear){
  cwClear.onclick=()=>{
   coursewareQuery='';
   if(cwInput){cwInput.value='';cwInput.focus();}
   cwClear.hidden=true;
   updateCourseDetailListOnly();
  };
 }
 bindCourseDetailRegion(allMerged);
}

function updateCourseDetailListOnly(){
 const region=document.getElementById('course-detail-region');
 if(!region||!activeCourse)return;
 const entry=courseCache.get(activeCourse.id);
 const allMerged=mergedCoursewareItems(activeCourse,entry);
 region.innerHTML=courseDetailCoursewareBodyHtml(allMerged,entry);
 bindCourseDetailRegion(allMerged);
}

function updateCourseDetailRegion(){
 if(!activeCourse)return;
 const cwInput=document.getElementById('courseware-search');
 const entry=courseCache.get(activeCourse.id);
 const allMerged=mergedCoursewareItems(activeCourse,entry);
 const shouldShowSearch=courseDetailTab==='courseware'&&(allMerged.length>=5||Boolean(coursewareQuery));
 // Rebuild full detail view only if search bar presence needs to change; otherwise update region in place.
 if(Boolean(cwInput)!==shouldShowSearch){
  renderCourseDetail();
  return;
 }
 const region=document.getElementById('course-detail-region');
 if(!region){renderCourseDetail();return;}
 const refBtn=document.getElementById('course-refresh');
 const loading=Boolean(courseDetailController);
 if(refBtn){refBtn.classList.toggle('syncing',loading);refBtn.disabled=loading;refBtn.setAttribute('aria-busy',String(loading));}
 region.innerHTML=courseDetailTab==='courseware'
  ? courseDetailCoursewareBodyHtml(allMerged,entry)
  : `<div class="group">${syncedTasksFor(activeCourse).map(itemRow).join('')}</div>`;
 bindCourseDetailRegion(allMerged);
}

function bindCourseDetailRegion(allMerged){
 const region=document.getElementById('course-detail-region');
 if(!region||!activeCourse)return;
 const course=activeCourse;
 region.querySelectorAll('[data-cw-filter]').forEach(btn=>{
  btn.onclick=()=>{
   const next=btn.dataset.cwFilter;
   if(next===coursewareFilter)return;
   coursewareFilter=next;
   updateCourseDetailListOnly();
  };
 });
 region.querySelectorAll('[data-cw-id]').forEach(btn=>{
  btn.onclick=async()=>{
   const kind=btn.dataset.cwKind,id=btn.dataset.cwId;
   const target=allMerged.find(x=>x.kind===kind&&x.id===id);
   if(!target)return;
   btn.disabled=true;
   try{
    const mod=await import('./lesson-slides.js');
    if(!activeCourse||activeCourse.id!==course.id)return;
    if(target.kind==='cards'){
     mod.openCardCoursewareSheet(course,target,target.synced||null);
    }else{
     mod.openLessonSheet(course,target);
    }
   }catch(err){
    toast(err.message||'课件打开失败','err');
   }finally{
    if(btn.isConnected)btn.disabled=false;
   }
  };
 });
 const more=region.querySelector('#cw-more');
 if(more)more.onclick=()=>loadCourseCourseware(course);
 const retry=region.querySelector('#cw-retry');
 if(retry)retry.onclick=()=>loadCourseCourseware(course,{reset:true});
 const relogin=region.querySelector('#cw-relogin');
 if(relogin)relogin.onclick=()=>request('ui.login');
 const reset=region.querySelector('#cw-reset-filter');
 if(reset)reset.onclick=()=>{
  coursewareFilter='all';coursewareQuery='';
  const input=document.getElementById('courseware-search');
  if(input)input.value='';
  const clear=document.getElementById('courseware-search-clear');
  if(clear)clear.hidden=true;
  updateCourseDetailListOnly();
 };
 bindItems(region);
}

/* ==================== Main Render & Tasks Tab ==================== */

function tasksSectionHtml(){
 const available=allItems(),scoped=available.filter(x=>!type||x.type===type);
 const choices=types().filter(t=>available.some(x=>x.type===t.id));
 const showStatus=hasTaskItems(scoped,manifest()),counts=statusCounts(scoped,manifest());
 if(!showStatus)status='';
 const chip=(attr,value,on,text,n)=>`<button type="button" class="chip${on?' on':''}" data-${attr}="${esc(value)}" aria-pressed="${on}">${text}${n!=null?` <span class="n">${n}</span>`:''}</button>`;
 const filters=(choices.length>1||showStatus)?`<div class="filters" role="toolbar" aria-label="筛选">`+
  (choices.length>1?chip('type','',!type,'全部')+choices.map(t=>chip('type',t.id,type===t.id,esc(t.label))).join(''):'')+
  (showStatus?(choices.length>1?'<span class="sep"></span>':'')+chip('status','pending',status==='pending','未完成',counts.pending)+chip('status','done',status==='done','已完成',counts.done):'')+
  `</div>`:'';
 return pendingCard()+
  `<button class="nav-row ignored-entry" id="ignored">${icon('inbox')}<span class="row-copy">已忽略</span><span class="muted">${ignoredItems().length} 项</span>${icon('next')}</button>`+
  segmented('view-seg',[{id:'month',label:'月历',icon:'calendar'},{id:'list',label:'列表',icon:'list'}],view)+
  filters+(data.lastError?bannerHtml(data.lastError,'err'):'')+
  `<div class="pane" id="pane">${view==='month'?monthPane():listPane(available)}</div>`;
}

function render(){
 if(data.loginState!=='logged_in')return loggedOut();
 if(activeCourse)return renderCourseDetail();
 ensureDate();
 const isTaskList=mainTab==='tasks'&&view==='list';
 const keepScroll=isTaskList?app.querySelector('.list-scroll')?.scrollTop:null;
 // Preserve search input focus if already typing in the courses tab.
 const activeEl=document.activeElement;
 const keepCourseSearch=mainTab==='courses'&&activeEl?.id==='course-search';
 const selStart=keepCourseSearch?activeEl.selectionStart:null;
 const selEnd=keepCourseSearch?activeEl.selectionEnd:null;

 app.className='page feed-page'+(isTaskList?' list-mode':'');
 const visible=allItems();
 const pending=pendingCount(visible,manifest());
 if(mainTab==='courses')pendingCountForCourse=coursePendingCounts(visible,manifest());
 const mainTabs=segmented('main-seg',[
  {id:'courses',label:'课程',icon:'book'},
  {id:'tasks',label:'作业',icon:'edit',badge:pending>0?(pending>99?'99+':String(pending)):''},
 ],mainTab);
 app.innerHTML=header(true)+
  `<div class="main-tabs">${mainTabs}</div>`+
  `<div class="main-pane" id="main-pane">${mainTab==='courses'?coursesPaneHtml():tasksSectionHtml()}</div>`;

 bindHeader();
 bindSegmented(app,'main-seg',v=>{
  if(v===mainTab)return;
  mainAnim=v==='tasks'?'pane-in-r':'pane-in-l';
  mainTab=v;
  render();
 });

 if(mainTab==='courses'){
  bindCoursesPane();
  if(courseStatus==='idle') loadCourses();
  if(keepCourseSearch){
   const input=document.getElementById('course-search');
   if(input){input.focus({preventScroll:true});if(selStart!=null)input.setSelectionRange?.(selStart,selEnd);}
  }
 }else{
  bindSegmented(app,'view-seg',v=>{if(v===view)return;paneAnim=v==='list'?'pane-in-r':'pane-in-l';view=v;render();});
  app.querySelectorAll('[data-type]').forEach(b=>b.onclick=()=>{type=b.dataset.type;render();});
  app.querySelectorAll('[data-status]').forEach(b=>b.onclick=()=>{status=status===b.dataset.status?'':b.dataset.status;render();});
  app.querySelectorAll('[data-pending]').forEach(b=>b.onclick=openPending);
  document.getElementById('ignored').onclick=openIgnored;
  bindMonth();bindItems(app);
  if(keepScroll!=null&&!paneAnim){const l=app.querySelector('.list-scroll');if(l)l.scrollTop=keepScroll;}
  if(paneAnim){const p=document.getElementById('pane');const cls=paneAnim;paneAnim='';if(p){p.classList.add(cls);p.addEventListener('animationend',()=>p.classList.remove(cls),{once:true});}}
 }

 if(mainAnim){
  const mp=document.getElementById('main-pane');
  const cls=mainAnim;mainAnim='';
  if(mp){mp.classList.add(cls);mp.addEventListener('animationend',()=>mp.classList.remove(cls),{once:true});}
 }
}

function byDay(){const by={};items().forEach(x=>{const k=dayOf(x);(by[k]??=[]).push(x);});Object.values(by).forEach(l=>l.sort((a,b)=>anchor(a)-anchor(b)));return by;}
function monthPane(){
 const by=byDay(),y=month.getFullYear(),m=month.getMonth(),first=(new Date(y,m,1).getDay()+6)%7,total=new Date(y,m+1,0).getDate();
 let cells='<span></span>'.repeat(first);
 for(let d=1;d<=total;d++){
  const k=key(y,m,d),entries=by[k]||[],wd=(first+d-1)%7;
  const dots=entries.slice(0,3).map(x=>`<i class="dot ${stateOf(x)}"></i>`).join('');
  cells+=`<button class="day${wd>4?' weekend':''}${k===today()?' today':''}${k===selected?' selected':''}${entries.length?' has':''}" data-day="${k}" aria-label="${m+1}月${d}日，${entries.length}项内容" aria-pressed="${k===selected}"><span class="num">${d}</span><span class="dots">${dots}</span></button>`;
 }
 const [ty,tm]=parts(today()),atToday=ty===y&&tm===m+1&&selected===today();
 return `<section class="calendar" aria-label="整月日历"><div class="cal-head"><h2>${y}年${m+1}月</h2><button class="today-chip" id="today"${atToday?' hidden':''}>回到今天</button>${iconButton('prev','prev','上个月')}${iconButton('next','next','下个月')}</div>`+
  `<div class="weekdays">${['一','二','三','四','五','六','日'].map((x,i)=>`<span class="weekday${i>4?' weekend':''}">${x}</span>`).join('')}</div><div class="days-view" id="days-view"><div class="days">${cells}</div></div>${legend()}</section>`+
  dayInline(by[selected]||[],selected,false);
}
function bindMonth(){
 app.querySelectorAll('[data-day]').forEach(b=>b.onclick=()=>selectDay(b.dataset.day));
 document.getElementById('prev')?.addEventListener('click',()=>flip(-1));
 document.getElementById('next')?.addEventListener('click',()=>flip(1));
 document.getElementById('today')?.addEventListener('click',()=>{clearTimeout(pageTimer);pageTimer=0;pendingDelta=0;const [y,m]=parts(today()),cur=month;month=new Date(y,m-1,1);const delta=(month.getFullYear()-cur.getFullYear())*12+month.getMonth()-cur.getMonth();if(delta){month=cur;flip(delta,today());}else selectDay(today());});
 document.getElementById('selected')?.addEventListener('click',()=>openDay(selected));
}
/** Update selection and date content locally so transitions do not restart the whole page. */
function selectDay(k){
 if(k===selected)return;selected=k;
 app.querySelectorAll('[data-day]').forEach(b=>{const on=b.dataset.day===k;b.classList.toggle('selected',on);b.setAttribute('aria-pressed',String(on));});
 const t=document.getElementById('today');if(t){const [y,m]=parts(today());t.hidden=k===today()&&month.getFullYear()===y&&month.getMonth()===m-1;}
 const old=document.getElementById('day-inline');
 if(old){old.outerHTML=dayInline(byDay()[k]||[],k,true);const fresh=document.getElementById('day-inline');bindItems(fresh);fresh.querySelector('#selected')?.addEventListener('click',()=>openDay(selected));}
}
function flip(delta,target){
 if(pageTimer){clearTimeout(pageTimer);pageTimer=0;const d=pendingDelta;pendingDelta=0;stepMonth(d);}
 const pane=app.querySelector('#days-view');
 if(!pane){stepMonth(delta,target);return;}
 pane.classList.remove('slide-out-l','slide-out-r','slide-in-l','slide-in-r');
 pane.classList.add(delta>0?'slide-out-l':'slide-out-r');
 pendingDelta=delta;
 pageTimer=setTimeout(()=>{
  pageTimer=0;pendingDelta=0;stepMonth(delta,target);
  const fresh=app.querySelector('#days-view');
  if(fresh){fresh.classList.add(delta>0?'slide-in-r':'slide-in-l');void fresh.offsetWidth;fresh.classList.remove('slide-in-r','slide-in-l');}
 },140);
}
function stepMonth(delta,target){
 const y=month.getFullYear(),m=month.getMonth();month=new Date(y,m+delta,1);
 const [ty,tm]=parts(today());
 selected=target||(month.getFullYear()===ty&&month.getMonth()===tm-1?today():key(month.getFullYear(),month.getMonth(),1));
 render();
}
function dayInline(entries,k,swap){
 const rel=relDay(k);
 const head=`<div class="day-inline-head"><strong>${dateLabel(k)} 周${weekdayOf(k)} ${rel}</strong><span>${entries.length?`${entries.length} 项`:''}</span></div>`;
 const body=entries.length?`<div class="group day-body">${entries.slice(0,4).map(x=>itemRow(x)).join('')}${entries.length>4?`<button class="day-more" id="selected">查看这天全部 ${entries.length} 项${icon('next')}</button>`:''}</div>`
  :`<div class="day-empty day-body">${icon('inbox')}这一天没有安排</div>`;
 return `<section class="day-inline${swap?' swap':''}" id="day-inline">${head}${body}</section>`;
}

function listPane(available){
 const by=byDay(),keys=Object.keys(by).sort().reverse();
 const fresh=available.length===0&&!data.lastSyncAt;
 const warming=fresh&&!data.lastError;
 let html;
 if(!keys.length)html=(syncing||warming)?skeletonList():emptyState(data.lastSyncAt?(type||status?'没有符合筛选条件的内容':'还没有课堂内容'):'同步未完成，点击右上角重试',data.lastSyncAt?'inbox':'sync');
 else{const t=today();let i=0;html=keys.map(k=>`<section class="list-day" style="--i:${Math.min(i++,8)}"><div class="list-heading${k<t?' past':''}">${dateLabel(k)} 周${weekdayOf(k)} ${relDay(k)}<small>${by[k].length} 项</small></div><div class="group">${by[k].map(itemRow).join('')}</div></section>`).join('');}
 return `<div class="list-scroll${paneAnim?'':' stagger'}">${html}</div>`;
}

function itemRow(x){
 const s=stateOf(x),[cls,text]=stateTag(x);
 const due=x.dueAt?`${s==='pending'&&x.dueAt-now()<86400000&&x.dueAt>now()?`<b>${esc(when(x.dueAt))} 截止</b>`:`截止 ${esc(when(x.dueAt))}`}`:(x.startAt?`开始 ${esc(when(x.startAt))}`:'');
 const meta=[esc(label(x)),esc(x.course||'')].filter(Boolean).join(' ');
 return `<button class="item-row${s==='done'||s==='read'?' is-done':''}${x.historical?' is-old':''}" data-item="${esc(x.id)}">${tile(x)}<span class="row-copy"><h3>${esc(x.title||label(x))}</h3><span class="meta">${meta}</span></span>${text?`<span class="pill ${cls}">${text}</span>`:''}${due?`<span class="item-time">${due}</span>`:''}</button>`;
}
function bindItems(root){root?.querySelectorAll('[data-item]').forEach(b=>b.onclick=()=>{const item=data.items.find(x=>x.id===b.dataset.item);if(item)openItem(item);});}
function pendingList(){return allItems().filter(x=>isPendingItem(x,manifest())).sort((a,b)=>((a.dueAt??a.startAt??Infinity)-(b.dueAt??b.startAt??Infinity))||anchor(a)-anchor(b));}
function pendingCard(){
 if(!data.lastSyncAt&&!allItems().length)return `<div class="pending-card"><span class="tile">${data.lastError?icon('sync'):'<span class="spinner"></span>'}</span><span class="row-copy"><span>${data.lastError?'课堂内容尚未同步':'正在同步课堂内容'}</span></span></div>`;
 const list=pendingList(),n=pendingCount(allItems(),manifest());
 if(!n)return `<button class="pending-card clear" data-pending><span class="tile">${icon('check')}</span><span class="row-copy"><span>作业、课件和考试都完成了</span><small>有新内容发布时会提醒你</small></span><span class="chevron">${icon('next')}</span></button>`;
 const next=list.find(x=>x.dueAt&&x.dueAt>now());
 const late=list.filter(overdue).length;
 const sub=next?`<span class="next-due">截止 ${esc(when(next.dueAt))}</span>`:late?`${late} 项已过截止时间`:'查看待完成的作业、课件和考试';
 return `<button class="pending-card" data-pending><span class="tile">${n>99?'99+':n}</span><span class="row-copy"><span>${n} 项待完成</span><small style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${sub}</small></span><span class="chevron">${icon('next')}</span></button>`;
}

const fileExt=n=>{const m=/\.([a-z0-9]{1,6})$/i.exec(n||'');return m?m[1].toUpperCase():'';};
async function busyButton(b,run){if(b.disabled)return;const html=b.innerHTML;b.disabled=true;b.innerHTML=`<span class="spinner"></span>${b.textContent.trim()}`;try{await run();}finally{b.disabled=false;if(b.isConnected&&b.querySelector('.spinner'))b.innerHTML=html;}}
function markDownloaded(btn,entry){btn.className='secondary small done';btn.innerHTML=`${icon('file')}打开`;btn.dataset.saved=entry.id;btn.setAttribute('aria-label','打开已下载的文件');}
async function bindAttachments(root,files){
 root.querySelectorAll('[data-preview]').forEach(b=>b.onclick=()=>busyButton(b,async()=>{try{await sdk.request('media.open',{url:files[b.dataset.preview].url});}catch(err){toast(err.message||'预览失败，请重试','err');}}));
 root.querySelectorAll('[data-download]').forEach(b=>b.onclick=()=>{
  if(b.dataset.saved)return busyButton(b,async()=>{try{await sdk.request('media.openSaved',{id:b.dataset.saved});}catch(err){toast(err.message||'打开失败','err');delete b.dataset.saved;b.className='tonal small';b.innerHTML=`${icon('download')}下载`;}});
  busyButton(b,async()=>{try{const entry=await sdk.request('media.download',{url:files[b.dataset.download].url});toast('已下载');markDownloaded(b,entry);}catch(err){toast(err.message||'下载失败，请重试','err');}});
 });
 try{const saved=await sdk.request('media.downloads');(saved||[]).forEach(entry=>{const n=files.findIndex(f=>f.url===entry.url);const btn=n>=0&&root.querySelector(`[data-download="${n}"]`);if(btn)markDownloaded(btn,entry);});}catch{}
}

function openDay(k){
 const entries=byDay()[k]||[];
 sheet(`${dateLabel(k)} 周${weekdayOf(k)}`,entries.length?`<div class="group stagger">${entries.map((x,i)=>itemRow(x).replace('<button ',`<button style="--i:${i}" `)).join('')}</div>`:emptyState('这一天没有安排'),root=>bindItems(root));
}
function openPending(){
 const list=pendingList();
 sheet(`待完成 ${list.length} 项`,list.length?`<p class="section-label">按截止时间排序</p><div class="group stagger">${list.map((x,i)=>itemRow(x).replace('<button ',`<button style="--i:${i}" `)).join('')}</div>`:emptyState('没有待完成的作业、课件和考试','check'),root=>bindItems(root));
}
function fact(ic,name,value,note='',urgent=false){return `<div class="row">${icon(ic)}<span class="row-copy"><small>${name}</small><span>${esc(value)}</span></span>${note?`<span class="fact-note${urgent?' urgent':''}">${esc(note)}</span>`:''}</div>`;}
function openIgnored(){
 const list=ignoredItems();
 sheet(`已忽略 ${list.length} 项`, `<p class="muted">这些内容不会出现在待完成小组件或提醒中。点开详情可恢复。</p>`+
  (list.length?`<div class="group">${list.map(itemRow).join('')}</div>`:emptyState('没有已忽略的内容','inbox')), root=>bindItems(root));
}

function openItem(x){
 const s=stateOf(x),[cls,text]=stateTag(x),body=x.content||x.summary||'';
 const facts=[];
 if(x.dueAt)facts.push(fact('clock','截止时间',when(x.dueAt),s==='pending'?remain(x.dueAt):'',s==='pending'&&x.dueAt-now()<86400000));
 if(x.startAt)facts.push(fact('calendar','开始时间',when(x.startAt),!x.dueAt&&x.startAt>now()?remain(x.startAt):''));
 if(x.publishAt)facts.push(fact('megaphone','发布时间',when(x.publishAt)));
 if(x.author)facts.push(fact('user','发布人',x.author));
 const images=x.images||[],files=x.attachments||[];
 sheet(label(x),
  `<div class="detail-head">${tile(x)}<div class="row-copy"><h2 class="detail-title">${esc(x.title||label(x))}</h2>${x.course?`<div class="muted">${esc(x.course)}</div>`:''}</div></div>`+
  ((text||x.historical)?`<div class="detail-tags">${text?`<span class="pill ${cls}">${text}</span>`:''}${x.historical&&s!=='old'?'<span class="pill old">往期</span>':''}</div>`:'')+
  (facts.length?`<div class="group facts">${facts.join('')}</div>`:'')+
  (body?`<div class="body">${esc(body)}</div>`:'')+
  (x.category==='课件'?`<p class="footnote">${esc(COURSEWARE_PROGRESS_HINT)}</p><div class="courseware-actions"><button class="primary" id="official-courseware">前往雨课堂</button><button class="secondary" id="read-courseware">预览课件</button></div>`:'')+
  (images.length?`<p class="section-label">${images.length} 张图片</p><div class="media-grid">${images.map(i=>`<img class="media" src="${esc(i.url)}" alt="${esc(i.name||'公告图片')}" role="button" tabindex="0" aria-label="${esc(i.name||'公告图片')}，点击放大" loading="lazy">`).join('')}</div>`:'')+
  (files.length?`<p class="section-label">${files.length} 个附件</p><div class="group">${files.map((a,n)=>`<div class="att" data-att="${n}"><div class="att-head"><span class="type-tile">${icon('file')}</span><span class="row-copy"><span class="att-name">${esc(a.name||'附件')}</span><small class="att-meta">${[fileExt(a.name),a.size?fileSize(a.size):''].filter(Boolean).join(' ')||'附件'}</small></span></div><div class="att-actions"><button class="tonal small" data-preview="${n}">${icon('eye')}预览</button><button class="secondary small" data-download="${n}">${icon('download')}下载</button></div></div>`).join('')}</div>`:'')+
  (!body&&!images.length&&!files.length?`<p class="footnote center">这条内容没有正文</p>`:''),
  root=>{
   const close=root.querySelector('#sheet-close');
   const controls=document.createElement('div');controls.className='detail-actions';
   const ignored=isIgnoredItem(x,data,now(),manifest());
   const ignore=document.createElement('button');ignore.className='secondary small';ignore.textContent=ignored?'恢复':'忽略';
   ignore.onclick=async()=>{
    if(ignore.disabled)return;ignore.disabled=true;
    try {const saved=await sdk.request('item.ignore',{itemId:x.id,ignored:!ignored});data=saved;snapshot={...snapshot,data:saved};render();openItem(saved.items.find(i=>i.id===x.id)||x);toast(ignored?'已恢复':'已忽略，可在已忽略列表恢复');}
    catch(e){ignore.disabled=false;toast(e.message,'err');}
   };
   controls.append(ignore);close.before(controls);
   if(ignored){const hint=document.createElement('p');hint.className='banner info';hint.textContent='已忽略，不会出现在待完成小组件和提醒中。';root.querySelector('.sheet-body').prepend(hint);}
   bindAttachments(root,files);
   const official=root.querySelector('#official-courseware');
   if(official)official.onclick=()=>busyButton(official,async()=>{try{await sdk.request('ui.openExternal',{url:coursewareOfficialUrl(x,data.settings?.site)});}catch(e){toast(e.message||'雨课堂打开失败，请重试','err');}});
   const read=root.querySelector('#read-courseware');
   if(read)read.onclick=()=>busyButton(read,async()=>{try{const {openCoursewareReader}=await import('./courseware-reader.js');openCoursewareReader(x);}catch(e){toast(e.message||'课件预览打开失败，请重试','err');}});
   root.querySelectorAll('img.media').forEach((im,idx)=>{im.addEventListener('click',()=>openLightbox(images,idx));im.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openLightbox(images,idx);}});});
   root.querySelectorAll('img.media').forEach(i=>i.onerror=()=>{const b=document.createElement('button');b.className='secondary wide';b.innerHTML=`${icon('refresh')}图片加载失败，点击重试`;i.replaceWith(b);b.onclick=()=>{b.replaceWith(i);i.src=i.getAttribute('src');};});
  });
}

let widgetAboutOpened=false;
sdk.subscribe(value=>{
 const wasLogin=data.loginState;
 snapshot=value;
 data=value.data;
 readClock=snapshotClock(value.context?.nowMillis);
 const nextSessionKey=currentSessionKey(data);
 if(nextSessionKey!==sessionKey){
  sessionKey=nextSessionKey;
  resetCourseState();
 }
 if(wasLogin!==data.loginState&&data.loginState!=='logged_in'){
  document.getElementById('sheet')?.remove();
 }
 render();
 scheduleExpiry();
 if(value.context?.widgetAbout&&!widgetAboutOpened){widgetAboutOpened=true;setTimeout(openAbout,0);}
});
