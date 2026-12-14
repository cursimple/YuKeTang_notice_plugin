// Pure calendar and filtering tests cover visible content and state colors.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterFeedItems, pendingCount, stateOfItem, stateLabelOf, coursePendingCounts, itemBelongsToCourse,
  statusCounts, hasTaskItems, kindOf, anchorOf, visibleFeedItems, itemDayKey,
} from "../plugin-packages/yuketang-notice/ui/feed-model.js";

const MANIFEST = {
  extension: {
    feedTypes: [
      { id: "homework", label: "作业", kind: "task" },
      { id: "exam", label: "考试", kind: "task" },
      { id: "announcement", label: "公告", kind: "notice" },
    ],
  },
};

const item = (over = {}) => ({
  id: "x", type: "homework", title: "作业", done: false, historical: false, ...over,
});


test("kindOf：认清单声明的语义，不靠类型名猜", () => {
  assert.equal(kindOf("homework", MANIFEST), "task");
  assert.equal(kindOf("announcement", MANIFEST), "notice");
  assert.equal(kindOf("notice", MANIFEST), "notice");
  assert.equal(kindOf("whatever", MANIFEST), "task");
});

test("kindOf：清单声明优先于类型名", () => {
  const manifest = { extension: { feedTypes: [{ id: "announcement", kind: "task" }] } };
  assert.equal(kindOf("announcement", manifest), "task", "声明成任务就该是任务");
});


test("pendingCount：只数没做完的任务，公告和往期都不算", () => {
  const items = [
    item({ id: "a" }),
    item({ id: "b", done: true }),
    item({ id: "c", type: "exam" }),
    item({ id: "d", type: "announcement" }),
    item({ id: "e", historical: true }),
  ];
  assert.equal(pendingCount(items, MANIFEST), 2);
});

test("pendingCount：已读公告不算待完成", () => {
  const items = [item({ id: "n", type: "announcement", done: true })];
  assert.equal(pendingCount(items, MANIFEST), 0);
});

test("课程待办按课堂编号统计，兼容旧课程名称和不同班级", () => {
  const courses = [
    { id: "123456789012345678", name: "物理" },
    { id: "123456789012345679", name: "物理" },
    { id: "77", name: "英语" },
  ];
  const data = { ignoredItemIds: ["ignored"], items: [
    item({ id: "homework:123456789012345678:1", course: "英语" }),
    item({ id: "courseware:123456789012345678:2", category: "课件" }),
    item({ id: "exam:123456789012345679:3", done: true }),
    item({ id: "announcement:77:5", type: "announcement" }),
    item({ id: "ignored", course: "物理" }),
    item({ id: "old", course: "物理", historical: true }),
    item({ id: "legacy", course: "物理 · 张老师" }),
    item({ id: "legacy2", course: " 英语 " }),
  ] };
  const visible = visibleFeedItems(data, Date.now(), MANIFEST);
  const count = coursePendingCounts(visible, MANIFEST);
  assert.deepEqual(courses.map(count), [3, 1, 1]);
  for (const course of courses) {
    assert.equal(count(course), pendingCount(visible.filter(entry => itemBelongsToCourse(entry, course)), MANIFEST));
  }
});

test('课件沿用作业筛选和待完成计数，无截止时间不会被当作逾期',()=>{
 const cards=item({id:'courseware:101:3001',category:'课件',dueAt:null,publishAt:10});
 const done=item({id:'courseware:101:3002',category:'课件',done:true});
 assert.equal(kindOf(cards.type,MANIFEST),'task');
 assert.equal(pendingCount([cards,done],MANIFEST),1);
 assert.deepEqual(filterFeedItems([cards,done],{type:'homework',status:'pending'},MANIFEST),[cards]);
 assert.deepEqual(visibleFeedItems({items:[cards],host:{ignoreOverdue:true}},100,MANIFEST),[cards]);
 assert.equal(anchorOf(cards,'automatic',MANIFEST),10);
});


test("stateOfItem：四种状态各自对应一个颜色", () => {
  assert.equal(stateOfItem(item({ id: "1" }), MANIFEST), "pending");
  assert.equal(stateOfItem(item({ id: "2", done: true }), MANIFEST), "done");
  assert.equal(stateOfItem(item({ id: "3", type: "announcement" }), MANIFEST), "notice");
  assert.equal(stateOfItem(item({ id: "4", type: "announcement", done: true }), MANIFEST), "read");
});

test("stateOfItem：往期内容一律灰色，压过其它状态", () => {
  assert.equal(stateOfItem(item({ id: "1", historical: true }), MANIFEST), "old");
  assert.equal(stateOfItem(item({ id: "2", historical: true, done: true }), MANIFEST), "old");
});

test("stateLabelOf：状态有对应中文标签", () => {
  assert.equal(stateLabelOf(item({ id: "1" }), MANIFEST), "待完成");
  assert.equal(stateLabelOf(item({ id: "2", done: true }), MANIFEST), "已完成");
  assert.equal(stateLabelOf(item({ id: "3", type: "announcement" }), MANIFEST), "公告");
  assert.equal(stateLabelOf(item({ id: "4", type: "announcement", done: true }), MANIFEST), "已读");
});


test("filterFeedItems：按类型筛选", () => {
  const items = [item({ id: "a" }), item({ id: "b", type: "exam" }), item({ id: "c", type: "announcement" })];
  assert.deepEqual(filterFeedItems(items, { type: "exam" }, MANIFEST).map(x => x.id), ["b"]);
  assert.deepEqual(filterFeedItems(items, {}, MANIFEST).map(x => x.id), ["a", "b", "c"]);
});

test("filterFeedItems：未完成只看任务，已读公告不出现在已完成里", () => {
  const items = [
    item({ id: "todo" }),
    item({ id: "finished", done: true }),
    item({ id: "read-notice", type: "announcement", done: true }),
  ];
  assert.deepEqual(filterFeedItems(items, { status: "pending" }, MANIFEST).map(x => x.id), ["todo"]);
  assert.deepEqual(filterFeedItems(items, { status: "done" }, MANIFEST).map(x => x.id), ["finished"]);
});

test("filterFeedItems：类型和状态同时生效", () => {
  const items = [item({ id: "hw" }), item({ id: "exam", type: "exam" }), item({ id: "exam-done", type: "exam", done: true })];
  assert.deepEqual(filterFeedItems(items, { type: "exam", status: "pending" }, MANIFEST).map(x => x.id), ["exam"]);
});

test("statusCounts：分母只数任务，公告不参与", () => {
  const items = [
    item({ id: "a" }),
    item({ id: "b", done: true }),
    item({ id: "n1", type: "announcement" }),
    item({ id: "n2", type: "announcement", done: true }),
  ];
  assert.deepEqual(statusCounts(items, MANIFEST), { all: 2, pending: 1, done: 1 });
});

test("statusCounts：往期已完成不计入已完成", () => {
  const items = [item({ id: "old", done: true, historical: true }), item({ id: "now", done: true })];
  assert.equal(statusCounts(items, MANIFEST).done, 1);
});

test("hasTaskItems：只有公告时不显示完成状态筛选", () => {
  assert.equal(hasTaskItems([item({ id: "n", type: "announcement" })], MANIFEST), false);
  assert.equal(hasTaskItems([item({ id: "h" }), item({ id: "n", type: "announcement" })], MANIFEST), true);
});


test("anchorOf：任务按截止，考试按开考，公告按发布", () => {
  const publish = Date.parse("2026-10-01T08:00:00+08:00");
  const start = Date.parse("2026-10-05T09:00:00+08:00");
  const due = Date.parse("2026-10-06T23:00:00+08:00");
  assert.equal(anchorOf({ type: "homework", dueAt: due, publishAt: publish }, "automatic", MANIFEST), due);
  assert.equal(anchorOf({ type: "exam", startAt: start, dueAt: due }, "automatic", MANIFEST), start);
  assert.equal(anchorOf({ type: "announcement", publishAt: publish, dueAt: due }, "automatic", MANIFEST), publish);
});

test("anchorOf：用户指定日期依据时覆盖默认", () => {
  const publish = Date.parse("2026-10-01T08:00:00+08:00");
  const due = Date.parse("2026-10-06T23:00:00+08:00");
  assert.equal(anchorOf({ type: "homework", dueAt: due, publishAt: publish }, "publish", MANIFEST), publish);
});

test("visibleFeedItems：隐藏已完成 / 已读公告分别生效", () => {
  const data = { host: { feed: { includeCompleted: false, includeReadNotices: true } }, items: [
    item({ id: "a" }), item({ id: "b", done: true }), item({ id: "n", type: "announcement", done: true }),
  ] };
  assert.deepEqual(visibleFeedItems(data, Date.now(), MANIFEST).map(x => x.id), ["a", "n"]);
});

test("itemDayKey：跨时区落到正确的那一天", () => {
  const ms = Date.parse("2026-10-01T00:30:00+08:00");
  assert.equal(itemDayKey(ms, "Asia/Shanghai"), "2026-10-01");
  assert.equal(itemDayKey(ms, "UTC"), "2026-09-30");
});

test('忽略：默认保留逾期，开启自动忽略后隐藏，可单条恢复且保留手动忽略', async () => {
  const {visibleFeedItems,ignoredFeedItems}=await import('../plugin-packages/yuketang-notice/ui/feed-model.js');
  const task={id:'task',type:'homework',title:'作业',dueAt:100};
  const notice={id:'notice',type:'announcement',title:'公告',publishAt:50};
  let data={items:[task,notice],host:{}};
  assert.equal(visibleFeedItems(data,200).length,2);
  data.host.ignoreOverdue=true;
  assert.deepEqual(visibleFeedItems(data,200).map(x=>x.id),['notice']);
  assert.deepEqual(ignoredFeedItems(data,200).map(x=>x.id),['task']);
  data.restoredItemIds=['task'];
  assert.equal(visibleFeedItems(data,200).length,2);
  data.ignoredItemIds=['task'];
  assert.equal(ignoredFeedItems(data,200).length,1);
  data.host.ignoreOverdue=false;
  assert.equal(ignoredFeedItems(data,200).length,1);
});


test('逾期隐藏包含已完成作业和考试，并保留手动恢复、未截止和未定时内容',async()=>{
 const {visibleFeedItems,ignoredFeedItems}=await import('../plugin-packages/yuketang-notice/ui/feed-model.js');
 const data={host:{ignoreOverdue:true},restoredItemIds:['restored'],items:[
  {id:'homework',type:'homework',dueAt:100,done:true}, {id:'exam',type:'exam',dueAt:100},
  {id:'restored',type:'exam',dueAt:100,done:true}, {id:'future',type:'exam',dueAt:201},
  {id:'no-deadline',type:'exam',startAt:100}, {id:'notice',type:'announcement',dueAt:100},
 ]};
 assert.deepEqual(visibleFeedItems(data,200).map(x=>x.id),['restored','future','no-deadline','notice']);
 assert.deepEqual(ignoredFeedItems(data,200).map(x=>x.id),['homework','exam']);
});

test('打开页面后的时间继续前进，到截止点无需同步即可过滤',async()=>{
 const {snapshotClock,nextTaskDeadline,visibleFeedItems}=await import('../plugin-packages/yuketang-notice/ui/feed-model.js');
 const clock=snapshotClock(1000,5000),data={host:{ignoreOverdue:true},items:[{id:'exam',type:'exam',dueAt:1100}]};
 assert.equal(nextTaskDeadline(data,clock(5050)),1100);
 assert.equal(visibleFeedItems(data,clock(5099)).length,1);
 assert.equal(visibleFeedItems(data,clock(5100)).length,0);
 assert.equal(nextTaskDeadline(data,clock(5100)),null);
});
